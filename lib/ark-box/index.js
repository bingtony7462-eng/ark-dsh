import { defineTool } from '@deepseek-ai/dsh-tools';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asJson, jsonRender, openObject, registerArkTool } from "../shared/tool-helpers.js";
import { BOX_HOW_TO_IMPORT, normalizeRoster, searchOperators } from "./roster.js";
import { findSubstitute } from "./substitute.js";
import { findLatestOperBoxInfo, operBoxToImport } from "./operbox.js";
import { runMaaCommand, clientTypeForServer } from "../ark-maa/execute.js";
const ROSTER_KEY = 'ark.box.roster';
const nullableString = { oneOf: [{ type: 'string' }, { type: 'null' }] };
const nullableNumber = { oneOf: [{ type: 'number' }, { type: 'null' }] };
const skillSchema = {
    type: 'object',
    additionalProperties: true,
    properties: { name: nullableString, level: nullableNumber, mastery: nullableNumber },
};
const operatorSchema = {
    type: 'object',
    additionalProperties: true,
    properties: {
        name: { type: 'string', required: true },
        rarity: nullableNumber,
        elite: nullableNumber,
        level: nullableNumber,
        potential: nullableNumber,
        skills: { type: 'array', items: skillSchema },
        owned: { type: 'boolean', required: true },
        note: nullableString,
    },
};
const importOutput = {
    type: 'object',
    additionalProperties: true,
    properties: {
        ok: { type: 'boolean', required: true },
        todo: { type: 'boolean', required: true },
        reason: nullableString,
        imported: { type: 'number' },
        source: nullableString,
        updated_at: { type: 'string' },
        errors: { type: 'array', items: { type: 'string' } },
        how_to_import: { type: 'array', items: { type: 'string' } },
    },
};
const queryOutput = {
    type: 'object',
    additionalProperties: true,
    properties: {
        ok: { type: 'boolean', required: true },
        todo: { type: 'boolean', required: true },
        reason: nullableString,
        count: { type: 'number' },
        source: nullableString,
        updated_at: { type: 'string' },
        results: { type: 'array', items: operatorSchema },
        how_to_import: { type: 'array', items: { type: 'string' } },
    },
};
function reply(value) { return asJson(value); }
const farmStageSchema = {
    type: 'object',
    additionalProperties: true,
    properties: {
        stage_id: { type: 'string', required: true },
        code: { type: 'string', required: true },
        ap_cost: { type: 'number', required: true },
        times: { type: 'number', required: true },
        quantity: { type: 'number', required: true },
        per_sanity_yield: { type: 'number', required: true },
        std_dev: nullableNumber,
        sample_insufficient: { type: 'boolean', required: true },
        sanity_for_quantity: nullableNumber,
    },
};
const farmOutputSchema = {
    type: 'object',
    additionalProperties: true,
    properties: {
        ok: { type: 'boolean', required: true },
        todo: { type: 'boolean', required: true },
        reason: nullableString,
        item: { type: 'object', additionalProperties: true },
        candidates: { type: 'array', items: { type: 'object', additionalProperties: true } },
        quantity: nullableNumber,
        min_samples: { type: 'number' },
        results: { type: 'array', items: farmStageSchema },
        low_confidence: { type: 'array', items: farmStageSchema },
        excluded: { type: 'array', items: { type: 'object', additionalProperties: true } },
        data_source: { type: 'object', additionalProperties: true },
        note: nullableString,
        cache: { type: 'object', additionalProperties: true },
    },
};
export const name = 'ark-box';
export const inject = ['tools', 'ark', 'arkMaa', 'arkDevice'];
export function apply(ctx) {
    ctx.effect(() => ctx.ark.registerModule('ark-box', {
        stage: 'P2',
        implemented: true,
        note: '倉庫匯入（box_import，tier=configure）、查詢（box_query，tier=query）、材料刷取效率（box_find_substitute，tier=query）、一鍵 OperBox→box（guide_box_build，tier=action，執行 MAA）',
    }));
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-box', tier: 'configure' }, defineTool({
        name: 'box_import',
        description: '匯入帳號倉庫 JSON（幹員/稀有度/精英化/等級/潛能/技能）到本機 ArkStore，供 box_query 查詢。只寫本機資料，不操作遊戲、不連網。',
        parameters: {
            json: { type: 'string', description: '貼上的 JSON 字串（最外層可以是陣列，或 {"operators":[...]}）' },
            path: { type: 'string', description: '本機 JSON 檔案的絕對路徑（與 json 二選一）' },
            source: { type: 'string', description: '選填：資料來源標籤（例如 "手動整理 2026-11"' },
        },
        output: { schema: importOutput, render: jsonRender },
        async execute(args) {
            if (args.json && args.path)
                return reply({ ok: false, todo: false, reason: 'json 與 path 只能給一個', how_to_import: BOX_HOW_TO_IMPORT });
            if (!args.json && !args.path)
                return reply({ ok: false, todo: false, reason: '請給 json（貼上）或 path（本機檔案）', how_to_import: BOX_HOW_TO_IMPORT });
            let text = args.json;
            if (text === undefined && args.path) {
                try {
                    text = readFileSync(args.path, 'utf8');
                }
                catch (e) {
                    return reply({ ok: false, todo: false, reason: `讀取檔案失敗：${e.message}`, how_to_import: BOX_HOW_TO_IMPORT });
                }
            }
            let parsed;
            try {
                parsed = JSON.parse(text);
            }
            catch (e) {
                return reply({ ok: false, todo: false, reason: `JSON 解析失敗：${e.message}`, how_to_import: BOX_HOW_TO_IMPORT });
            }
            const normalized = normalizeRoster(parsed, args.source ?? null);
            if (!normalized.roster) {
                return reply({ ok: false, todo: false, reason: '匯入格式錯誤（沒有寫入任何資料）', errors: normalized.errors, how_to_import: BOX_HOW_TO_IMPORT });
            }
            if (!ctx.ark.store.sqliteOk) {
                return reply({ ok: false, todo: false, reason: `ArkStore 的 SQLite 不可用：${ctx.ark.store.info().sqlite_error ?? 'unknown'}`, how_to_import: BOX_HOW_TO_IMPORT });
            }
            try {
                ctx.ark.store.setKv(ROSTER_KEY, normalized.roster);
            }
            catch (e) {
                return reply({ ok: false, todo: false, reason: `寫入 ArkStore 失敗：${e.message}`, how_to_import: BOX_HOW_TO_IMPORT });
            }
            ctx.ark.store.log(ctx.ark.newRunId(), 'ark-box', 'roster_imported', {
                count: normalized.roster.operators.length,
                source: normalized.roster.source,
            });
            return reply({
                ok: true,
                todo: false,
                reason: null,
                imported: normalized.roster.operators.length,
                source: normalized.roster.source,
                updated_at: normalized.roster.updated_at,
            });
        },
    })));
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-box', tier: 'query' }, defineTool({
        name: 'box_query',
        description: '查詢本機 ArkStore 內的帳號倉庫（box_import 匯入的資料）：按名稱/稀有度/精英化/技能/潛能過濾。唯讀、不連網。尚未匯入時回 todo:true。',
        parameters: {
            name: { type: 'string', description: '幹員名稱或片段' },
            rarity: { type: 'number', description: '稀有度（1~6）' },
            elite: { type: 'number', description: '精英化階段（0~2）' },
            skill: { type: 'string', description: '技能名稱或片段' },
            potential: { type: 'number', description: '潛能（0~6）' },
            limit: { type: 'number', description: '最多回傳幾筆（預設 50，上限 200）' },
        },
        output: { schema: queryOutput, render: jsonRender },
        async execute(args) {
            const roster = ctx.ark.store.getKv(ROSTER_KEY);
            if (!roster || !Array.isArray(roster.operators) || roster.operators.length === 0) {
                return reply({
                    ok: false,
                    todo: true,
                    reason: '尚未匯入任何倉庫資料（ArkStore 內沒有 ark.box.roster）',
                    how_to_import: BOX_HOW_TO_IMPORT,
                });
            }
            const results = searchOperators(roster, args);
            return reply({
                ok: true,
                todo: false,
                reason: null,
                count: results.length,
                source: roster.source,
                updated_at: roster.updated_at,
                results,
            });
        },
    })));
    // 材料刷取效率：企鵝物流（penguin-stats.io）只有 CN/JP/KR/US，台服沒有統計。
    // 所以輸出一定標「TW 無資料、以 CN 參考」；資料量大（1MB+）走本地快取，TTL 12h、可 refresh。
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-box', tier: 'query' }, defineTool({
        name: 'box_find_substitute',
        description: '材料刷取效率：用企鵝物流 CN 統計＋關卡理智成本算「每理智產出」，排出最佳刷取關卡（低樣本另列）。台服沒有統計，輸出會標示以 CN 參考；只 GET、不送使用者資料，8 秒逾時。',
        parameters: {
            item: { type: 'string', description: '材料名稱（中文/英文）或 itemId，例如 "固源岩" 或 "30012"' },
            quantity: { type: 'number', description: '選填：想刷幾個（用來估需要多少理智）' },
            min_samples: { type: 'number', description: '選填：樣本門檻（預設 300；低於此值列入 low_confidence）' },
            limit: { type: 'number', description: '選填：最多回幾個關卡（預設 10，上限 50）' },
            refresh: { type: 'boolean', description: '選填：true = 忽略快取強制重抓（企鵝物流回應 1MB+）' },
            cache_ttl_ms: { type: 'number', description: '選填：快取有效期（預設 12 小時）' },
        },
        output: { schema: farmOutputSchema, render: jsonRender },
        async execute(args) {
            // 薄殼：核心在 substitute.ts（planner 直接 import 同一支，不走巢狀工具呼叫）。
            return reply(await findSubstitute(ctx.ark.config.dataDir, {
                item: String(args.item ?? ''),
                quantity: args.quantity,
                min_samples: args.min_samples,
                limit: args.limit,
                refresh: args.refresh === true,
                cache_ttl_ms: args.cache_ttl_ms,
            }));
        },
    })));
    // 一鍵 OperBox → box_import：跑 maa run（OperBox 任務檔）→ 讀 asst.log 最新 OperBoxInfo → 寫 ArkStore。
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-box', tier: 'action' }, defineTool({
        name: 'guide_box_build',
        description: '用 MAA 的 OperBox 任務重建本機 box（tier=action，會執行 maa-cli；只支援 adb）。流程：寫 OperBox 任務檔（client_type 由 server 推導）→ `maa run` → 從 %APPDATA%\\loong\\maa\\data\\debug\\asst.log 取最近一筆 OperBoxInfo → own_opers 帶練度、all_opers 只補 own=false 的名字 → 匯入 ArkStore。遊戲必須停在主畫面（否則 MAA 會重試 OperBoxBegin 約 17 秒後 Error）。',
        parameters: {
            timeout_ms: { type: 'number', description: '選填：maa 執行逾時（毫秒，預設 600000＝10 分鐘，範圍 60000~1800000）' },
        },
        output: { schema: openObject, render: jsonRender },
        async execute(args, exec) {
            const runtime = ctx.ark.effectiveSettings().runtime;
            if (runtime !== 'adb') {
                const reason = runtime === 'win32'
                    ? 'PC 端（win32）尚不支援 MAA 執行；請改用 MuMu 12 + ADB'
                    : '只有 adb 後端支援執行類工具（OperBox 需 MAA 連線模擬器）';
                return asJson({ ok: false, todo: true, reason, runtime });
            }
            const ct = clientTypeForServer(ctx.ark.effectiveSettings().server, ctx.arkMaa.config.clientType);
            if ('error' in ct)
                return asJson({ ok: false, todo: false, reason: ct.error, server: ctx.ark.effectiveSettings().server });
            const profile = ctx.arkMaa.config.profile;
            let address;
            try {
                address = await ctx.arkDevice.fightAddress(exec.signal);
            }
            catch (e) {
                return asJson({ ok: false, todo: true, reason: `無法取得 ADB 目標：${e.message}` });
            }
            const taskDir = join(ctx.ark.config.dataDir, 'maa-tasks');
            mkdirSync(taskDir, { recursive: true });
            const base = join(taskDir, `operbox-${Date.now().toString(36)}`);
            const taskFile = `${base}.json`;
            writeFileSync(taskFile, JSON.stringify({ client_type: ct.client_type, tasks: [{ type: 'OperBox' }] }, null, 2) + '\n');
            const timeoutMs = Math.max(60_000, Math.min(30 * 60_000, Math.trunc(Number(args.timeout_ms ?? 600_000))));
            const argv = ['run', base, '-a', address, '-p', profile];
            const run = await runMaaCommand(ctx.arkMaa.config.binary, argv, timeoutMs);
            const tail = (s) => (s.length > 1200 ? `…${s.slice(-1200)}` : s);
            if (!run.ok) {
                return asJson({
                    ok: false, todo: false, reason: run.timedOut ? 'maa OperBox 逾時' : (run.error ?? 'maa OperBox 執行失敗'),
                    hint: '請先回到遊戲主畫面再試（MAA 在 OperBoxBegin 會重試約 17 秒後 Error）；並確認模擬器已連上 adb。',
                    argv, task_file: taskFile, address, profile, client_type: ct.client_type,
                    exit_code: run.code, timed_out: run.timedOut, stdout_tail: tail(run.stdout), stderr_tail: tail(run.stderr),
                });
            }
            const logPath = process.env.ARK_MAA_ASST_LOG || join(process.env.APPDATA ?? '', 'loong', 'maa', 'data', 'debug', 'asst.log');
            let logText;
            try {
                logText = readFileSync(logPath, 'utf8');
            }
            catch (e) {
                return asJson({ ok: false, todo: true, reason: `找不到 MAA asst.log（${logPath}）：${e.message}`, hint: '確認 MAA 的資料目錄在 %APPDATA%\\loong\\maa；或設定 ARK_MAA_ASST_LOG 指向正確檔案。', executable: false });
            }
            const info = findLatestOperBoxInfo(logText);
            if (!info) {
                return asJson({ ok: false, todo: true, reason: `asst.log 內找不到 OperBoxInfo（${logPath}）`, hint: 'MAA 可能沒有完成 OperBox，或還沒跑過；請先回到主畫面再試。', log_path: logPath });
            }
            if (!info.done) {
                return asJson({ ok: false, todo: false, reason: 'OperBoxInfo 顯示 done=false（MAA 沒有完成 OperBox）', hint: '請先回到遊戲主畫面再試。', log_path: logPath });
            }
            const operators = operBoxToImport(info);
            const normalized = normalizeRoster({ operators }, `maa OperBox (${logPath})`);
            if (!normalized.roster) {
                return asJson({ ok: false, todo: false, reason: `OperBox 轉 box_import 失敗：${normalized.errors.join('；')}`, hint: '這是資料格式問題，請把這則訊息回報；box 沒有被改動。', log_path: logPath });
            }
            ctx.ark.store.setKv(ROSTER_KEY, normalized.roster);
            ctx.ark.store.log(ctx.ark.newRunId(), 'ark-box', 'box_built_from_maa', { owned: operators.filter(o => o.owned).length, total: operators.length, log_path: logPath });
            return asJson({
                ok: true, todo: false, reason: null,
                owned: operators.filter(o => o.owned).length,
                total: operators.length,
                source: 'maa-operbox',
                log_path: logPath,
                task_file: taskFile,
                argv,
                address,
                profile,
                client_type: ct.client_type,
                exit_code: run.code,
            });
        },
    })));
}
