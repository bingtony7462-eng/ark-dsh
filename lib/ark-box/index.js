import { defineTool } from '@deepseek-ai/dsh-tools';
import { readFileSync } from 'node:fs';
import { asJson, jsonRender, registerArkTool } from "../shared/tool-helpers.js";
import { BOX_HOW_TO_IMPORT, normalizeRoster, searchOperators } from "./roster.js";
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
export const name = 'ark-box';
export const inject = ['tools', 'ark'];
export function apply(ctx) {
    ctx.effect(() => ctx.ark.registerModule('ark-box', {
        stage: 'P2',
        implemented: true,
        note: '倉庫匯入（box_import，tier=configure）與查詢（box_query，tier=query）；只收使用者匯入的 JSON，無網路來源',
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
}
