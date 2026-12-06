/**
 * ark-copilot-preflight：copilot 作業「可執行性」預檢（tier=query，只讀不算、不執行 MAA）。
 *
 * 把線下驗過的判定正式化：作業 JSON（prts://／純數字／JSON 字串／本機 .json）+ ArkStore 的 box，
 * 逐隻幹員回 verdict/rule，最後給 runnable。**不 spawn、不寫檔、不呼叫工具層**；
 * 作業抓取沿用 ark-maa 的 prts 路徑，box 讀 ArkStore 的 `ark.box.roster`。
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { asJson, jsonRender, registerArkTool } from '../shared/tool-helpers.ts'
import { loadCopilotDocument } from '../ark-maa/copilot.ts'
import type { BoxRoster } from '../ark-box/roster.ts'
import type {} from '../ark-core/index.ts'
import { DEFAULT_CAPS, LEGAL_ELITES, evaluateCopilotPreflight, type CapsOverride, type PreflightResult } from './rules.ts'

export interface PreflightConfig {
  /** 個別 rarity×elite 的等級上限覆寫（預設 caps 見 DEFAULT_CAPS）。 */
  caps: CapsOverride[]
}

const nullableString = { oneOf: [{ type: 'string' }, { type: 'null' }] } as const
const ruleEnum = ['MMECH', 'MMISS', 'MZERO', 'MDATA', 'R62', 'R52', 'R4A', 'R3A', 'SUBSTITUTE_EXISTS', 'UNKNOWN_CAP', 'MIN_ELITE_OVERRIDE'] as const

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
} as const

function reply(value: unknown): never { return asJson(value) as never }

export const name = 'ark-copilot-preflight'
export const inject = ['tools', 'ark']

export function apply(ctx: Context, config: PreflightConfig = { caps: [] }) {
  ctx.effect(() => ctx.ark.registerModule('ark-copilot-preflight', {
    stage: 'P2',
    implemented: true,
    note: 'copilot 作業可執行性預檢 copilot_preflight（tier=query；只讀 box/作業，不執行 MAA、不 spawn）',
  }))

  ctx.effect(() => registerArkTool(ctx, { module: 'ark-copilot-preflight', tier: 'query' }, defineTool({
    name: 'copilot_preflight',
    description: '預檢 copilot 作業在本帳號 box 上「可不可執行」：吃 prts://<id>／純數字／JSON 字串／本機 .json，逐隻回 verdict 與 rule id（MMECH/MMISS/MZERO/MDATA/R62/R52/R4A/R3A/UNKNOWN_CAP），最後給 runnable。只讀不算、不執行 MAA、不 spawn；box 需先用 box_import 匯入。核心作業＝opers ≤3（6★ 門檻加嚴到 Lv70）；opers ≥4 時只有 skill>0／skill_usage 的幹員算 key，其餘視為替補（只要求存在）。',
    parameters: {
      copilot: { type: 'string', required: true, description: 'prts://<id>、純數字 id、舊 maa://<id>、JSON 字串或本機 .json 絕對路徑' },
      minEliteOverrides: { type: 'json', description: '選填：對 key 幹員額外要求最低精英化，JSON 物件（key=幹員名或 rarity "6"，值 0~2）' },
    },
    output: { schema: outputSchema, render: jsonRender },
    async execute(args) {
      const input = String(args.copilot ?? '').trim()
      if (!input) return reply({ ok: false, todo: false, reason: '請給 copilot（prts://<id>、純數字、JSON 字串或本機 .json 路徑）', runnable: false })

      const loaded = await loadCopilotDocument(input)
      if (loaded.ok !== true) return reply({ ok: false, todo: false, reason: loaded.error, hint: loaded.hint, runnable: false })

      const roster = ctx.ark.store.getKv<BoxRoster>('ark.box.roster') ?? null
      const result: PreflightResult = evaluateCopilotPreflight({
        doc: loaded.doc,
        roster,
        caps: config?.caps ?? [],
        minEliteOverrides: args.minEliteOverrides as Record<string, number> | undefined,
      })
      return reply({
        ...result,
        source: loaded.source,
        stage_name: loaded.stage_name ?? result.stage_name,
        ...(loaded.deprecated_format ? { deprecated_format: true } : {}),
      })
    },
  })))
}

export const Config = z.object({
  caps: z.array(z.object({
    rarity: z.number().description('稀有度 1~6'),
    elite: z.number().description('精英化 0~2'),
    max_level: z.number().description('該组合的等級上限'),
  })).default([]).description('覆寫個別 rarity×elite 的等級上限（預設見 DEFAULT_CAPS）'),
}) as unknown as z<PreflightConfig>

export default { name, inject, apply, Config }
export { DEFAULT_CAPS, LEGAL_ELITES, evaluateCopilotPreflight } from './rules.ts'
export type { PreflightResult } from './rules.ts'
