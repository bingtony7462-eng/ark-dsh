/**
 * copilot 失敗歸因：只讀既有資料（使用者貼上的 log／本機 log 檔／ArkStore box），
 * 做「可能性排序 + 依據」，**不重跑、不呼叫 MAA、不送輸入**。
 *
 * 兩種 log 來源：
 * 1. ark-dsh 自己的 JSONL（`<dataDir>/logs/*.jsonl` 或 guard 的 events）——這是本專案實際產生、格式已知的，
 *    以結構化事件（kind / data.code）判斷，可信度較高。
 * 2. MAA 原始 log 文字——本專案沒有實機 MAA log 實據，文字規則屬 best-effort，
 *    會在 notes 明說「文字規則未經真實 MAA log 驗證」。
 */
import type { BoxRoster } from '../ark-box/roster.ts'
import { validateCopilot } from './schema.ts'

export interface Hypothesis {
  cause: string
  label: string
  score: number
  confidence: 'high' | 'medium' | 'low'
  evidence: string[]
}

export interface DiagnoseInput {
  logText: string
  logSource: string
  /** 作業 JSON（已解析）；null 代表沒提供。 */
  copilot: unknown | null
  roster: BoxRoster | null
}

export interface DiagnoseResult {
  hypotheses: Hypothesis[]
  notes: string[]
}

interface Bucket { cause: string; label: string; score: number; evidence: string[] }

const LABELS: Record<string, string> = {
  missing_operator: '缺幹員（作業需要的幹員不在 box／日誌提到找不到）',
  insufficient_cost: '費用不足（部署費用不夠）',
  underleveled: '練度不足（精英化／等級／潛能低於作業需求）',
  skill_level: '技能等級不符',
  timeout: '階段超時／卡住（含熔斷的 stall）',
  abnormal_screen: '畫面異常（連續異常截圖）',
  stage_failure: '同一關連續失敗（熔斷的 stage_failure／retry_limit）',
  guard_blocked: '主動被 guard 擋下（未武裝或規則拒絕）',
  approval_denied: '批准被拒（敏感操作沒過 approval）',
  medicine_limit: '理智藥超過每日上限',
  stone_blocked: '碎石被硬擋',
  connection: '連線／進程異常（斷線、閃退）',
  unknown: '未辨識',
}

const TEXT_RULES: { cause: string; re: RegExp; score: number }[] = [
  { cause: 'missing_operator', re: /找不到幹員|未持有|未拥有|缺少幹員|缺少干员|not\s*owned|operator\s*not\s*found/i, score: 2 },
  { cause: 'insufficient_cost', re: /費用不足|费用不足|部署失敗|部署失败|not\s*enough\s*(dp|cost)|cost\s*(不足|not\s*enough)/i, score: 2 },
  { cause: 'skill_level', re: /技能(等級|等级)(不足|不符)|專精(不足|等級)|专精(不足|等级)|skill\s*level/i, score: 2 },
  { cause: 'timeout', re: /逾時|超时|timeout|卡住|停滯|停滞|stall/i, score: 2 },
  { cause: 'connection', re: /斷線|断线|連接失敗|连接失败|crash|閃退|闪退|disconnect/i, score: 1 },
]

