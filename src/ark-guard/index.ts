/**
 * ark-guard：安全紅線的唯一執行點。
 *
 * - 紅線 1：approval 層工具由 tools/pre-execute 回 ask；絕對禁止的用 ctx.tools.guard()（單調否決，後續監聽器無法放行）。
 * - 紅線 2：ark-guard 未載入時，執行類插件（ark-auto）因 inject 不到 arkGuard 而不會載入，只剩查詢工具。
 * - 紅線 3：碎石永遠 0；不提供任何碎石批准管道（包括遠端）。
 * - 紅線 4：理智藥受「單次任務上限」與「每日上限」雙重限制，帳本寫在 SQLite；信用商店購買、公招加急預設禁止，只能由人在 cordis.yml 開啟。
 * - 紅線 7：ark_/maa_/device_ 前綴但未在宣告表登記的工具一律拒絕；device_tap / device_swipe 本版不開放。
 * - 紅線 10：熔斷狀態持久化；熔斷後所有 action 工具被拒，只有經人工批准（ask）的 ark_guard_reset 能解除，不會自行恢復。
 *
 * 「武裝」（armed）只能由人在 cordis.yml 設定，沒有任何工具可以改變它。
 */
import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool, type PreToolDecision } from '@deepseek-ai/dsh-tools'
import type {} from '../ark-core/index.ts'
import { jsonRender, openObject, asJson, registerArkTool, getArkToolDeclaration } from '../shared/tool-helpers.ts'

export interface ArkGuardConfig {
  armed: boolean
  medicinePerTaskLimit: number
  medicineDailyLimit: number
  allowCreditPurchase: boolean
  allowRecruitExpedite: boolean
  dayResetHour: number
}

export interface BreakerState {
  tripped: boolean
  reason: string | null
  at: string | null
  run_id: string | null
  evidence: Record<string, unknown> | null
}

export interface MedicineLedger {
  day: string
  used: number
  entries: { run_id: string; amount: number; at: string; tool: string }[]
}

export interface AuthorizeRequest {
  run_id: string
  tool: string
  module: string
  dry_run: boolean
  medicine: number
  stone?: unknown
}

export class GuardDenied extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'GuardDenied'
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context { arkGuard: ArkGuard }
}

const BREAKER_KEY = 'guard.breaker'
const LEDGER_PREFIX = 'guard.medicine.'
/** device_tap / device_swipe：紅線 9 只處理突發彈窗；v1.1 一律不開放。 */
export const BLOCKED_TOOLS = new Set(['device_tap', 'device_swipe'])

/** 以遊戲換日時間（預設 04:00）計算帳本日期。時區無效時拋錯（呼叫端 fail-closed）。 */
export function ledgerDay(now: Date, timeZone: string, resetHour: number): string {
  const shifted = new Date(now.getTime() - resetHour * 3_600_000)
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(shifted)
}

export class ArkGuard extends Service {
  static inject = ['ark']
  static Config: z<ArkGuardConfig> = z.object({
    armed: z.boolean().default(false).description('是否允許執行類工具（action）。只能由人在設定檔開啟；沒有工具可以改變它'),
    medicinePerTaskLimit: z.natural().default(0).description('單次任務最多可用的理智藥'),
    medicineDailyLimit: z.natural().default(0).description('每日（遊戲換日）最多可用的理智藥'),
    allowCreditPurchase: z.boolean().default(false).description('信用商店「購買」需授權；預設只領取信用'),
    allowRecruitExpedite: z.boolean().default(false).description('公招加急預設禁止'),
    dayResetHour: z.natural().max(23).default(4).description('帳本換日時刻（依 ark-core.timezone）'),
  }) as unknown as z<ArkGuardConfig>

  readonly config: ArkGuardConfig
  private readonly dryRunModules = new Map<string, number>()

  constructor(ctx: Context, config: ArkGuardConfig) {
    super(ctx, 'arkGuard')
    this.config = config
  }

  get ledgerWritable(): boolean { return this.ctx.ark.store.sqliteOk }

  breaker(): BreakerState {
    return this.ctx.ark.store.getKv<BreakerState>(BREAKER_KEY) ?? { tripped: false, reason: null, at: null, run_id: null, evidence: null }
  }

  /** 讓某模組在 dryRun 時不需武裝也能產生計畫（不 spawn、不碰遊戲）。回傳撤銷函式。 */
  allowUnarmedDryRun(module: string): () => void {
    this.dryRunModules.set(module, (this.dryRunModules.get(module) ?? 0) + 1)
    return () => {
      const n = (this.dryRunModules.get(module) ?? 1) - 1
      if (n <= 0) this.dryRunModules.delete(module)
      else this.dryRunModules.set(module, n)
    }
  }

