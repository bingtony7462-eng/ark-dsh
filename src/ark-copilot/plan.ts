/**
 * copilot dry-run：把一份作業攤平成「會做哪些動作、需要哪些幹員、預估費用」。
 * 只做計算與比對，**不呼叫 MAA、不送輸入、不開遊戲**。
 *
 * 幹員比對用 ArkStore 裡的 box 資料（box_import 匯入）；沒有 box 就明說跳過比對，
 * 不做「應該可以吧」的猜測。
 */
import type { BoxOperator, BoxRoster } from '../ark-box/roster.ts'
import { validateCopilot } from './schema.ts'

export interface PlanAction {
  index: number
  type: string
  name: string | null
  location: [number, number] | null
  direction: string | null
  cost: number | null
  note: string | null
}

export interface PlanOperator {
  name: string
  skill: number | null
  skill_usage: number | null
  requirements: Record<string, number> | null
  listed_in_opers: boolean
}

export interface DryRunConflict { at: number | null; message: string }

export interface BoxComparison {
  checked: boolean
  note: string
  missing: string[]
  underleveled: { name: string; reasons: string[]; have: Record<string, number | null> }[]
}

export interface DryRunResult {
  ok: boolean
  todo: boolean
  stage: string | null
  title: string | null
  errors: string[]
  warnings: string[]
  plan: {
    actions_total: number
    by_type: Record<string, number>
    timeline: PlanAction[]
    operators: PlanOperator[]
    cost: { total: number; declared_deploys: number; unknown_deploys: number; note: string }
  } | null
  conflicts: DryRunConflict[]
  box: BoxComparison
  notes: string[]
}

function reqNumbers(raw: unknown): Record<string, number> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Record<string, number> = {}
  for (const key of ['elite', 'level', 'potential', 'module']) {
    const v = (raw as Record<string, unknown>)[key]
    if (v !== undefined && Number.isFinite(Number(v))) out[key] = Number(v)
  }
  return Object.keys(out).length ? out : null
}

function compareBox(required: PlanOperator[], roster: BoxRoster | null): BoxComparison {
  if (!roster || !Array.isArray(roster.operators) || roster.operators.length === 0) {
    return { checked: false, note: 'ArkStore 內沒有 box 資料（可用 box_import 匯入），跳過「缺幹員／練度」比對', missing: [], underleveled: [] }
  }
  const byName = new Map<string, BoxOperator>()
  for (const op of roster.operators) byName.set(op.name, op)
  const missing: string[] = []
  const underleveled: BoxComparison['underleveled'] = []
  for (const need of required) {
    const have = byName.get(need.name)
    if (!have) { missing.push(need.name); continue }
    if (!need.requirements) continue
    const reasons: string[] = []
    for (const [key, want] of Object.entries(need.requirements)) {
      const val = key === 'elite' ? have.elite : key === 'level' ? have.level : key === 'potential' ? have.potential : null
      if (val === null) continue
      if (val < want) reasons.push(`${key} 需求 ${want}，目前 ${val}`)
    }
    if (reasons.length) {
      underleveled.push({ name: need.name, reasons, have: { elite: have.elite, level: have.level, potential: have.potential } })
    }
  }
  return { checked: true, note: '已用 ArkStore 的 box 比對（技能/模組等級 box 沒有就無法比對）', missing, underleveled }
}