export function diagnoseCopilotFailure(input: DiagnoseInput): DiagnoseResult {
  const buckets = new Map<string, Bucket>()
  const notes: string[] = []
  const add = (cause: string, score: number, evidence: string) => {
    const bucket = buckets.get(cause) ?? { cause, label: LABELS[cause] ?? cause, score: 0, evidence: [] }
    bucket.score += score
    if (!bucket.evidence.includes(evidence)) bucket.evidence.push(evidence)
    buckets.set(cause, bucket)
  }

  const rawLines = input.logText.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const textEvidence: Record<string, string[]> = {}

  // 1) 結構化 JSONL：ark-dsh 自己的日誌（單位：每筆事件 +4）
  for (const line of rawLines) {
    if (!line.startsWith('{')) continue
    let obj: unknown
    try { obj = JSON.parse(line) } catch { continue }
    if (!obj || typeof obj !== 'object') continue
    const event = obj as Record<string, unknown>
    const kind = typeof event.kind === 'string' ? event.kind : null
    if (!kind) continue
    const data = (event.data && typeof event.data === 'object' ? event.data : {}) as Record<string, unknown>
    const code = typeof data.code === 'string' ? data.code : null
    const short = line.length > 160 ? `${line.slice(0, 157)}...` : line
    switch (kind) {
      case 'breaker_tripped': {
        const cause = code === 'circuit_open:stall' || data.code === 'stall' ? 'timeout'
          : code === 'circuit_open:abnormal_screen' ? 'abnormal_screen' : 'stage_failure'
        add(cause, 4, `日誌事件 ${kind}${code ? `（${code}）` : ''}：${short}`)
        break
      }
      case 'not_armed': add('guard_blocked', 4, `日誌事件 ${kind}：${short}`); break
      case 'approval_denied': add('approval_denied', 4, `日誌事件 ${kind}：${short}`); break
      case 'medicine_limit': add('medicine_limit', 4, `日誌事件 ${kind}：${short}`); break
      case 'stone_forbidden': add('stone_blocked', 4, `日誌事件 ${kind}：${short}`); break
      default: break
    }
  }

  // 2) 文字規則（best-effort；每匹配一行 +分，最多保留 5 行證據）
  for (const line of rawLines) {
    if (line.startsWith('{')) continue
    for (const rule of TEXT_RULES) {
      if (!rule.re.test(line)) continue
      const list = textEvidence[rule.cause] ?? (textEvidence[rule.cause] = [])
      if (list.length >= 5) continue
      list.push(line.length > 160 ? `${line.slice(0, 157)}...` : line)
      add(rule.cause, rule.score, `log 文字：${line.length > 120 ? `${line.slice(0, 117)}...` : line}`)
    }
  }

  // 3) 作業 vs box：缺幹員 / 練度不足（只在作業有效且 box 有資料時比對）
  if (input.copilot) {
    const validation = validateCopilot(input.copilot)
    if (!validation.ok) {
      notes.push('提供的作業 JSON 沒通過校驗，跳過「作業 vs box」比對（先用 copilot_validate 修好）')
    } else if (!input.roster || !Array.isArray(input.roster.operators) || input.roster.operators.length === 0) {
      notes.push('ArkStore 內沒有 box 資料，無法比對缺幹員／練度（可用 box_import 匯入）')
    } else {
      const doc = input.copilot as Record<string, unknown>
      const opers = (Array.isArray(doc.opers) ? doc.opers : []) as Record<string, unknown>[]
      const actions = (Array.isArray(doc.actions) ? doc.actions : []) as Record<string, unknown>[]
      const required = new Map<string, Record<string, number>>()
      for (const o of opers) {
        if (typeof o.name !== 'string') continue
        const req = (o.requirements && typeof o.requirements === 'object' && !Array.isArray(o.requirements))
          ? o.requirements as Record<string, unknown> : {}
        const nums: Record<string, number> = {}
        for (const key of ['elite', 'level', 'potential']) if (Number.isFinite(Number(req[key]))) nums[key] = Number(req[key])
        required.set(o.name, nums)
      }
      for (const a of actions) if (typeof a.name === 'string' && !required.has(a.name)) required.set(a.name, {})
      const byName = new Map(input.roster.operators.map(op => [op.name, op]))
      const logMentions = (name: string) => rawLines.some(l => l.includes(name))
      for (const [name, req] of required) {
        const have = byName.get(name)
        if (!have) {
          add('missing_operator', logMentions(name) ? 3 : 2, `作業需要「${name}」，但 box 沒有${logMentions(name) ? '（且 log 提到這個名字）' : ''}`)
          continue
        }
        const reasons: string[] = []
        if (req.elite !== undefined && have.elite !== null && have.elite < req.elite) reasons.push(`elite ${have.elite} < 需求 ${req.elite}`)
        if (req.level !== undefined && have.level !== null && have.level < req.level) reasons.push(`level ${have.level} < 需求 ${req.level}`)
        if (req.potential !== undefined && have.potential !== null && have.potential < req.potential) reasons.push(`potential ${have.potential} < 需求 ${req.potential}`)
        if (reasons.length) add('underleveled', 2, `「${name}」練度不足：${reasons.join('、')}`)
      }
    }
  }

  const hypotheses = [...buckets.values()]
    .map(b => ({
      cause: b.cause,
      label: b.label,
      score: b.score,
      confidence: (b.score >= 4 ? 'high' : b.score >= 2 ? 'medium' : 'low') as Hypothesis['confidence'],
      evidence: b.evidence.slice(0, 5),
    }))
    .sort((a, b) => b.score - a.score || b.evidence.length - a.evidence.length || a.cause.localeCompare(b.cause))

  if (!hypotheses.length) notes.push('沒有辨識到已知失敗訊號；請附上更多 log（ark-dsh 的 JSONL 最準，MAA 原始 log 也可以）')
  notes.push(`log 來源：${input.logSource}`)
  notes.push('本工具只讀既有資料做歸因，不會重跑、不會呼叫 MAA；MAA 原始 log 的文字規則未經實機驗證（結構化 JSONL 事件才是本專案實際產生／驗證過的）')
  return { hypotheses, notes }
}
