import { defineTool } from '@deepseek-ai/dsh-tools';
import { join } from 'node:path';
import { asJson, jsonRender, registerArkTool } from "../shared/tool-helpers.js";
import { GUIDE_FORMAT, GUIDE_HOW_TO_IMPORT, loadGuides, searchGuides } from "./library.js";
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
function reply(value) { return asJson(value); }
export const name = 'ark-guide';
export const inject = ['tools', 'ark'];
export function apply(ctx) {
    ctx.effect(() => ctx.ark.registerModule('ark-guide', {
        stage: 'P2',
        implemented: true,
        note: `L1 本地作業庫檢索（dataDir/guides/*.json，格式 ${GUIDE_FORMAT}，使用者自行匯入；L2 遠端檢索端點未驗證、未實作）`,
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
}
