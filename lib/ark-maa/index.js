/**
 * ark-maa：maa-cli 橋接。只做「探測」與「參數建構」：二進制位置（含本機常見安裝路徑自動找尋）、版本、子命令、目錄、argv。
 * 本模組不啟動任何 MAA 任務；實際執行由 ark-auto（v1.1，需 ark-guard）負責。
 */
import { Service } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { runCommand } from "../shared/command.js";
import { fightArgv, inspectProfile, resolveClientType } from "./fight.js";
import { prepareCopilot, prepareCopilotRun, verifyPinnedCopilot, loadCopilotDocument } from "./copilot.js";
import { evaluateCopilotPreflight } from "../ark-copilot-preflight/rules.js";
import { parseHelpCommands, parseVersions, deriveRoutes, executionPath } from "./probe.js";
import { buildFightArgs, buildStartupArgs, clientTypeForServer, runMaaCommand } from "./execute.js";
import { jsonRender, openObject, asJson, registerArkTool } from "../shared/tool-helpers.js";
/** 找出本機常見套件管理器安裝位置（例如剛在 Windows 用 winget 裝完、還沒重開 dsh 導致不在 PATH 時）。 */
export function extraMaaCandidates(platform = process.platform, env = process.env) {
    const out = [];
    if (platform === 'win32') {
        const local = env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
        const links = join(local, 'Microsoft', 'WinGet', 'Links', 'maa-cli.exe');
        if (existsSync(links))
            out.push(links);
        const pkgsDir = join(local, 'Microsoft', 'WinGet', 'Packages');
        if (existsSync(pkgsDir)) {
            try {
                for (const d of readdirSync(pkgsDir)) {
                    if (d.startsWith('MaaAssistantArknights.maa-cli')) {
                        const exe = join(pkgsDir, d, 'maa-cli.exe');
                        if (existsSync(exe))
                            out.push(exe);
                    }
                }
            }
            catch { /* ignore */ }
        }
        const cargo = join(homedir(), '.cargo', 'bin', 'maa.exe');
        if (existsSync(cargo))
            out.push(cargo);
    }
    else if (platform === 'darwin') {
        for (const p of ['/opt/homebrew/bin/maa', '/usr/local/bin/maa', join(homedir(), '.cargo', 'bin', 'maa')]) {
            if (existsSync(p))
                out.push(p);
        }
    }
    else {
        const cargo = join(homedir(), '.cargo', 'bin', 'maa');
        if (existsSync(cargo))
            out.push(cargo);
    }
    return out;
}
export function installHintForPlatform(platform = process.platform) {
    if (platform === 'win32') {
        return 'Windows 安裝：1) winget install --id MaaAssistantArknights.maa-cli -e --source winget  2) 以管理員安裝 VC++：winget install "Microsoft.VCRedist.2015+.x64" --accept-package-agreements --force  3) maa-cli install';
    }
    if (platform === 'darwin') {
        return 'macOS 安裝：brew install MaaAssistantArknights/tap/maa-cli && maa install';
    }
    return 'Linux 安裝：curl -fsSL https://raw.githubusercontent.com/MaaAssistantArknights/maa-cli/main/install.sh | bash && maa install';
}
export class ArkMaa extends Service {
    static inject = ['ark'];
    static Config = z.object({
        binary: z.string().default('maa'),
        fallbackBinary: z.string().default('maa-cli'),
        profile: z.string().default('default').description('maa-cli profiles/<name>.toml'),
        clientType: z.string().default('').description('CLIENT_TYPE 覆寫（空＝由 ark-core.server 推導）'),
    });
    config;
    constructor(ctx, config) {
        super(ctx, 'arkMaa');
        this.config = config;
    }
    async probe(signal) {
        const errors = [];
        let binary = null;
        let versionFlag = null;
        const useExtra = this.config.binary === 'maa' && this.config.fallbackBinary === 'maa-cli';
        const candidates = [...new Set([this.config.binary, this.config.fallbackBinary, ...(useExtra ? extraMaaCandidates() : [])].filter(Boolean))];
        for (const b of candidates) {
            const r = await runCommand(b, ['--version'], { timeoutMs: 10_000, signal });
            if (r.ok) {
                binary = b;
                versionFlag = r.stdout.toString('utf8').trim();
                break;
            }
            errors.push(`${b} --version: ${r.error ?? `code ${r.code}`}`);
        }
        const base = {
            found: false, binary: null, version_flag: null, cli_version: null, core_version: null,
            core_ready: false, config_dir: null, usage: null, subcommands: [], routes: null,
            profile: inspectProfile(null, this.config.profile),
            probed_at: new Date().toISOString(), errors,
            install_hint: installHintForPlatform(),
        };
        if (!binary)
            return base;
        const ver = await runCommand(binary, ['version'], { timeoutMs: 15_000, signal });
        const verText = ver.stdout.toString('utf8') + '\n' + ver.stderr;
        const v = parseVersions(verText + '\n' + (versionFlag ?? ''));
        if (!ver.ok)
            errors.push(`maa version: code ${ver.code} ${ver.stderr.slice(0, 200)}`);
        const help = await runCommand(binary, ['--help'], { timeoutMs: 10_000, signal });
        const parsed = parseHelpCommands(help.stdout.toString('utf8'));
        if (!help.ok)
            errors.push(`maa --help: code ${help.code}`);
        const dir = await runCommand(binary, ['dir', 'config'], { timeoutMs: 10_000, signal });
        const coreReady = ver.ok && v.core !== null;
        const result = {
            found: true,
            binary,
            version_flag: versionFlag,
            cli_version: v.cli,
            core_version: v.core,
            core_ready: coreReady,
            config_dir: dir.ok ? dir.stdout.toString('utf8').trim() : null,
            profile: inspectProfile(dir.ok ? dir.stdout.toString('utf8').trim() : null, this.config.profile),
            usage: parsed.usage,
            subcommands: Object.keys(parsed.commands),
            routes: Object.keys(parsed.commands).length ? deriveRoutes(parsed.commands) : null,
            probed_at: new Date().toISOString(),
            errors,
            install_hint: coreReady ? null : `已找到 ${binary}，但 MaaCore 尚未就緒，請執行：${binary} install`,
        };
        if (this.ctx.ark.store.sqliteOk)
            this.ctx.ark.store.setKv('maa.probe', result);
        return result;
    }
    async statusForRuntime(signal, runtime) {
        const p = await this.probe(signal);
        return { loaded: true, ...p, execution_path: executionPath(runtime, p.routes) };
    }
    /** P0 唯讀預檢，僅回傳 argv；不執行 fight，也不代表 guard 已批准。 */
    async buildFightArgs(input, signal) {
        const clientType = resolveClientType(this.ctx.ark.effectiveSettings().server, input.clientType);
        const device = this.ctx.get('arkDevice');
        if (!device)
            throw new Error('ark-device 未載入');
        const address = await device.fightAddress(signal);
        const p = await this.probe(signal);
        if (!p.core_ready || p.routes?.fight !== 'maa fight')
            throw new Error('MaaCore 或內建 fight 子命令未就緒');
        if (!p.profile.path || p.profile.error)
            throw new Error(p.profile.error ?? '缺少指定的 profile');
        return fightArgv(input, address, p.profile.name, clientType);
    }
    /**
     * P0 唯讀預檢（僅寫 ark-dsh 資料目錄）：固定作業副本、寫 maa run 任務檔並回傳 argv。
     * maa copilot 不接受 --client-type，所以改用任務檔頂層 client_type 讓非國服載入對應資源。
     * 不執行作業，也不代表 guard 已批准；執行前須以 verifyPinnedCopilot 再核對雜湊。
     */
    async buildCopilotArgs(input, signal) {
        const clientType = resolveClientType(this.ctx.ark.effectiveSettings().server, input.clientType);
        const device = this.ctx.get('arkDevice');
        if (!device)
            throw new Error('ark-device 未載入');
        const address = await device.fightAddress(signal);
        const p = await this.probe(signal);
        if (!p.core_ready || !p.subcommands.includes('run'))
            throw new Error('MaaCore 或 run 子命令未就緒');
        if (!p.profile.path || p.profile.error)
            throw new Error(p.profile.error ?? '缺少指定的 profile');
        return prepareCopilot(this.ctx.ark.config.dataDir, input, clientType, address, p.profile.name);
    }
    /**
     * 執行目標（唯讀）：探測 maa-cli、確認 MaaCore 與 profile 就緒、取得明確 ADB 位址。
     * 供 ark-auto 在實際執行前使用；不啟動任務。
     */
    async executionTarget(signal, need, profileOverride) {
        const device = this.ctx.get('arkDevice');
        if (!device)
            throw new Error('ark-device 未載入');
        const address = await device.fightAddress(signal);
        const p = await this.probe(signal);
        if (!p.found || !p.binary)
            throw new Error('找不到 maa-cli');
        if (!p.core_ready)
            throw new Error('MaaCore 未就緒');
        if (need === 'fight' && p.routes?.fight !== 'maa fight')
            throw new Error('maa-cli 缺少內建 fight 子命令');
        if (!p.subcommands.includes(need))
            throw new Error(`maa-cli 缺少 ${need} 子命令`);
        const profile = profileOverride ? inspectProfile(p.config_dir, profileOverride) : p.profile;
        if (!profile.path || profile.error)
            throw new Error(profile.error ?? '缺少指定的 profile');
        return { binary: p.binary, address, profile: profile.name, cli_version: p.cli_version, core_version: p.core_version };
    }
    async status(signal) {
        return this.statusForRuntime(signal, this.ctx.ark.effectiveSettings().runtime);
    }
}
/** 執行類工具只支援 adb；其他 runtime 明確拒絕，不回退硬跑。 */
function executionRuntimeError(runtime) {
    if (runtime === 'adb')
        return null;
    if (runtime === 'win32')
        return 'PC 端（win32）尚不支援 MAA 執行：maa-cli 穩定版沒有 AttachWindow（PR #543/#575 未合併）；請改用 MuMu 12 + ADB，並把 runtime 設成 adb';
    if (runtime === 'playcover')
        return 'PlayCover 後端不走 adb，本專案的執行類工具只支援 adb；請把 runtime 設成 adb';
    return `尚未設定可用的運行方式（runtime=${runtime}）；執行類工具只支援 adb`;
}
function tail(text, n = 2000) { return text.length > n ? `…${text.slice(-n)}` : text; }
export const toolsPlugin = {
    name: 'ark-maa-tools',
    inject: ['tools', 'arkMaa', 'arkDevice', 'ark'],
    apply(ctx) {
        /** 執行前預檢：maa 可用＋MaaCore 就緒＋子命令存在＋ADB 目標。任何一項缺就明確報錯，不硬跑。 */
        const preflight = async (signal, route) => {
            const probe = await ctx.arkMaa.probe(signal);
            if (!probe.found)
                return { ok: false, reason: '找不到 maa-cli；請先安裝（見 README 的 winget / Homebrew 段落）', probe };
            if (!probe.core_ready)
                return { ok: false, reason: probe.install_hint ?? 'MaaCore 尚未就緒，請執行 maa-cli install', probe };
            const routeOk = route === 'fight' ? probe.routes?.fight === 'maa fight'
                : route === 'copilot' ? probe.subcommands.includes('run')
                    : probe.routes?.startup === 'maa startup';
            if (!routeOk)
                return { ok: false, reason: `內建 ${route} 子命令不可用（請更新 maa-cli）`, probe };
            let address;
            try {
                address = await ctx.arkDevice.fightAddress(signal);
            }
            catch (e) {
                return { ok: false, reason: `無法取得 ADB 目標：${e.message}`, probe };
            }
            return { ok: true, probe, address };
        };
        ctx.effect(() => registerArkTool(ctx, { module: 'ark-maa', tier: 'query' }, defineTool({
            name: 'maa_probe',
            description: '探測本機 maa-cli：版本、MaaCore 是否就緒、實際子命令清單與各功能應走的命令（含自動搜尋 winget / Homebrew 安裝路徑）。唯讀。',
            parameters: {},
            output: { schema: openObject, render: jsonRender },
            async execute(_a, exec) { return asJson(await ctx.arkMaa.probe(exec.signal)); },
        })));
        // maa_fight：tier=action（未武裝一律 deny）。碎石/理智藥的上限由 ark-guard 的 pre-execute 判；
        // 這裡再擋一次 stone>0（縱深防禦）。
        ctx.effect(() => registerArkTool(ctx, { module: 'ark-maa', tier: 'action' }, defineTool({
            name: 'maa_fight',
            description: '跑指定關卡 N 次（只支援 adb；未武裝時 ark-guard 會 deny）。**stage 可省略：省略＝打目前/上次那關（maa-cli 的 STAGE 位置參數 leave empty），可能不是你要的關卡**。medicine 受每日上限約束，stone 一律被拒（紅線）。語法：maa fight [<stage>] --times N --medicine M --stone 0 --client-type <T> -a <serial> -p <profile>；CLIENT_TYPE 由 server 推導（cn→Official、tw→Txwy、jp→YoStarJP、global→YoStarEN，可用 ark-maa config.clientType 覆寫），不帶會把台服當國服認。執行前會檢查 profile 存在。',
            parameters: {
                stage: { type: 'string', description: '選填：關卡代號（例如 "1-7"、"CE-6"）；省略＝打目前/上次那關，可能不是你要的關卡' },
                times: { type: 'number', description: '跑幾次（1~50，預設 1）' },
                medicine: { type: 'number', description: '使用理智藥數量（受 guard.medicineDailyLimit 約束，預設 0）' },
                stone: { type: 'number', description: '源石數量；ark 紅線是 0，>0 一律被拒' },
                series: { type: 'number', description: '選填：連戰次數（maa fight --series，-1~6；-1 關閉切換、0 自動最大、1~6 指定）' },
                drops: { type: 'string', description: '選填：刷到指定掉落就停（maa fight -D），格式 "itemId=數量"，多筆用逗號分隔，例如 "30012=100,30011=50"' },
                dry_run: { type: 'boolean', description: '選填：只解析 argv、不連遊戲（maa fight --dry-run）' },
            },
            output: { schema: openObject, render: jsonRender },
            async execute(args, exec) {
                const runtime = ctx.ark.effectiveSettings().runtime;
                const runtimeError = executionRuntimeError(runtime);
                if (runtimeError)
                    return asJson({ ok: false, todo: true, reason: runtimeError, runtime });
                if (Number(args.stone ?? 0) > 0) {
                    return asJson({ ok: false, todo: false, reason: 'stone_forbidden：ark 紅線碎石恆 0，沒有批准通道', hint: '移除 stone 或設為 0' });
                }
                const pf = await preflight(exec.signal, 'fight');
                if (!pf.ok)
                    return asJson({ ok: false, todo: true, reason: pf.reason, runtime, probe: { binary: pf.probe.binary, core_ready: pf.probe.core_ready, routes: pf.probe.routes } });
                const ct = clientTypeForServer(ctx.ark.effectiveSettings().server, ctx.arkMaa.config.clientType);
                if ('error' in ct)
                    return asJson({ ok: false, todo: true, reason: ct.error, server: ctx.ark.effectiveSettings().server });
                const built = buildFightArgs({ stage: args.stage ?? '', times: args.times, medicine: args.medicine, stone: args.stone, series: args.series, drops: args.drops, dryRun: args.dry_run === true, clientType: ct.client_type }, { address: pf.address, profile: ctx.arkMaa.config.profile, profileDir: pf.probe.config_dir });
                if (!built.ok)
                    return asJson({ ok: false, todo: false, reason: built.error, hint: built.hint, address: pf.address, profile: ctx.arkMaa.config.profile });
                const result = await runMaaCommand(ctx.arkMaa.config.binary, built.argv);
                return asJson({
                    ok: result.ok,
                    todo: false,
                    reason: result.ok ? null : (result.timedOut ? 'maa 執行逾時' : (result.error ?? 'maa 執行失敗')),
                    runtime,
                    argv: built.argv,
                    address: pf.address,
                    profile: ctx.arkMaa.config.profile,
                    client_type: ct.client_type,
                    exit_code: result.code,
                    timed_out: result.timedOut,
                    stdout_tail: tail(result.stdout),
                    stderr_tail: tail(result.stderr),
                });
            },
        })));
        ctx.effect(() => registerArkTool(ctx, { module: 'ark-maa', tier: 'action' }, defineTool({
            name: 'maa_copilot',
            description: '用 Copilot 作業跑關卡（只支援 adb；未武裝時 ark-guard 會 deny）。maa-cli 的 copilot 子命令不吃 --client-type，所以改走 `maa run <任務檔>`，任務檔頂層寫 client_type。輸入接受 prts://<id>、純數字 id、舊 maa://<id>（標 deprecated_format）、JSON 字串、本機 .json 絕對路徑；作業以 SHA-256 釘成本地副本再執行。**執行前預設先跑 copilot preflight**（有 box 資料時），不可執行就直接拒絕、不 spawn；dry_run 仍會附 preflight 資訊；真的要用 `skip_preflight: true` 才能繞過（結果會記 skipped_preflight）。只支援一般作業（type=Copilot）。',
            parameters: {
                copilot: { type: 'string', description: '作業 id（"12345"）、prts://<id>、舊 maa://<id>、JSON 字串、或本機 .json 絕對路徑；作業集 prts://s<id> 暫不支援' },
                formation: { type: 'boolean', description: '是否讓 MAA 自動編隊（formation，預設 false＝用你自己編好的隊）' },
                loop_times: { type: 'number', description: '同一份作業重複幾次（1~99，預設 1）' },
                dry_run: { type: 'boolean', description: '只解析任務檔與 argv、不連遊戲（maa run --dry-run）；用來驗證作業/任務檔能不能被 MAA 接受。仍會先跑 preflight 並附結果，但不會因 preflight 失敗而拒絕' },
                skip_preflight: { type: 'boolean', description: '選填：true = 跳過 copilot preflight（逃生口；結果會標 skipped_preflight:true，可追溯）' },
            },
            output: { schema: openObject, render: jsonRender },
            async execute(args, exec) {
                const runtime = ctx.ark.effectiveSettings().runtime;
                const runtimeError = executionRuntimeError(runtime);
                if (runtimeError)
                    return asJson({ ok: false, todo: true, reason: runtimeError, runtime });
                const input = String(args.copilot ?? '').trim();
                if (!input)
                    return asJson({ ok: false, todo: false, reason: '請給 copilot（數字 id、prts://id、舊 maa://id、JSON 或本機 .json 絕對路徑）' });
                const pf = await preflight(exec.signal, 'copilot');
                if (!pf.ok)
                    return asJson({ ok: false, todo: true, reason: pf.reason, runtime, probe: { binary: pf.probe.binary, core_ready: pf.probe.core_ready, routes: pf.probe.routes } });
                const prof = inspectProfile(pf.probe.config_dir, ctx.arkMaa.config.profile);
                if (prof.error)
                    return asJson({ ok: false, todo: false, reason: prof.error, hint: `用執行 dsh 的帳號執行：maa init -n ${prof.name}（不要加 --force）` });
                const ct = clientTypeForServer(ctx.ark.effectiveSettings().server, ctx.arkMaa.config.clientType);
                if ('error' in ct)
                    return asJson({ ok: false, todo: true, reason: ct.error, server: ctx.ark.effectiveSettings().server });
                const dryRun = args.dry_run === true;
                const skipPreflight = args.skip_preflight === true;
                const loaded = await loadCopilotDocument(input);
                if (loaded.ok !== true) {
                    return asJson({
                        ok: false, todo: false, status: 'blocked', attempted: false, reason: loaded.error, hint: loaded.hint,
                        preflight: null, runtime, argv: null, address: pf.address, profile: prof.name, client_type: ct.client_type,
                        exit_code: null, timed_out: null, stdout_tail: null, stderr_tail: null,
                    });
                }
                let preflightResult = null;
                if (!skipPreflight) {
                    const roster = ctx.ark.store.getKv('ark.box.roster') ?? null;
                    if (!roster) {
                        preflightResult = { checked: false, runnable: null, reasons: [], note: 'ArkStore 內沒有 box 資料（可用 box_import 匯入）；本次無法預檢，照常執行' };
                    }
                    else {
                        const pfCheck = evaluateCopilotPreflight({ doc: loaded.doc, roster });
                        if (pfCheck.ok !== true) {
                            return asJson({
                                ok: false, todo: false, status: 'blocked', attempted: false, reason: pfCheck.reason,
                                preflight: { checked: false, runnable: false, reasons: [] },
                                hint: 'box 資料格式有問題（缺少 owned/own 或欄位不合法）；請先重新匯入乾淨的 box',
                                runtime, argv: null, address: pf.address, profile: prof.name, client_type: ct.client_type,
                                exit_code: null, timed_out: null, stdout_tail: null, stderr_tail: null,
                            });
                        }
                        preflightResult = {
                            checked: true, runnable: pfCheck.runnable, reasons: pfCheck.reasons,
                            stats: pfCheck.stats, skipped_unknown_cap: pfCheck.skipped_unknown_cap,
                        };
                        if (!pfCheck.runnable && !dryRun) {
                            const messages = pfCheck.reasons.map(r => r.message);
                            return asJson({
                                ok: false, todo: false, status: 'blocked', attempted: false,
                                reason: messages.join('；') || 'copilot preflight 判定不可執行',
                                preflight: { checked: true, runnable: false, reasons: pfCheck.reasons, stats: pfCheck.stats, skipped_unknown_cap: pfCheck.skipped_unknown_cap },
                                hint: '先補齊/練好幹員，或改用不需要這些幹員的作業；確定要硬跑可用 skip_preflight:true（會記 skipped_preflight）。',
                                runtime, argv: null, address: pf.address, profile: prof.name, client_type: ct.client_type,
                                stage_name: loaded.stage_name, source: loaded.source, deprecated_format: loaded.deprecated_format === true,
                                exit_code: null, timed_out: null, stdout_tail: null, stderr_tail: null,
                            });
                        }
                    }
                }
                const plan = await prepareCopilotRun({
                    input,
                    dataDir: ctx.ark.config.dataDir,
                    clientType: ct.client_type,
                    address: pf.address,
                    profile: prof.name,
                    formation: args.formation === true,
                    loopTimes: Number(args.loop_times ?? 1),
                }, { preloaded: { buf: loaded.buf, source: loaded.source, deprecated_format: loaded.deprecated_format === true } });
                if (plan.ok !== true)
                    return asJson({ ok: false, todo: false, reason: plan.error, hint: plan.hint, address: pf.address, profile: prof.name, client_type: ct.client_type });
                try {
                    verifyPinnedCopilot(plan.pinned_path, plan.sha256);
                }
                catch (e) {
                    return asJson({ ok: false, todo: false, reason: `作業副本核對失敗：${e.message}`, hint: '重新抓一次作業' });
                }
                const argv = [...plan.argv, ...(dryRun ? ['--dry-run'] : [])];
                const result = await runMaaCommand(ctx.arkMaa.config.binary, argv);
                return asJson({
                    ok: result.ok,
                    todo: false,
                    status: result.ok ? 'ok' : 'failed',
                    attempted: true,
                    reason: result.ok ? null : (result.timedOut ? 'maa 執行逾時' : (result.error ?? 'maa 執行失敗')),
                    runtime,
                    argv,
                    address: pf.address,
                    profile: prof.name,
                    client_type: plan.client_type,
                    stage_name: plan.stage_name,
                    sha256: plan.sha256,
                    pinned_path: plan.pinned_path,
                    task_file: plan.task_file,
                    source: plan.source,
                    deprecated_format: plan.deprecated_format === true,
                    exit_code: result.code,
                    timed_out: result.timedOut,
                    dry_run: dryRun,
                    preflight: preflightResult,
                    ...(skipPreflight ? { skipped_preflight: true } : {}),
                    stdout_tail: tail(result.stdout),
                    stderr_tail: tail(result.stderr),
                });
            },
        })));
        // maa_startup：進大廳（按 START、點公告）。
        ctx.effect(() => registerArkTool(ctx, { module: 'ark-maa', tier: 'action' }, defineTool({
            name: 'maa_startup',
            description: '啟動遊戲並進大廳（對應 MAA startup 任務：自己按 START、點公告）。只支援 adb；未武裝時 guard deny。CLIENT_TYPE 由 server 推導（cn→Official、tw→Txwy、jp→YoStarJP、global→YoStarEN），可在 ark-maa config.clientType 覆寫。',
            parameters: {
                timeout_ms: { type: 'number', description: '選填：本次 startup 逾時（毫秒，預設 300000，範圍 10000~1800000）' },
            },
            output: { schema: openObject, render: jsonRender },
            async execute(args, exec) {
                const runtime = ctx.ark.effectiveSettings().runtime;
                const runtimeError = executionRuntimeError(runtime);
                if (runtimeError)
                    return asJson({ ok: false, todo: true, reason: runtimeError, runtime });
                const ct = clientTypeForServer(ctx.ark.effectiveSettings().server, ctx.arkMaa.config.clientType);
                if ('error' in ct)
                    return asJson({ ok: false, todo: false, reason: ct.error, server: ctx.ark.effectiveSettings().server });
                const pf = await preflight(exec.signal, 'startup');
                if (!pf.ok)
                    return asJson({ ok: false, todo: true, reason: pf.reason, runtime, probe: { binary: pf.probe.binary, core_ready: pf.probe.core_ready, routes: pf.probe.routes } });
                const prof = inspectProfile(pf.probe.config_dir, ctx.arkMaa.config.profile);
                if (prof.error)
                    return asJson({ ok: false, todo: false, reason: prof.error, hint: `用執行 dsh 的帳號執行：maa init -n ${prof.name}（不要加 --force）` });
                const built = buildStartupArgs(ct.client_type, pf.address, prof.name);
                if (!built.ok)
                    return asJson({ ok: false, todo: false, reason: built.error, hint: built.hint });
                const timeoutMs = Math.max(10_000, Math.min(30 * 60 * 1000, Math.trunc(Number(args.timeout_ms ?? 300_000))));
                const result = await runMaaCommand(ctx.arkMaa.config.binary, built.argv, timeoutMs);
                return asJson({
                    ok: result.ok,
                    todo: false,
                    reason: result.ok ? null : (result.timedOut ? 'maa startup 逾時' : (result.error ?? 'maa startup 失敗')),
                    runtime,
                    argv: built.argv,
                    address: pf.address,
                    profile: prof.name,
                    client_type: ct.client_type,
                    timeout_ms: timeoutMs,
                    exit_code: result.code,
                    timed_out: result.timedOut,
                    stdout_tail: tail(result.stdout),
                    stderr_tail: tail(result.stderr),
                });
            },
        })));
    },
};
export const name = 'ark-maa';
export const inject = ['tools', 'ark'];
export const Config = ArkMaa.Config;
export function apply(ctx, config) {
    ctx.plugin(ArkMaa, config);
    ctx.plugin(toolsPlugin);
    ctx.effect(() => ctx.ark.registerModule('ark-maa', { stage: 'P0', implemented: true, note: '探測（含自動路徑搜尋）與 argv / 任務檔建構；實際執行由 ark-auto（需 ark-guard）負責' }));
}
export { verifyPinnedCopilot, parseCopilotJson, prepareCopilotRun } from "./copilot.js";
export { resolveClientType, serverReport, checkFightExtras, fightArgv, MAA_CLIENT_TYPES } from "./fight.js";
export { prepareCopilot } from "./copilot.js";
