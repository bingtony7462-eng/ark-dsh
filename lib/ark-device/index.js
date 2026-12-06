/**
 * ark-device：裝置抽象、狀態與截圖（唯讀）。支援隨插即用自動偵測。
 * device_tap / device_swipe 依紅線 9 只處理突發彈窗，且需 ark-guard（P1）才開放，P0 不註冊。
 */
import { Service } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { AdbBackend, PlayCoverBackend } from "./backends.js";
import { Win32Backend } from "./win32.js";
import { checkPng } from "../shared/png.js";
import { extraAdbCandidates } from "./adb-path.js";
import { jsonRender, openObject, asJson, registerArkTool } from "../shared/tool-helpers.js";
import { buildSwipeArgs, buildTapArgs, inputBackendError, runAdbCommand, validCoord } from "./input.js";
/** 依作業系統決定自動偵測順序：Windows 先找 PC 視窗再找模擬器；macOS 先找 PlayCover 再找模擬器。 */
export function autoOrder(platform = process.platform) {
    if (platform === 'win32')
        return ['win32', 'adb'];
    if (platform === 'darwin')
        return ['playcover', 'adb'];
    return ['adb'];
}
export class ArkDevice extends Service {
    static inject = ['ark'];
    /** 測試用：可注入替代後端或指定自動偵測平台。 */
    static overrides = {};
    static platformOverride = null;
    /** 測試用：取代 adb 候選路徑偵測。 */
    static adbCandidates = null;
    static Config = z.object({
        backend: z.union(['auto', 'playcover', 'adb', 'win32']).default('auto').description('auto = 跟隨 ark-core.runtime 或依系統自動偵測'),
        playcover: z.object({
            address: z.string().default('').description('MaaTools 位址，如 localhost:1717；留空則從視窗標題讀取'),
            appNames: z.array(z.string()).default(['明日方舟', 'Arknights', 'アークナイツ']),
        }),
        adb: z.object({
            adbPath: z.string().default('adb'),
            serial: z.string().default('').description('如 127.0.0.1:16384；留空時僅一台裝置才自動選'),
        }),
        win32: z.object({
            windowTitles: z.array(z.string()).default(['明日方舟', 'Arknights']).description('遊戲視窗標題（完全相符）'),
            processName: z.string().default('').description('選填：執行檔名稱，例如 Arknights.exe'),
        }),
    });
    config;
    constructor(ctx, config) {
        super(ctx, 'arkDevice');
        this.config = config;
    }
    /** 整合設定檔與 ark_configure 儲存的裝置參數。 */
    currentBackends() {
        const prefs = this.ctx.ark.getPrefs();
        const pcCfg = {
            ...this.config.playcover,
            address: this.config.playcover.address || prefs.playcoverAddress || '',
        };
        const adbCfg = {
            ...this.config.adb,
            serial: this.config.adb.serial || prefs.adbSerial || '',
            // 只有使用預設 'adb' 時才自動找 MuMu / Android SDK 的 adb；使用者填了路徑就只用那一個。
            fallbackPaths: this.config.adb.adbPath === 'adb' ? (ArkDevice.adbCandidates ?? extraAdbCandidates)() : [],
        };
        const w32Cfg = {
            windowTitles: (this.config.win32.windowTitles.length > 0 && (this.config.win32.windowTitles.length !== 2 || this.config.win32.windowTitles[0] !== '明日方舟' || this.config.win32.windowTitles[1] !== 'Arknights'))
                ? this.config.win32.windowTitles
                : (prefs.windowTitles ?? this.config.win32.windowTitles),
            processName: this.config.win32.processName || prefs.processName || '',
        };
        return {
            playcover: new PlayCoverBackend(pcCfg),
            adb: new AdbBackend(adbCfg),
            win32: new Win32Backend(w32Cfg),
            ...ArkDevice.overrides,
        };
    }
    get requestedMode() {
        if (this.config.backend !== 'auto')
            return this.config.backend;
        return this.ctx.ark.effectiveSettings().runtime;
    }
    async status(signal) { return this.screenshotStatus(signal, false); }
    /**
     * 實際要用的 adb 路徑：設定值能啟動就用設定值；預設 'adb' 不在 PATH 時改用 MuMu / Android SDK 候選。
     * 給 device_tap / device_swipe 用，避免它們在 adb 不在 PATH 時直接 ENOENT。測試注入的替代後端不是 AdbBackend 時回設定值。
     */
    async adbPath(signal) {
        const adb = this.currentBackends().adb;
        return adb instanceof AdbBackend ? adb.resolveAdbPath(signal) : this.config.adb.adbPath;
    }
    /** Fight preparation requires explicit ADB mode. Never fall back from a native window. */
    async fightAddress(signal) {
        const runtime = this.ctx.ark.effectiveSettings().runtime;
        if (this.requestedMode !== 'adb' || (runtime !== 'auto' && runtime !== 'adb'))
            throw new Error('必須明確選用 ADB 後端，不會從原生客戶端或 auto 轉送戰鬥');
        const p = await this.currentBackends().adb.probe(signal);
        if (p.connected !== true || !p.address)
            throw new Error(p.error ?? '沒有已連線的 ADB 目標');
        return p.address;
    }
    /**
     * 探測後端與截圖：
     * - 明確指定後端時：只測該後端，其餘如實標為「未測」。
     * - runtime=unset 時：不猜後端，全部標為「未測」。
     * - runtime=auto（隨插即用預設）時：依當前系統順序實測候選後端，每個測過的後端如實記錄 tested=true，沒測到的標「未測」。
     */
    async screenshotStatus(signal, take) {
        const mode = this.requestedMode;
        const untested = (k) => ({ backend: k, tested: false, connected: null, address: null, detail: { note: '未測' }, error: null });
        const backends = { playcover: untested('playcover'), adb: untested('adb'), win32: untested('win32') };
        if (mode === 'unset') {
            return { ok: false, mode: 'unset', active_backend: null, backends, screenshot: { taken: false }, error: '未設定遊戲運行方式（可呼叫 ark_configure 設定，或設為 auto 自動偵測）' };
        }
        const impls = this.currentBackends();
        let active = null;
        let chosenProbe = null;
        if (mode === 'auto') {
            const order = autoOrder(ArkDevice.platformOverride ?? process.platform);
            const errors = [];
            for (const k of order) {
                const p = await impls[k].probe(signal);
                backends[k] = p;
                if (p.connected === true) {
                    active = k;
                    chosenProbe = p;
                    break;
                }
                if (p.error)
                    errors.push(`${k}: ${p.error}`);
            }
            if (!active) {
                return {
                    ok: false,
                    mode: 'auto',
                    active_backend: null,
                    tried_order: order,
                    backends,
                    screenshot: { taken: false },
                    error: `自動偵測未找到已連線的遊戲視窗或模擬器（${errors.join('；')}）`,
                };
            }
        }
        else {
            active = mode;
            chosenProbe = await impls[active].probe(signal);
            backends[active] = chosenProbe;
        }
        let shot = { taken: false };
        if (take && chosenProbe?.connected === true) {
            const cap = await impls[active].screenshot(signal);
            if (!cap.png) {
                shot = { taken: false, method: cap.method, error: cap.error };
            }
            else {
                const check = checkPng(cap.png);
                const path = this.ctx.ark.store.saveScreenshot(cap.png, `status-${active}`);
                shot = { taken: true, method: cap.method, path, bytes: cap.png.length, ...check };
            }
        }
        else if (take && chosenProbe?.connected !== true) {
            // 某些情況（如探測失敗但仍想嘗試截圖，或維持單一後端行為）：若明確指定後端，照常嘗試截圖以取得完整錯誤原因
            if (mode !== 'auto') {
                const cap = await impls[active].screenshot(signal);
                if (!cap.png) {
                    shot = { taken: false, method: cap.method, error: cap.error };
                }
                else {
                    const check = checkPng(cap.png);
                    const path = this.ctx.ark.store.saveScreenshot(cap.png, `status-${active}`);
                    shot = { taken: true, method: cap.method, path, bytes: cap.png.length, ...check };
                }
            }
        }
        const ok = chosenProbe?.connected === true && (!take || shot.valid === true);
        return {
            ok,
            mode,
            active_backend: active,
            backends,
            screenshot: shot,
            error: ok ? null : (chosenProbe?.error ?? shot.reason ?? shot.error ?? null),
        };
    }
}
export const toolsPlugin = {
    name: 'ark-device-tools',
    inject: ['tools', 'arkDevice', 'ark'],
    apply(ctx) {
        ctx.effect(() => registerArkTool(ctx, { module: 'ark-device', tier: 'query' }, defineTool({
            name: 'ark_screenshot',
            description: '截取遊戲畫面並檢查有效性（尺寸、全黑、單色）。唯讀。',
            parameters: {},
            output: { schema: openObject, render: jsonRender },
            async execute(_args, exec) {
                const r = await ctx.arkDevice.screenshotStatus(exec.signal, true);
                return asJson({ ok: r.ok, active_backend: r.active_backend, screenshot: r.screenshot, error: r.error });
            },
        })));
    },
};
function tail(text, n = 1200) { return text.length > n ? `…${text.slice(-n)}` : text; }
/**
 * 座標輸入工具（tier=approval）：只有 adb 後端能用；武裝後還要人工批准，
 * 未武裝一律被 ark-guard deny。測試以 DEVICE_INPUT_OVERRIDES.runner 注入，絕不真的 adb。
 */
