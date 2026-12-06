import { defineTool } from '@deepseek-ai/dsh-tools';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asJson, jsonRender, openObject, registerArkTool } from "../shared/tool-helpers.js";
import { GUIDE_FORMAT, GUIDE_HOW_TO_IMPORT, loadGuides, normalizeGuideEntries, searchGuides } from "./library.js";
import { cacheFileName, readRemoteCache, searchRemoteGuides, toGuideEntries, writeRemoteCache } from "./remote.js";
import { fetchBiliGuides } from "./bili.js";
const nullableString = { oneOf: [{ type: 'string' }, { type: 'null' }] };
const entrySchema = {
    type: 'object',
    additionalProperties: true,
    properties: {
        id: { type: 'string', required: true },
        stage: { type: 'string', required: true },
        title: nullableString,
        operators: { type: 'array', items: { type: 'string' } },
        tags: { type: 'array', items: { type: 'string' } },
        author: nullableString,
        url: nullableString,
        source: nullableString,
        note: nullableString,
    },
};
const outputSchema = {
    type: 'object',
    additionalProperties: true,
    properties: {
        ok: { type: 'boolean', required: true },
        todo: { type: 'boolean', required: true },
        reason: nullableString,
        count: { type: 'number' },
        results: { type: 'array', items: entrySchema },
        errors: {
            type: 'array',
            items: { type: 'object', additionalProperties: true, properties: { file: { type: 'string', required: true }, error: { type: 'string', required: true } } },
        },
        how_to_import: { type: 'array', items: { type: 'string' } },
        data_source: {
            type: 'object',
            additionalProperties: true,
            properties: { kind: { type: 'string', required: true }, dir: { type: 'string' }, format: { type: 'string' }, entries: { type: 'number' } },
        },
    },
};
const importOutputSchema = {
    type: 'object',
    additionalProperties: true,
    properties: {
        ok: { type: 'boolean', required: true },
        todo: { type: 'boolean', required: true },
        reason: nullableString,
        imported: { type: 'number' },
        file: { type: 'string' },
        format: { type: 'string' },
        errors: { type: 'array', items: { type: 'string' } },
        how_to_import: { type: 'array', items: { type: 'string' } },
    },
};
const nullableNumber = { oneOf: [{ type: 'number' }, { type: 'null' }] };
const remoteMatchSchema = {
    type: 'object',
    additionalProperties: true,
    properties: {
        id: { type: 'number', required: true },
        stage_name: { type: 'string', required: true },
        title: nullableString,
        uploader: nullableString,
        views: nullableNumber,
        upload_time: nullableString,
        opers: { type: 'array', items: { type: 'string' } },
        actions: nullableNumber,
    },
};
const remoteOutput = {
    type: 'object',
    additionalProperties: true,
    properties: {
        ok: { type: 'boolean', required: true },
        todo: { type: 'boolean', required: true },
        reason: nullableString,
        cached: { type: 'boolean' },
        endpoint: { type: 'string' },
        stage: { type: 'string' },
        keyword: nullableString,
        level_keyword: nullableString,
        matches: { type: 'array', items: remoteMatchSchema },
        scanned: { type: 'object', additionalProperties: true },
        total_available: nullableNumber,
        fetched_at: { type: 'string' },
        note: nullableString,
        cache: { type: 'object', additionalProperties: true },
    },
};
function reply(value) { return asJson(value); }
export const name = 'ark-guide';
export const inject = ['tools', 'ark'];
export function apply(ctx) {
    ctx.effect(() => ctx.ark.registerModule('ark-guide', {
        stage: 'P2',
        implemented: true,
        note: `L1 本地作業庫（dataDir/guides/*.json）：guide_search + guide_import；L2 遠端檢索：guide_search_remote；L3：guide_fetch_bili（抓 B 站影片簡介＋置頂評論抽 prts:// 作業碼；見 docs/bilibili-l3-probe.md）`,
    }));
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-guide', tier: 'query' }, defineTool({
        name: 'guide_search',
        description: '搜尋本地作業庫（L1）：按關卡 / 幹員 / 標籤 / 關鍵字過濾使用者匯入的作業 JSON。唯讀，不連網。資料庫不存在時回 todo:true 與匯入方式。',
        parameters: {
            stage: { type: 'string', description: '關卡名稱或片段，例如 "1-7"、"CE-5"' },
            operator: { type: 'string', description: '幹員名稱或片段，例如 "阿米婭"' },
            tag: { type: 'string', description: '標籤或片段，例如 "低配"、"無六星"' },
            keyword: { type: 'string', description: '在標題 / 作者 / 網址 / 備註等欄位做全文片語比對' },
            limit: { type: 'number', description: '最多回傳幾筆（預設 20，上限 100）' },
        },
        output: { schema: outputSchema, render: jsonRender },
        async execute(args) {
            const dir = join(ctx.ark.config.dataDir, 'guides');
            const dataSource = { kind: 'local_files', dir, format: GUIDE_FORMAT };
            let load;
            try {
                load = loadGuides(dir);
            }
            catch (e) {
                return reply({ ok: false, todo: false, reason: `讀取本地作業庫失敗：${e.message}`, how_to_import: GUIDE_HOW_TO_IMPORT, data_source: dataSource });
            }
            if (load.files === 0) {
                return reply({
                    ok: false,
                    todo: true,
                    reason: `本地作業庫不存在或沒有任何 *.json（${dir}）`,
                    how_to_import: GUIDE_HOW_TO_IMPORT,
                    data_source: dataSource,
                });
            }
            if (load.entries.length === 0) {
                return reply({
                    ok: false,
                    todo: false,
                    reason: '作業庫檔案存在，但全部解析失敗（一個可用的作業都沒有）',
                    errors: load.errors,
                    how_to_import: GUIDE_HOW_TO_IMPORT,
                    data_source: dataSource,
                });
            }
            const results = searchGuides(load.entries, args);
            return reply({
                ok: true,
                todo: false,
                reason: null,
                count: results.length,
                results,
                errors: load.errors,
                data_source: { ...dataSource, entries: load.entries.length },
            });
        },
    })));
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-guide', tier: 'configure' }, defineTool({
        name: 'guide_import',
        description: '匯入作業 JSON（貼上 json 或指定本機 path）到 dataDir/guides/，供 guide_search 檢索。整批驗證、壞資料整批拒絕、不半套寫入；只寫本機檔、不連網、不操作遊戲。',
        parameters: {
            json: { type: 'string', description: '貼上的作業 JSON（陣列，或 {"format":"ark-guide/1","entries":[...]}）' },
            path: { type: 'string', description: '本機 JSON 檔案絕對路徑（與 json 二選一）' },
            filename: { type: 'string', description: '選填：寫入的檔名（僅限英數 . _ -，必須 .json；預設 imported-<時間>.json）' },
        },
        output: { schema: importOutputSchema, render: jsonRender },
        async execute(args) {
            if (args.json && args.path)
                return reply({ ok: false, todo: false, reason: 'json 與 path 只能給一個', how_to_import: GUIDE_HOW_TO_IMPORT });
            if (!args.json && !args.path)
                return reply({ ok: false, todo: false, reason: '請給 json（貼上）或 path（本機檔案）', how_to_import: GUIDE_HOW_TO_IMPORT });
            let text = args.json;
            if (text === undefined && args.path) {
                try {
                    text = readFileSync(args.path, 'utf8');
                }
                catch (e) {
                    return reply({ ok: false, todo: false, reason: `讀取檔案失敗：${e.message}`, how_to_import: GUIDE_HOW_TO_IMPORT });
                }
            }
            let parsed;
            try {
                parsed = JSON.parse(text);
            }
            catch (e) {
                return reply({ ok: false, todo: false, reason: `JSON 解析失敗：${e.message}`, how_to_import: GUIDE_HOW_TO_IMPORT });
            }
            const normalized = normalizeGuideEntries(parsed);
            if (normalized.errors.length) {
                return reply({ ok: false, todo: false, reason: '匯入格式錯誤（沒有寫入任何資料）', errors: normalized.errors, how_to_import: GUIDE_HOW_TO_IMPORT });
            }
            const requested = args.filename?.trim();
            if (requested && !/^[A-Za-z0-9._-]+\.json$/.test(requested)) {
                return reply({ ok: false, todo: false, reason: 'filename 只接受英數、.、_、-，且必須以 .json 結尾', how_to_import: GUIDE_HOW_TO_IMPORT });
            }
            const file = requested ?? `imported-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
            const dir = join(ctx.ark.config.dataDir, 'guides');
            try {
                mkdirSync(dir, { recursive: true });
                writeFileSync(join(dir, file), JSON.stringify({ format: GUIDE_FORMAT, entries: normalized.entries }, null, 2) + '\n');
            }
            catch (e) {
                return reply({ ok: false, todo: false, reason: `寫入作業庫失敗：${e.message}`, how_to_import: GUIDE_HOW_TO_IMPORT });
            }
            ctx.ark.store.log(ctx.ark.newRunId(), 'ark-guide', 'guide_imported', { file, count: normalized.entries.length });
            return reply({ ok: true, todo: false, reason: null, imported: normalized.entries.length, file, format: GUIDE_FORMAT });
        },
    })));
    // L2 遠端檢索：站方沒有關卡篩選（實測 stage 參數被忽略），所以是「分頁掃描 + 客戶端過濾」。
    // 詳細探測紀錄見 docs/copilot-search-probe.md；任何失敗都回 todo:true，不吞錯、不編資料。
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-guide', tier: 'query' }, defineTool({
        name: 'guide_search_remote',
        description: '遠端作業檢索（prts.maa.plus）：可用 `level_keyword` 讓站方做伺服器端關卡篩選（如 easy_13-19／tough_13-19，一頁抓完），或用 `stage` 在客戶端用 stage_name 過濾（站方沒有通用的 stage 篩選），可寫本地 guides 快取。只送 page/limit/level_keyword，不送 box/log。逾時 8 秒。',
        parameters: {
            stage: { type: 'string', description: '關卡名稱（比對作業的 stage_name，例如 "1-7"、"CE-5"）；與 level_keyword 至少給一個' },
            level_keyword: { type: 'string', description: '選填：站方伺服器端篩選，直接透傳 `level_keyword`（例如 "easy_13-19"、"tough_13-19"）；有給時預設一頁抓完（每頁 100、上限 200 筆）' },
            keyword: { type: 'string', description: '選填：再用關鍵字比對標題／上傳者' },
            limit: { type: 'number', description: '最多回傳幾筆（一般模式預設 20／上限 50；level_keyword 模式預設 200／上限 200）' },
            max_pages: { type: 'number', description: '最多掃幾頁（一般預設 4；level_keyword 模式預設 1；上限 20）' },
            page_size: { type: 'number', description: '每頁筆數（一般預設 50；level_keyword 模式預設 100；上限 100）' },
            cache: { type: 'boolean', description: '是否讀寫本地快取（預設 true）；false = 強制重抓且不寫檔' },
            cache_ttl_ms: { type: 'number', description: '快取有效期（毫秒，預設 6 小時）' },
        },
        output: { schema: remoteOutput, render: jsonRender },
        async execute(args) {
            const stage = args.stage?.trim() ?? '';
            const levelKeyword = args.level_keyword?.trim() || null;
            if (!stage && !levelKeyword)
                return reply({ ok: false, todo: false, reason: '請給 stage（例如 "1-7"）或 level_keyword（例如 "easy_13-19"）' });
            const keyword = args.keyword?.trim() || null;
            const dir = join(ctx.ark.config.dataDir, 'guides');
            const file = cacheFileName(stage, keyword, levelKeyword);
            const cacheOn = args.cache !== false;
            const ttl = Math.max(0, Math.min(7 * 24 * 3600 * 1000, Math.trunc(args.cache_ttl_ms ?? 6 * 3600 * 1000)));
            if (cacheOn) {
                const cached = readRemoteCache(join(dir, file), ttl);
                if (cached) {
                    return reply({
                        ok: true, todo: false, reason: null, cached: true,
                        endpoint: cached.meta.endpoint, stage, keyword: cached.meta.keyword, level_keyword: cached.meta.level_keyword,
                        matches: cached.meta.matches,
                        scanned: { pages: 0, items: 0, stopped_by: 'cache' },
                        total_available: cached.meta.total_available,
                        fetched_at: cached.meta.fetched_at,
                        note: '來自本地快取（沒有發出網路請求）；要強制重抓請帶 cache:false',
                        cache: { file, ttl_ms: ttl, written: false },
                    });
                }
            }
            const result = await searchRemoteGuides({
                stage,
                levelKeyword: levelKeyword ?? undefined,
                keyword: keyword ?? undefined,
                limit: args.limit,
                maxPages: args.max_pages,
                pageSize: args.page_size,
            });
            if (!result.ok) {
                return reply({ ...result, cached: false, cache: { file, ttl_ms: ttl, written: false } });
            }
            let cachePath = null;
            if (cacheOn) {
                try {
                    cachePath = writeRemoteCache(dir, file, result, toGuideEntries(result));
                }
                catch {
                    cachePath = null;
                }
            }
            return reply({
                ...result,
                cached: false,
                cache: { file, ttl_ms: ttl, written: cachePath !== null, path: cachePath },
            });
        },
    })));
    // L3：B 站影片簡介＋置頂評論 → 抽 prts:// 作業碼（給 maa_copilot 用）。
    // 只連 api.bilibili.com；view 端點不自訂 UA（自訂會 412）、reply 端點要瀏覽器 UA（預設會 -352）。
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-guide', tier: 'query' }, defineTool({
        name: 'guide_fetch_bili',
        description: '抓 B 站影片的簡介與置頂評論，抽出 prts://／maa:// 作業碼候選（給 maa_copilot 用）。只接受 BV 號／av 號／bilibili.com 影片連結；只連 api.bilibili.com；逾時 8 秒。被 B 站風控（412／-352／12002）會回 ok:false 與 risk_control，不拋錯。',
        parameters: {
            video: { type: 'string', description: 'BV 號（BV1xxxxxxxxx）、av 號（av31061）或 bilibili.com/video/… 連結', required: true },
        },
        output: { schema: openObject, render: jsonRender },
        async execute(args) {
            const result = await fetchBiliGuides(String(args.video ?? ''));
            return reply(result);
        },
    })));
}
