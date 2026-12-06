import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { asJson, jsonRender, registerArkTool } from "../shared/tool-helpers.js";
import { loadCopilotDocument } from "../ark-maa/copilot.js";
import { DEFAULT_CAPS, LEGAL_ELITES, evaluateCopilotPreflight } from "./rules.js";
const nullableString = { oneOf: [{ type: 'string' }, { type: 'null' }] };
const ruleEnum = ['MMECH', 'MMISS', 'MZERO', 'MDATA', 'R62', 'R52', 'R4A', 'R3A', 'SUBSTITUTE_EXISTS', 'UNKNOWN_CAP', 'MIN_ELITE_OVERRIDE'];
const outputSchema = {
    type: 'object',
    additionalProperties: true,
    properties: {
        ok: { type: 'boolean', required: true },
        todo: { type: 'boolean', required: true },
        reason: nullableString,
        runnable: { type: 'boolean', required: true },
        stage_name: nullableString,
        source: { type: 'string' },
        deprecated_format: { type: 'boolean' },
        core_job: { type: 'boolean' },
        opers_total: { type: 'number' },
        key_count: { type: 'number' },
        opers: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: true,
                properties: {
                    name: { type: 'string', required: true },
                    owned: { type: 'boolean', required: true },
                    rarity: { oneOf: [{ type: 'number' }, { type: 'null' }] },
                    elite: { oneOf: [{ type: 'number' }, { type: 'null' }] },
                    level: { oneOf: [{ type: 'number' }, { type: 'null' }] },
                    potential: { oneOf: [{ type: 'number' }, { type: 'null' }] },
                    key: { type: 'boolean', required: true },
                    key_source: { oneOf: [{ type: 'string', enum: ['opers<=3', 'skill>0', 'skill_usage'] }, { type: 'null' }] },
                    verdict: { type: 'string', enum: ['ok', 'failed', 'skipped'], required: true },
                    rule: { oneOf: [{ type: 'string', enum: ruleEnum }, { type: 'null' }] },
                    message: nullableString,
                },
            },
        },
        reasons: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: true,
                properties: {
                    rule: { type: 'string', enum: ruleEnum, required: true },
                    message: { type: 'string', required: true },
                    oper: { type: 'string' },
                    elite: { oneOf: [{ type: 'number' }, { type: 'null' }] },
                    level: { oneOf: [{ type: 'number' }, { type: 'null' }] },
                },
            },
        },
        skipped_unknown_cap: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: true,
                properties: {
                    name: { type: 'string', required: true },
                    rarity: { oneOf: [{ type: 'number' }, { type: 'null' }] },
                    elite: { oneOf: [{ type: 'number' }, { type: 'null' }] },
                },
            },
        },
        stats: {
            type: 'object',
            additionalProperties: true,
            properties: {
                unknown_cap: { type: 'number', required: true },
                failed: { type: 'number', required: true },
            },
        },
        notes: { type: 'array', items: { type: 'string' } },
    },
};
function reply(value) { return asJson(value); }
export const name = 'ark-copilot-preflight';
export const inject = ['tools', 'ark'];
export function apply(ctx, config = { caps: [] }) {
    ctx.effect(() => ctx.ark.registerModule('ark-copilot-preflight', {
        stage: 'P2',
        implemented: true,
        note: 'copilot 作業可執行性預檢 copilot_preflight（tier=query；只讀 box/作業，不執行 MAA、不 spawn）',
    }));
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-copilot-preflight', tier: 'query' }, defineTool({
        name: 'copilot_preflight',
        description: '預檢 copilot 作業在本帳號 box 上「可不可執行」：吃 prts://<id>／純數字／JSON 字串／本機 .json，逐隻回 verdict 與 rule id（MMECH/MMISS/MZERO/MDATA/R62/R52/R4A/R3A/UNKNOWN_CAP），最後給 runnable。只讀不算、不執行 MAA、不 spawn；box 需先用 box_import 匯入。核心作業＝opers ≤3（6★ 門檻加嚴到 Lv70）；opers ≥4 時只有 skill>0／skill_usage 的幹員算 key，其餘視為替補（只要求存在）。',
        parameters: {
            copilot: { type: 'string', required: true, description: 'prts://<id>、純數字 id、舊 maa://<id>、JSON 字串或本機 .json 絕對路徑' },
            minEliteOverrides: { type: 'json', description: '選填：對 key 幹員額外要求最低精英化，JSON 物件（key=幹員名或 rarity "6"，值 0~2）' },
        },
        output: { schema: outputSchema, render: jsonRender },
        async execute(args) {
            const input = String(args.copilot ?? '').trim();
            if (!input)
                return reply({ ok: false, todo: false, reason: '請給 copilot（prts://<id>、純數字、JSON 字串或本機 .json 路徑）', runnable: false });
            const loaded = await loadCopilotDocument(input);
            if (loaded.ok !== true)
                return reply({ ok: false, todo: false, reason: loaded.error, hint: loaded.hint, runnable: false });
            const roster = ctx.ark.store.getKv('ark.box.roster') ?? null;
            const result = evaluateCopilotPreflight({
                doc: loaded.doc,
                roster,
                caps: config?.caps ?? [],
                minEliteOverrides: args.minEliteOverrides,
            });
            return reply({
                ...result,
                source: loaded.source,
                stage_name: loaded.stage_name ?? result.stage_name,
                ...(loaded.deprecated_format ? { deprecated_format: true } : {}),
            });
        },
    })));
}
export const Config = z.object({
    caps: z.array(z.object({
        rarity: z.number().description('稀有度 1~6'),
        elite: z.number().description('精英化 0~2'),
        max_level: z.number().description('該组合的等級上限'),
    })).default([]).description('覆寫個別 rarity×elite 的等級上限（預設見 DEFAULT_CAPS）'),
});
export default { name, inject, apply, Config };
export { DEFAULT_CAPS, LEGAL_ELITES, evaluateCopilotPreflight } from "./rules.js";