export const inputPlugin = {
    name: 'ark-device-input',
    inject: ['tools', 'arkDevice', 'ark'],
    apply(ctx) {
        ctx.effect(() => registerArkTool(ctx, { module: 'ark-device', tier: 'approval' }, defineTool({
            name: 'device_tap',
            description: '對遊戲視窗送一次點擊（adb shell input tap；只支援 adb）。這是唯一會直接送座標輸入的工具：tier=approval，未武裝一律 deny，武裝後仍需人工批准。',
            parameters: {
                x: { type: 'number', description: 'X 座標（裝置像素，非負整數）', required: true },
                y: { type: 'number', description: 'Y 座標（裝置像素，非負整數）', required: true },
            },
            output: { schema: openObject, render: jsonRender },
            async execute(args) {
                const runtime = ctx.ark.effectiveSettings().runtime;
                const why = inputBackendError(runtime);
                if (why)
                    return asJson({ ok: false, todo: true, reason: why, runtime });
                const serial = ctx.arkDevice.config.adb.serial;
                if (!serial)
                    return asJson({ ok: false, todo: false, reason: '請設定 ark-device.adb.serial（有多台裝置時必填）', runtime });
                if (!validCoord(args.x) || !validCoord(args.y))
                    return asJson({ ok: false, todo: false, reason: 'x / y 必須是非負整數座標' });
                const argv = buildTapArgs(serial, args.x, args.y);
                const r = await runAdbCommand(await ctx.arkDevice.adbPath(AbortSignal.timeout(15_000)), argv);
                return asJson({
                    ok: r.ok, todo: false, reason: r.ok ? null : (r.error ?? 'adb input tap 失敗'), runtime, argv,
                    exit_code: r.code, timed_out: r.timedOut, stdout_tail: tail(r.stdout), stderr_tail: tail(r.stderr),
                });
            },
        })));
        ctx.effect(() => registerArkTool(ctx, { module: 'ark-device', tier: 'approval' }, defineTool({
            name: 'device_swipe',
            description: '對遊戲視窗送一次滑動（adb shell input swipe；只支援 adb）。tier=approval：未武裝一律 deny，武裝後仍需人工批准。',
            parameters: {
                x1: { type: 'number', description: '起點 X', required: true },
                y1: { type: 'number', description: '起點 Y', required: true },
                x2: { type: 'number', description: '終點 X', required: true },
                y2: { type: 'number', description: '終點 Y', required: true },
                duration: { type: 'number', description: '滑動時間（毫秒，50~5000，預設 300）' },
            },
            output: { schema: openObject, render: jsonRender },
            async execute(args) {
                const runtime = ctx.ark.effectiveSettings().runtime;
                const why = inputBackendError(runtime);
                if (why)
                    return asJson({ ok: false, todo: true, reason: why, runtime });
                const serial = ctx.arkDevice.config.adb.serial;
                if (!serial)
                    return asJson({ ok: false, todo: false, reason: '請設定 ark-device.adb.serial（有多台裝置時必填）', runtime });
                if (!validCoord(args.x1) || !validCoord(args.y1) || !validCoord(args.x2) || !validCoord(args.y2)) {
                    return asJson({ ok: false, todo: false, reason: 'x1/y1/x2/y2 必須是非負整數座標' });
                }
                const duration = Math.max(50, Math.min(5000, Math.trunc(Number(args.duration ?? 300))));
                const argv = buildSwipeArgs(serial, args.x1, args.y1, args.x2, args.y2, duration);
                const r = await runAdbCommand(await ctx.arkDevice.adbPath(AbortSignal.timeout(15_000)), argv);
                return asJson({
                    ok: r.ok, todo: false, reason: r.ok ? null : (r.error ?? 'adb input swipe 失敗'), runtime, argv,
                    exit_code: r.code, timed_out: r.timedOut, stdout_tail: tail(r.stdout), stderr_tail: tail(r.stderr),
                });
            },
        })));
    },
};
export const name = 'ark-device';
export const inject = ['tools', 'ark'];
export const Config = ArkDevice.Config;
export function apply(ctx, config) {
    ctx.plugin(ArkDevice, config);
    ctx.plugin(toolsPlugin);
    ctx.plugin(inputPlugin);
    ctx.effect(() => ctx.ark.registerModule('ark-device', { stage: 'P3', implemented: true, note: '隨插即用自動偵測＋截圖（P0）＋座標輸入 device_tap/device_swipe（P3，tier=approval、只支援 adb；視窗守護待後續）' }));
}
