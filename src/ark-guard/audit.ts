/**
 * 批准記錄（可回溯）：哪個動作、誰批准、什麼時間，落在 <dataDir>/guard/approvals-YYYY-MM-DD.jsonl。
 * 只記「guard 看到的」：requested（pre-execute 回 ask）、granted（dsh 批准後真的派發）、
 * denied（沒過批准、被 dsh 拒絕）。approval_source 明寫是走 dsh 的 approval 服務，
 * 不假裝有人工簽核系統。
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

export type ApprovalEvent = 'requested' | 'granted' | 'denied'

export interface ApprovalRecord {
  ts: string
  event: ApprovalEvent
  /** 動作（工具名，例如 maa_recruit_expedite）。 */
  action: string
  tool: string
  call_id: string
  /** 誰批准。未設定 approver 時記 'unset'，不編造人名。 */
  approved_by: string
  approval_source: string
  /** 參數摘要（sha256 前 16 碼），避免把完整參數寫進稽核檔。 */
  args_digest: string
  stage: string | null
  reason?: string | null
}

export class ApprovalAudit {
  readonly dir: string
  constructor(dir: string) { this.dir = dir }

  append(record: ApprovalRecord): void {
    mkdirSync(this.dir, { recursive: true })
    const file = join(this.dir, `approvals-${record.ts.slice(0, 10)}.jsonl`)
    appendFileSync(file, JSON.stringify(record) + '\n')
  }
}

/** 啟動留痕：每次 boot 寫一行（armed 被偷開時可從這裡比對設定指紋）。 */
export interface StartupRecord {
  ts: string
  event: 'guard_startup'
  boot_id: string
  armed_requested: boolean
  armed_effective: boolean
  approver: string | null
  approver_authorized: boolean
  approver_whitelist: string[]
  config_fingerprint: string
  config: Record<string, unknown>
}

export class StartupTrace {
  readonly dir: string
  constructor(dir: string) { this.dir = dir }

  append(record: StartupRecord): void {
    mkdirSync(this.dir, { recursive: true })
    appendFileSync(join(this.dir, 'startup.jsonl'), JSON.stringify(record) + '\n')
  }
}

/** guard 設定（穩定序列化）的 sha256 指紋。 */
export function configFingerprint(config: unknown): string {
  return createHash('sha256').update(stableJson(config)).digest('hex')
}

/** 逃生門稽核：guard 被停用時，啟動一次並對每一次被處理的呼叫留紀錄（誰、何時、為什麼）。 */
export interface BypassTriggerRecord {
  ts: string
  boot_id: string
  event: 'guard_bypass_triggered'
  actor: string
  mode: 'read_only'
  reason: string
}

export interface BypassCallRecord {
  ts: string
  boot_id: string
  event: 'guard_bypassed'
  actor: string
  tool: string
  call_id: string | null
  args_digest: string
  decision: 'allow' | 'deny'
  reason: string
}

export class BypassTrace {
  readonly dir: string
  constructor(dir: string) { this.dir = dir }

  append(record: BypassTriggerRecord | BypassCallRecord): void {
    mkdirSync(this.dir, { recursive: true })
    const file = join(this.dir, `bypass-${record.ts.slice(0, 10)}.jsonl`)
    appendFileSync(file, JSON.stringify(record) + '\n')
  }
}

/** 參數摘要：鍵排序後的正規化 JSON 再取 sha256 前 16 碼。 */
export function argsDigest(args: unknown): string {
  const text = stableJson(args)
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

export function stableJson(value: unknown): string {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {}
      for (const k of Object.keys(v as Record<string, unknown>).sort()) out[k] = walk((v as Record<string, unknown>)[k])
      return out
    }
    if (typeof v === 'bigint') return v.toString()
    if (typeof v === 'function' || typeof v === 'symbol') return null
    return v
  }
  try { return JSON.stringify(walk(value)) } catch { return '"[unserializable]"' }
}
