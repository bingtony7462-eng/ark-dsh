import { defineTool } from '@deepseek-ai/dsh-tools';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asJson, jsonRender, registerArkTool } from "../shared/tool-helpers.js";
import { GUIDE_FORMAT, GUIDE_HOW_TO_IMPORT, loadGuides, normalizeGuideEntries, searchGuides } from "./library.js";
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
function reply(value) { return asJson(value); }
export const name = 'ark-guide';
export const inject = ['tools', 'ark'];
export function apply(ctx) {
    ctx.effect(() => ctx.ark.registerModule('ark-guide', {
        stage: 'P2',
        implemented: true,
        note: `L1 本地作業庫：guide_search（查詢）+ guide_import（匯入 dataDir/guides/*.json，格式 ${GUIDE_FORMAT}）；L2 遠端檢索端點未驗證、未實作`,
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
}