/** 攤平 + 衝突檢查；回傳值只包含計算結果，不代表已執行。 */
export function dryRunCopilot(input: unknown, roster: BoxRoster | null): DryRunResult {
  const validation = validateCopilot(input)
  const base: DryRunResult = {
    ok: false,
    todo: false,
    stage: null,
    title: null,
    errors: validation.errors,
    warnings: validation.warnings,
    plan: null,
    conflicts: [],
    box: { checked: false, note: '尚未比對', missing: [], underleveled: [] },
    notes: [],
  }
  if (!validation.ok) return base

  const doc = input as Record<string, unknown>
  const actions = doc.actions as Record<string, unknown>[]
  const opers = (Array.isArray(doc.opers) ? doc.opers : []) as Record<string, unknown>[]

  const timeline: PlanAction[] = actions.map((a, index) => ({
    index,
    type: String(a.type),
    name: typeof a.name === 'string' ? a.name : null,
    location: Array.isArray(a.location) && a.location.length === 2 ? [Number(a.location[0]), Number(a.location[1])] : null,
    direction: typeof a.direction === 'string' ? a.direction : null,
    cost: a.cost !== undefined ? Number(a.cost) : null,
    note: null,
  }))

  const byType: Record<string, number> = {}
  for (const a of timeline) byType[a.type] = (byType[a.type] ?? 0) + 1

  const operators: PlanOperator[] = []
  const seen = new Set<string>()
  for (const o of opers) {
    const name = typeof o.name === 'string' ? o.name : ''
    if (!name) continue
    seen.add(name)
    operators.push({
      name,
      skill: o.skill !== undefined ? Number(o.skill) : null,
      skill_usage: o.skill_usage !== undefined ? Number(o.skill_usage) : null,
      requirements: reqNumbers(o.requirements),
      listed_in_opers: true,
    })
  }
  for (const a of timeline) {
    if (!a.name || seen.has(a.name)) continue
    seen.add(a.name)
    operators.push({ name: a.name, skill: null, skill_usage: null, requirements: null, listed_in_opers: false })
    base.warnings.push(`幹員「${a.name}」只出現在 actions，不在 opers（MAA 可能視為未登記）`)
  }

  const deploys = timeline.filter(a => a.type === 'Deploy')
  const declared = deploys.filter(a => a.cost !== null)
  const costTotal = declared.reduce((sum, a) => sum + (a.cost ?? 0), 0)
  const cost = {
    total: costTotal,
    declared_deploys: declared.length,
    unknown_deploys: deploys.length - declared.length,
    note: deploys.length === declared.length
      ? '全部 Deploy 都有宣告 cost，總和為作業宣稱的部署費用'
      : '部分 Deploy 沒有 cost；總和只算有宣告的那幾次，實際費用可能更高',
  }

  // 衝突：同一幹員重複部署未撤退、技能/撤退先於部署、同一格重複部署。
  const deployed = new Map<string, number>()
  const tiles = new Map<string, string>()
  const conflicts: DryRunConflict[] = []
  for (const a of timeline) {
    const label = `${a.type}${a.name ? `(${a.name})` : ''}`
    if (a.type === 'Deploy' && a.name) {
      if (deployed.has(a.name)) conflicts.push({ at: a.index, message: `${a.name} 在未撤退的情況下重複部署（前次在 #${deployed.get(a.name)}）` })
      deployed.set(a.name, a.index)
      if (a.location) {
        const key = `${a.location[0]},${a.location[1]}`
        const prev = tiles.get(key)
        if (prev) conflicts.push({ at: a.index, message: `位置 ${key} 在 #${prev} 已經有人，Deploy ${a.name} 可能失敗` })
        tiles.set(key, String(a.index))
      }
    } else if (a.type === 'Retreat' && a.name) {
      if (!deployed.has(a.name)) conflicts.push({ at: a.index, message: `Retreat ${a.name} 但該幹員尚未部署` })
      deployed.delete(a.name)
    } else if (a.type === 'Skill' && a.name) {
      if (!deployed.has(a.name)) conflicts.push({ at: a.index, message: `Skill ${a.name} 但該幹員尚未部署（#${a.index} ${label}）` })
    }
  }

  return {
    ...base,
    ok: true,
    stage: typeof doc.stage_name === 'string' ? doc.stage_name : null,
    title: doc.doc && typeof (doc.doc as Record<string, unknown>).title === 'string' ? String((doc.doc as Record<string, unknown>).title) : null,
    plan: { actions_total: timeline.length, by_type: byType, timeline, operators, cost },
    conflicts,
    box: compareBox(operators, roster),
    notes: [
      '這是 dry-run：只做計算與比對，沒有呼叫 MAA、沒有開遊戲、沒有任何輸入。',
      '費用依據作業內宣告的 cost 加總；沒有宣告 cost 的 Deploy 無法估。',
    ],
  }
}
