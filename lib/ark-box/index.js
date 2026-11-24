import { defineTool } from '@deepseek-ai/dsh-tools';
import { readFileSync } from 'node:fs';
import { asJson, jsonRender, registerArkTool } from "../shared/tool-helpers.js";
import { BOX_HOW_TO_IMPORT, normalizeRoster, searchOperators } from "./roster.js";
import { DEFAULT_MIN_SAMPLES, PENGUIN_CACHE_TTL_MS, PENGUIN_URLS, TW_PROXY_NOTE, cachePath, computeFarmEfficiency, fetchPenguinJson, penguinCacheDir, readPenguinCacheEntry, resolveItem, writePenguinCache, } from "./penguin.js";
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
export const inject = ['tools', 'ark'];
export function apply(ctx) {
    ctx.effect(() => ctx.ark.registerModule('ark-box', {
        stage: 'P2',
        implemented: true,
        note: '倉庫匯入（box_import，tier=configure）、查詢（box_query，tier=query）、材料刷取效率（box_find_substitute，tier=query，用企鵝物流 CN 統計當 TW 參考）',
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
            const dataSource = { server: 'CN', proxy_for: 'TW', urls: { ...PENGUIN_URLS }, fetched_at: null };
            const base = { data_source: dataSource, note: TW_PROXY_NOTE };
            const query = args.item?.trim();
            if (!query)
                return reply({ ok: false, todo: false, reason: '請給 item（材料名稱或 itemId）', ...base });
            const dir = penguinCacheDir(ctx.ark.config.dataDir);
            const refresh = args.refresh === true;
            const ttl = Math.max(0, Math.min(7 * 24 * 3600 * 1000, Math.trunc(args.cache_ttl_ms ?? PENGUIN_CACHE_TTL_MS)));
            let hits = 0;
            let misses = 0;
            const load = async (key, url) => {
                const file = cachePath(dir, key);
                if (!refresh) {
                    const cached = readPenguinCacheEntry(file, ttl);
                    if (cached) {
                        hits += 1;
                        if (!dataSource.fetched_at || cached.fetched_at > dataSource.fetched_at)
                            dataSource.fetched_at = cached.fetched_at;
                        return { ok: true, data: cached.data };
                    }
                }
                misses += 1;
                const fetched = await fetchPenguinJson(url);
                if (!fetched.ok)
                    return { ok: false, reason: fetched.reason };
                try {
                    writePenguinCache(file, url, fetched.data);
                }
                catch { /* 快取寫入失敗不影響本次結果 */ }
                if (!dataSource.fetched_at || fetched.fetched_at > dataSource.fetched_at)
                    dataSource.fetched_at = fetched.fetched_at;
                return { ok: true, data: fetched.data };
            };
            const items = await load('items', PENGUIN_URLS.items);
            if (!items.ok)
                return reply({ ok: false, todo: true, reason: items.reason, ...base, cache: { dir, ttl_ms: ttl, refresh, hits, misses } });
            const stages = await load('stages', PENGUIN_URLS.stages);
            if (!stages.ok)
                return reply({ ok: false, todo: true, reason: stages.reason, ...base, cache: { dir, ttl_ms: ttl, refresh, hits, misses } });
            const matrix = await load('matrix', PENGUIN_URLS.matrix);
            if (!matrix.ok)
                return reply({ ok: false, todo: true, reason: matrix.reason, ...base, cache: { dir, ttl_ms: ttl, refresh, hits, misses } });
            const resolved = resolveItem(items.data, query);
            if ('error' in resolved)
                return reply({ ok: false, todo: false, reason: resolved.error, ...base, cache: { dir, ttl_ms: ttl, refresh, hits, misses } });
            if ('candidates' in resolved) {
                return reply({
                    ok: false,
                    todo: false,
                    reason: `「${query}」對到多個材料，請用 itemId 指定`,
                    candidates: resolved.candidates.map(c => ({ itemId: c.itemId, name: c.name, name_i18n: c.name_i18n ?? null })),
                    ...base,
                    cache: { dir, ttl_ms: ttl, refresh, hits, misses },
                });
            }
            const plan = computeFarmEfficiency({
                matrix: Array.isArray(matrix.data.matrix) ? matrix.data.matrix : [],
                stages: stages.data,
                itemId: resolved.item.itemId,
                minSamples: args.min_samples,
                quantity: args.quantity,
                limit: args.limit,
            });
            return reply({
                ok: true,
                todo: false,
                reason: null,
                item: { itemId: resolved.item.itemId, name: resolved.item.name, name_i18n: resolved.item.name_i18n ?? null },
                quantity: args.quantity ?? null,
                min_samples: args.min_samples ?? DEFAULT_MIN_SAMPLES,
                results: plan.results,
                low_confidence: plan.low_confidence,
                excluded: plan.excluded,
                ...base,
                cache: { dir, ttl_ms: ttl, refresh, hits, misses },
            });
        },
    })));
}