  /** action 層工具的門禁原因；undefined 表示放行。供 ctx.tools.guard() 與執行前複查共用。 */
  actionDenial(module: string): string | undefined {
    if (!this.ledgerWritable) return 'ark-guard：SQLite 帳本不可寫，拒絕所有執行類工具'
    const b = this.breaker()
    if (b.tripped) return `ark-guard：已熔斷（${b.reason}），需人工檢查後以 ark_guard_reset 解除`
    if (!this.config.armed && !this.dryRunModules.has(module)) return 'ark-guard：未武裝（ark-guard.armed=false），執行類工具一律拒絕；請由人在設定檔開啟'
    return undefined
  }

  private day(): string {
    return ledgerDay(new Date(), this.ctx.ark.effectiveSettings().timezone, this.config.dayResetHour)
  }

  ledger(): MedicineLedger {
    const day = this.day()
    return this.ctx.ark.store.getKv<MedicineLedger>(LEDGER_PREFIX + day) ?? { day, used: 0, entries: [] }
  }

  /** 執行前複查（纵深防禦）：碎石、理智藥上限、熔斷、武裝。違反時拋 GuardDenied。 */
  authorize(req: AuthorizeRequest): void {
    const deny = (code: string, msg: string): never => {
      this.audit(req.run_id, 'deny', { tool: req.tool, code, reason: msg })
      throw new GuardDenied(code, msg)
    }
    if (req.stone !== undefined && req.stone !== 0) deny('stone', '紅線 3：碎石固定為 0，任何其他值一律拒絕（不提供碎石批准）')
    const denial = this.actionDenial(req.module)
    if (denial) deny('gate', denial)
    if (!Number.isSafeInteger(req.medicine) || req.medicine < 0) deny('medicine', '理智藥數量無效')
    if (req.medicine > this.config.medicinePerTaskLimit) deny('medicine', `紅線 4：本次理智藥 ${req.medicine} 超過單次任務上限 ${this.config.medicinePerTaskLimit}`)
    let ledger: MedicineLedger
    try { ledger = this.ledger() } catch (e) { return deny('ledger', `無法計算帳本日期：${(e as Error).message}`) }
    if (ledger.used + req.medicine > this.config.medicineDailyLimit)
      deny('medicine', `紅線 4：今日已預留 ${ledger.used}，再加 ${req.medicine} 會超過每日上限 ${this.config.medicineDailyLimit}`)
  }

  /** 實際執行前預留理智藥（保守：預留即視為已用，無法驗證實際用量）。 */
  reserveMedicine(runId: string, tool: string, amount: number): MedicineLedger {
    const ledger = this.ledger()
    if (amount === 0) return ledger
    if (ledger.used + amount > this.config.medicineDailyLimit) throw new GuardDenied('medicine', '紅線 4：超過每日上限')
    const next: MedicineLedger = { day: ledger.day, used: ledger.used + amount, entries: [...ledger.entries, { run_id: runId, amount, at: new Date().toISOString(), tool }] }
    this.ctx.ark.store.setKv(LEDGER_PREFIX + ledger.day, next)
    this.audit(runId, 'medicine_reserved', { tool, amount, day: ledger.day, used: next.used, limit: this.config.medicineDailyLimit })
    return next
  }

  /** 熔斷：持久化並稽核。不會自行恢復。 */
  trip(runId: string, reason: string, evidence: Record<string, unknown>): BreakerState {
    const state: BreakerState = { tripped: true, reason, at: new Date().toISOString(), run_id: runId, evidence }
    this.ctx.ark.store.setKv(BREAKER_KEY, state)
    this.audit(runId, 'breaker_tripped', { reason, evidence })
    return state
  }

  resetBreaker(runId: string, note: string): BreakerState {
    const before = this.breaker()
    const state: BreakerState = { tripped: false, reason: null, at: new Date().toISOString(), run_id: runId, evidence: null }
    this.ctx.ark.store.setKv(BREAKER_KEY, state)
    this.audit(runId, 'breaker_reset', { note, previous: before })
    return state
  }

  audit(runId: string, kind: string, data: Record<string, unknown>): void {
    this.ctx.ark.store.log(runId, 'ark-guard', kind, data)
  }

