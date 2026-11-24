import { defineTool } from '@deepseek-ai/dsh-tools';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { asJson, jsonRender, registerArkTool } from "../shared/tool-helpers.js";
import { COPILOT_ACTION_TYPES } from "./schema.js";
import { validateCopilot } from "./schema.js";
import { dryRunCopilot } from "./plan.js";
import { diagnoseCopilotFailure } from "./diagnose.js";
const nullableString = { oneOf: [{ type: 'string' }, { type: 'null' }] };
const stringList = { type: 'array', items: { type: 'string' } };
const validateOutput = {
    type: 'object',
    additionalProperties: true,
    properties: {
        ok: { type: 'boolean', required: true },
        todo: { type: 'boolean', required: true },
        reason: nullableString,
        source: { type: 'string' },
        stage_name: nullableString,
        action_types: { type: 'array', items: { type: 'string', enum: COPILOT_ACTION_TYPES } },
        errors: stringList,
        warnings: stringList,
        how_to_provide: stringList,
    },
};
const dryRunOutput = {
    type: 'object',
    additionalProperties: true,
    properties: {
        ok: { type: 'boolean', required: true },
        todo: { type: 'boolean', required: true },
        reason: nullableString,
        stage: nullableString,
        title: nullableString,
        errors: stringList,
        warnings: stringList,
        plan: { type: 'object', additionalProperties: true },
        conflicts: { type: 'array', items: { type: 'object', additionalProperties: true } },
        box: { type: 'object', additionalProperties: true },
        notes: stringList,
    },
};
const diagnoseOutput = {
    type: 'object',
    additionalProperties: true,
    properties: {
        ok: { type: 'boolean', required: true },
        todo: { type: 'boolean', required: true },
        reason: nullableString,
        log_source: nullableString,
        hypotheses: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: true,
                properties: {
                    cause: { type: 'string', required: true },
                    label: { type: 'string', required: true },
                    score: { type: 'number', required: true },
                    confidence: { type: 'string', enum: ['high', 'medium', 'low'], required: true },
                    evidence: stringList,
                },
            },
        },
        notes: stringList,
        how_to_provide: stringList,
    },
};
function reply(value) { return asJson(value); }
function readJsonArg(json, path) {
    if (json && path)
        return { parsed: null, error: 'json 與 path 只能給一個', source: '', missing: false };
    let text = json;
    let source = 'pasted';
    if (text === undefined && path) {
        try {
            text = readFileSync(path, 'utf8');
            source = path;
        }
        catch (e) {
            return { parsed: null, error: `讀取檔案失敗：${e.message}`, source: path, missing: false };
        }
    }
    if (text === undefined)
        return { parsed: null, error: null, source: '', missing: true };
    try {
        return { parsed: JSON.parse(text), error: null, source, missing: false };
    }
    catch (e) {
        return { parsed: null, error: `JSON 解析失敗：${e.message}`, source, missing: false };
    }
}
function latestLogFile(logDir) {
    try {
        const files = readdirSync(logDir).filter(n => n.toLowerCase().endsWith('.jsonl')).map(n => join(logDir, n));
        if (!files.length)
            return null;
        files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
        return files[0] ?? null;
    }
    catch {
        return null;
    }
}
const HOW_TO_PROVIDE = [
    '貼上：copilot_diagnose { log: "<log 內容>", copilot: "<作業 JSON>" }',
    '本機檔：copilot_diagnose { log_path: "C:\\\\path\\\\maa.log", copilot_path: "C:\\\\path\\\\copilot.json" }',
    '不給 log 時，會自動讀 <dataDir>/logs/ 內最新的 *.jsonl（ark-dsh 自己的日誌）',
];
export const name = 'ark-copilot';
export const inject = ['tools', 'ark'];
export function apply(ctx) {
    ctx.effect(() => ctx.ark.registerModule('ark-copilot', {
        stage: 'P2',
        implemented: true,
        note: '校驗 copilot_validate、dry-run copilot_dry_run、失敗歸因 copilot_diagnose（皆 query；只讀不執行、不呼叫 MAA；演習/實際執行未做）',
    }));
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-copilot', tier: 'query' }, defineTool({
        name: 'copilot_validate',
        description: '校驗 MAA Copilot JSON 的結構與語意（stage_name、opers、actions、座標、direction 等），回 errors/warnings；不修改資料、不連網。',
        parameters: {
            copilot: { type: 'string', description: '貼上的 Copilot JSON 字串' },
            copilot_path: { type: 'string', description: '本機 Copilot JSON 檔案絕對路徑（與 copilot 二選一）' },
        },
        output: { schema: validateOutput, render: jsonRender },
        async execute(args) {
            const read = readJsonArg(args.copilot, args.copilot_path);
            if (read.missing)
                return reply({ ok: false, todo: false, reason: '請給 copilot（貼上）或 copilot_path（本機檔案）', how_to_provide: HOW_TO_PROVIDE });
            if (read.error)
                return reply({ ok: false, todo: false, reason: read.error, errors: [read.error], warnings: [], source: read.source });
            const result = validateCopilot(read.parsed);
            const doc = read.parsed;
            return reply({
                ok: result.ok,
                todo: false,
                reason: result.ok ? null : '作業 JSON 有錯誤，請先修正（本工具不會幫你改資料）',
                source: read.source,
                stage_name: typeof doc.stage_name === 'string' ? doc.stage_name : null,
                action_types: Array.isArray(doc.actions)
                    ? [...new Set(doc.actions.map(a => String(a?.type ?? '')).filter(Boolean))]
                    : [],
                errors: result.errors,
                warnings: result.warnings,
            });
        },
    })));
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-copilot', tier: 'query' }, defineTool({
        name: 'copilot_dry_run',
        description: '把 Copilot 作業攤平成計畫摘要（動作列表、需要幹員、宣告的部署費用、衝突警告、與 box 的缺人/練度比對）。只計算與比對，不呼叫 MAA、不執行、不送輸入。',
        parameters: {
            copilot: { type: 'string', description: '貼上的 Copilot JSON 字串' },
            copilot_path: { type: 'string', description: '本機 Copilot JSON 檔案絕對路徑（與 copilot 二選一）' },
        },
        output: { schema: dryRunOutput, render: jsonRender },
        async execute(args) {
            const read = readJsonArg(args.copilot, args.copilot_path);
            if (read.missing)
                return reply({ ok: false, todo: false, reason: '請給 copilot（貼上）或 copilot_path（本機檔案）', how_to_provide: HOW_TO_PROVIDE });
            if (read.error)
                return reply({ ok: false, todo: false, reason: read.error, errors: [read.error], warnings: [], plan: null, conflicts: [], box: { checked: false, note: '未比對', missing: [], underleveled: [] }, notes: [] });
            const roster = ctx.ark.store.getKv('ark.box.roster') ?? null;
            const result = dryRunCopilot(read.parsed, roster);
            return reply({ ...result, source: read.source });
        },
    })));
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-copilot', tier: 'query' }, defineTool({
        name: 'copilot_diagnose',
        description: '對一份失敗紀錄（貼上 log 或本機 log 檔；沒給就讀 <dataDir>/logs 最新 *.jsonl）搭配作業做失敗歸因，回可能性排序與依據。只讀既有資料，不重跑、不呼叫 MAA。',
        parameters: {
            log: { type: 'string', description: '貼上的失敗 log 文字（與 log_path 二選一）' },
            log_path: { type: 'string', description: '本機 log 檔案絕對路徑（與 log 二選一）' },
            copilot: { type: 'string', description: '選填：貼上的 Copilot JSON（用來比對缺幹員/練度）' },
            copilot_path: { type: 'string', description: '選填：本機 Copilot JSON 路徑' },
        },
        output: { schema: diagnoseOutput, render: jsonRender },
        async execute(args) {
            let logText = null;
            let logSource = null;
            if (args.log && args.log_path)
                return reply({ ok: false, todo: false, reason: 'log 與 log_path 只能給一個', how_to_provide: HOW_TO_PROVIDE });
            if (args.log !== undefined) {
                logText = args.log;
                logSource = 'pasted';
            }
            else if (args.log_path) {
                try {
                    logText = readFileSync(args.log_path, 'utf8');
                    logSource = args.log_path;
                }
                catch (e) {
                    return reply({ ok: false, todo: false, reason: `讀取 log 失敗：${e.message}`, how_to_provide: HOW_TO_PROVIDE });
                }
            }
            else {
                const latest = latestLogFile(join(ctx.ark.config.dataDir, 'logs'));
                if (latest) {
                    try {
                        logText = readFileSync(latest, 'utf8');
                        logSource = latest;
                    }
                    catch { /* 讀不到就當沒有 */ }
                }
                if (!logText) {
                    return reply({ ok: false, todo: true, reason: '沒有可用的失敗紀錄（logs/ 內沒有 *.jsonl，也沒有貼上 log）', how_to_provide: HOW_TO_PROVIDE });
                }
            }
            let copilot = null;
            if (args.copilot !== undefined || args.copilot_path !== undefined) {
                const read = readJsonArg(args.copilot, args.copilot_path);
                if (read.error)
                    return reply({ ok: false, todo: false, reason: `作業 JSON 讀取失敗：${read.error}`, how_to_provide: HOW_TO_PROVIDE });
                copilot = read.parsed;
            }
            const roster = ctx.ark.store.getKv('ark.box.roster') ?? null;
            const result = diagnoseCopilotFailure({ logText: logText, logSource: logSource, copilot, roster });
            return reply({ ok: true, todo: false, reason: null, log_source: logSource, hypotheses: result.hypotheses, notes: result.notes });
        },
    })));
}