  status(): Record<string, unknown> {
    let ledger: MedicineLedger | null = null
    let ledgerError: string | null = null
    try { ledger = this.ledger() } catch (e) { ledgerError = (e as Error).message }
    return {
      loaded: true,
      armed: this.config.armed,
      ledger_writable: this.ledgerWritable,
      breaker: this.breaker(),
      medicine: ledger
        ? { day: ledger.day, used: ledger.used, per_task_limit: this.config.medicinePerTaskLimit, daily_limit: this.config.medicineDailyLimit, remaining: Math.max(0, this.config.medicineDailyLimit - ledger.used) }
        : { error: ledgerError },
      policy: {
        stone: 0,
        credit_purchase: this.config.allowCreditPurchase,
        recruit_expedite: this.config.allowRecruitExpedite,
        gacha: false,
        blocked_tools: [...BLOCKED_TOOLS],
      },
      dry_run_modules: [...this.dryRunModules.keys()],
    }
  }
}

/** pre-execute：approval 層工具改為 ask；其他層不改變決策。 */
export async function approvalGate(name: string, next: () => Promise<PreToolDecision>): Promise<PreToolDecision> {
  const decision = await next()
  const meta = getArkToolDeclaration(name)
  if (meta?.tier === 'approval' && decision.kind === 'allow') {
    return { kind: 'ask', reason: `ark-guard：${name} 需要人工批准` }
  }
  return decision
}

export const hooksPlugin = {
  name: 'ark-guard-hooks',
  inject: ['tools', 'arkGuard'] as const,
  apply(ctx: Context) {
    ctx.on('tools/pre-execute', (exec, next) => approvalGate(exec.name, next))
    ctx.effect(() => ctx.tools.guard(exec => {
      if (BLOCKED_TOOLS.has(exec.name)) return `ark-guard：${exec.name} 本版不開放（紅線 9：只處理突發彈窗，不用於戰鬥或導航）`
      if (!/^(ark_|maa_|device_)/.test(exec.name)) return undefined
      const meta = getArkToolDeclaration(exec.name)
      if (!meta) {
        ctx.arkGuard.audit('guard', 'deny', { tool: exec.name, code: 'undeclared' })
        return `ark-guard：未在宣告表登記的工具 ${exec.name} 一律拒絕`
      }
      if (meta.tier !== 'action') return undefined
      const reason = ctx.arkGuard.actionDenial(meta.module)
      if (reason) ctx.arkGuard.audit('guard', 'deny', { tool: exec.name, code: 'gate', reason })
      return reason
    }))
  },
}

export const toolsPlugin = {
  name: 'ark-guard-tools',
  inject: ['tools', 'arkGuard', 'ark'] as const,
  apply(ctx: Context) {
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-guard', tier: 'query' }, defineTool({
      name: 'ark_guard_status',
      description: '查看 ark-guard 狀態：是否武裝、熔斷狀態與證據、今日理智藥帳本、信用購買與公招加急政策。唯讀。',
      parameters: {},
      output: { schema: openObject, render: jsonRender },
      isConcurrencySafe: () => true,
      async execute() { return asJson(ctx.arkGuard.status()) },
    })))

    ctx.effect(() => registerArkTool(ctx, { module: 'ark-guard', tier: 'approval' }, defineTool({
      name: 'ark_guard_reset',
      description: '解除熔斷。每次都需要人工批准；請先由人檢查熔斷原因與截圖。',
      parameters: {
        note: { type: 'string', description: '人工檢查結果備註（寫入稽核）' },
      },
      output: { schema: openObject, render: jsonRender },
      async execute(args) {
        const runId = ctx.ark.newRunId()
        const before = ctx.arkGuard.breaker()
        if (!before.tripped) return asJson({ ok: true, changed: false, breaker: before })
        const after = ctx.arkGuard.resetBreaker(runId, typeof args.note === 'string' ? args.note.slice(0, 500) : '')
        return asJson({ ok: true, changed: true, previous: before, breaker: after })
      },
    })))
  },
}

export const name = 'ark-guard'
export const inject = ['tools', 'ark']
export const Config = ArkGuard.Config

export function apply(ctx: Context, config: ArkGuardConfig) {
  ctx.plugin(ArkGuard, config)
  ctx.plugin(hooksPlugin)
  ctx.plugin(toolsPlugin)
  ctx.effect(() => ctx.ark.registerModule('ark-guard', { stage: 'P1', implemented: true, note: '武裝（人工設定）、碎石 0、理智藥單次/每日上限、信用購買與公招加急預設禁止、熔斷（人工批准才可解除）、未宣告工具拒絕' }))
}
