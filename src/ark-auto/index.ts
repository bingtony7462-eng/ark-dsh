/**
 * ark-auto（v1.1）：MAA 日常一條龍。所有遊戲操作都交給 maa-cli 子程序，不使用 device_tap / device_swipe。
 *
 * - 執行類工具 tier=action：由 ark-guard 的 ctx.tools.guard() 門禁（武裝、熔斷、帳本），執行前再以 arkGuard.authorize() 複查碎石與理智藥。
 * - 同一時間只跑一個任務；逾時或中止時終止整棵程序樹；不靜默重試。
 * - dryRun：只產生 argv 與任務檔，不 spawn 任何程序（測試以注入的 CommandRunner 驗證）。
 * - 結果真實性：MAA 結束不等於通關；只把 maa-cli Summary 中看到的內容當證據，其餘一律「unknown」。
 *   結果不明、逾時、非零結束、任務錯誤、資源異常 → 熔斷（停止 → 截圖 → 回報 → 等人工）。
 */
import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import type {} from '../ark-core/index.ts'
import type {} from '../ark-device/index.ts'
import { MAA_CLIENT_TYPES, fightArgv, prepareCopilot, resolveClientType, verifyPinnedCopilot, type MaaClientType } from '../ark-maa/index.ts'
import { GuardDenied, type ArkGuard } from '../ark-guard/index.ts'
import { defaultRunner, killTreeNow, type CommandRunner, type RunOutcome } from '../shared/runner.ts'
import { asJobRegistry, type JobOutcomeLike } from '../shared/jobs.ts'
import { jsonRender, openObject, asJson, registerArkTool } from '../shared/tool-helpers.ts'
import {
  DAILY_TASK_TYPES, buildDailyTaskFile, fileMedicine, parseSummary, validateCustomTaskFile,
  type FightSpec, type Summary, type TaskFile,
} from './tasks.ts'

export interface ArkAutoConfig {
  enabled: boolean
  binary: string
  profile: string
  clientType: '' | MaaClientType
  maxRuntimeMs: number
  dryRun: boolean
  dailyTasks: string[]
  background: boolean
}

export type RunKind = 'daily' | 'fight' | 'copilot' | 'startup' | 'task'

declare module '@deepseek-ai/cordis' {
  interface Context { arkAuto: ArkAuto }
}

interface Target { binary: string; address: string; profile: string; dry: boolean }

interface Plan {
  argv: string[]
  medicine: number
  stone?: number
  task_file: string | null
  task: TaskFile | null
  fight: FightSpec | null
  battle: boolean
  extra?: Record<string, unknown>
  /** 實際 spawn 前最後一次核對（例如作業雜湊）。 */
  verify?: () => void
  /** 通過 ark-guard 授權後才寫出任務檔（被拒絕時不留檔案）。 */
  write?: () => void
}

/** 背景執行時呼叫端的身分，用來把工作登記到 DSH ctx.jobs。 */
export interface CallerInfo { owner?: string; callId?: string; rootCallId?: string }

interface Inflight {
  run_id: string
  kind: RunKind
  tool: string
  pid: number | null
  started_at: string
  controller: AbortController
  done: Promise<Record<string, unknown>> | null
  job_id?: string
}

const TAIL_CHARS = 4_000

/** 給背景工作完成通知用的精簡結果（完整結果仍在 ark_auto_status 的 last_result）。 */
function jobSummary(r: Record<string, unknown>): Record<string, unknown> {
  return {
    ok: r.ok, run_id: r.run_id, run_kind: r.run_kind, stop_reason: r.stop_reason, reasons: r.reasons,
    battle_result: r.battle_result, stars: r.stars, goal_met: r.goal_met, tasks: r.tasks, fight: r.fight,
    breaker: r.breaker ? { tripped: true } : null, notify: r.notify ?? null,
    note: r.note,
  }
}

function tail(s: string, n: number): string { return s.length > n ? s.slice(s.length - n) : s }

function writeAtomic(path: string, data: string) {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, data)
  renameSync(tmp, path)
}

function stamp(d = new Date()): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
}

export class ArkAuto extends Service {
  static inject = ['ark', 'arkMaa', 'arkDevice', 'arkGuard']
  /** 測試用：注入 CommandRunner（dryRun 驗證不 spawn；紅線測試模擬 maa-cli）。 */
  static runnerOverride: CommandRunner | null = null

  static Config: z<ArkAutoConfig> = z.object({
    enabled: z.boolean().default(true).description('是否註冊 ark-auto 工具'),
    binary: z.string().default('').description('maa-cli 路徑；留空沿用 ark-maa 探測結果'),
    profile: z.string().default('').description('maa-cli profile 名稱；留空沿用 ark-maa.profile'),
    clientType: z.union(['', ...MAA_CLIENT_TYPES]).default('').description('留空由 ark-core.server 推導（台服 → Txwy）'),
    maxRuntimeMs: z.natural().min(100).default(30 * 60 * 1000).description('單次任務最長執行時間；逾時終止整棵程序樹並熔斷'),
    dryRun: z.boolean().default(false).description('只產生 argv 與任務檔，不啟動任何程序'),
    dailyTasks: z.array(z.union([...DAILY_TASK_TYPES])).default(['StartUp', 'Recruit', 'Infrast', 'Mall']).description('ark_auto_daily 預設任務'),
    background: z.boolean().default(true).description('工具未指定 background 時是否背景執行（DSH 有 ctx.jobs 時，完成會自動通知 agent）'),
  }) as unknown as z<ArkAutoConfig>

  readonly config: ArkAutoConfig
  private inflight: Inflight | null = null
  private last: Record<string, unknown> | null = null

  constructor(ctx: Context, config: ArkAutoConfig) {
    super(ctx, 'arkAuto')
    this.config = config
    // 插件卸載、熱重載或 dsh 正常結束時，必須停掉仍在跑的 maa-cli，避免孤兒程序繼續操作遊戲。
    ctx.effect(() => {
      const onExit = () => { this.killInflightNow('process-exit') }
      process.on('exit', onExit)
      return () => {
        process.off('exit', onExit)
        this.killInflightNow('plugin-dispose')
      }
    })
  }

  /**
   * 同步終止目前的 maa-cli 程序樹，並盡力熔斷（結果不明）。只在卸載 / 結束時呼叫：
   * 之後可能沒有事件迴圈，所以不等寬限期、不截圖。
   */
  private killInflightNow(cause: 'plugin-dispose' | 'process-exit'): void {
    const cur = this.inflight
    if (!cur) return
    cur.controller.abort()
    let killed = false
    if (cur.pid !== null) killed = killTreeNow(cur.pid)
    try {
      this.guard.trip(cur.run_id, 'host-shutdown', { cause, pid: cur.pid, killed_tree: killed, tool: cur.tool })
    } catch { /* guard 可能已先卸載；下次啟動時 last_result 仍為未完成 */ }
    try { this.ctx.ark.store.log(cur.run_id, 'ark-auto', 'shutdown-kill', { cause, pid: cur.pid, killed_tree: killed }) } catch { /* store 可能已關閉 */ }
  }

  private get guard(): ArkGuard { return this.ctx.arkGuard }

  clientType(): MaaClientType {
    return resolveClientType(this.ctx.ark.effectiveSettings().server, this.config.clientType || undefined)
  }

  private policy() {
    return { allowCreditPurchase: this.guard.config.allowCreditPurchase, allowRecruitExpedite: this.guard.config.allowRecruitExpedite }
  }

  private taskDir(): string {
    const dir = join(this.ctx.ark.config.dataDir, 'maa-tasks')
    if (!isAbsolute(dir)) throw new Error('資料目錄必須是絕對路徑')
    mkdirSync(dir, { recursive: true })
    return dir
  }

  /**
   * maa run 會替路徑補副檔名，所以檔名本身不可有點號；回傳不含副檔名的絕對路徑。
   * 只決定路徑，不寫檔；write() 要在 ark-guard 授權之後才呼叫。
   */
  private taskFilePath(prefix: string, file: TaskFile): { base: string; path: string; write: () => void } {
    const base = join(this.taskDir(), `${prefix}-${stamp()}-${randomBytes(3).toString('hex')}`)
    const path = `${base}.json`
    return { base, path, write: () => writeAtomic(path, JSON.stringify(file, null, 2)) }
  }

  private dryTarget(): Target {
    const prefs = this.ctx.ark.getPrefs()
    const serial = this.ctx.arkDevice.config.adb.serial || prefs.adbSerial || '<adb-serial>'
    return {
      binary: this.config.binary || this.ctx.arkMaa.config.binary,
      address: serial,
      profile: this.config.profile || this.ctx.arkMaa.config.profile,
      dry: true,
    }
  }

  private async realTarget(signal: AbortSignal, need: 'fight' | 'run' | 'startup'): Promise<Target> {
    const t = await this.ctx.arkMaa.executionTarget(signal, need, this.config.profile || undefined)
    return { binary: this.config.binary || t.binary, address: t.address, profile: t.profile, dry: false }
  }

  // ------------------------------------------------------------ 計畫建構（純參數，不啟動程序）

  planDaily(target: Target, args: { tasks?: unknown; fight?: unknown }): Plan {
    const types = args.tasks === undefined ? this.config.dailyTasks : args.tasks
    if (!Array.isArray(types) || !types.every(t => typeof t === 'string')) throw new Error('tasks 必須是字串陣列')
    const fight = args.fight === undefined ? undefined : this.fightSpec(args.fight)
    const file = buildDailyTaskFile(types as string[], this.clientType(), this.policy(), fight)
    const { base, path, write } = this.taskFilePath('daily', file)
    return {
      argv: ['run', base, '-a', target.address, '-p', target.profile],
      medicine: fileMedicine(file),
      stone: Number((args.fight as { stone?: unknown } | undefined)?.stone ?? 0),
      task_file: path, task: file, fight: fight ?? null,
      battle: file.tasks.some(t => t.type === 'Fight'),
      write,
    }
  }

  private fightSpec(raw: unknown): FightSpec {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('fight 必須是物件')
    const f = raw as Record<string, unknown>
    for (const k of Object.keys(f)) if (!['stage', 'times', 'medicine', 'series', 'drops', 'stone'].includes(k)) throw new Error(`fight 不允許參數：${k}`)
    return {
      stage: f.stage as string,
      times: f.times as number,
      medicine: (f.medicine ?? 0) as number,
      ...(f.series !== undefined ? { series: f.series as number } : {}),
      ...(f.drops !== undefined ? { drops: f.drops as Record<string, number> } : {}),
    }
  }

  planFight(target: Target, args: Record<string, unknown>): Plan {
    const spec = this.fightSpec(args)
    const argv = fightArgv({ ...spec, clientType: this.clientType() }, target.address, target.profile, this.clientType())
    return { argv, medicine: spec.medicine, stone: Number(args.stone ?? 0), task_file: null, task: null, fight: spec, battle: true }
  }

  planStartup(target: Target): Plan {
    return { argv: ['startup', this.clientType(), '-a', target.address, '-p', target.profile], medicine: 0, task_file: null, task: null, fight: null, battle: false }
  }

  planCopilot(target: Target, args: Record<string, unknown>): Plan {
    const req = {
      file: args.file as string,
      sha256: args.sha256 as string,
      ...(args.formation !== undefined ? { formation: args.formation as boolean } : {}),
      ...(args.loop_times !== undefined ? { loopTimes: args.loop_times as number } : {}),
    }
    const plan = prepareCopilot(this.ctx.ark.config.dataDir, req, this.clientType(), target.address, target.profile)
    return {
      argv: plan.argv, medicine: 0, task_file: plan.task_file, task: JSON.parse(readFileSync(plan.task_file, 'utf8')) as TaskFile,
      fight: null, battle: true,
      extra: { copilot: { sha256: plan.sha256, stage_name: plan.stage_name, pinned_path: plan.pinned_path } },
      verify: () => verifyPinnedCopilot(plan.pinned_path, plan.sha256),
    }
  }

  planCustom(target: Target, args: Record<string, unknown>): Plan {
    const name = args.file
    if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,64}(\.json)?$/.test(name)) throw new Error('file 必須是 maa-tasks 目錄中的檔名（英數、底線、連字號，可含 .json）')
    const src = join(this.taskDir(), name.endsWith('.json') ? name : `${name}.json`)
    const st = statSync(src)
    if (!st.isFile() || st.size > 256 * 1024) throw new Error('任務檔不存在或過大')
    const buf = readFileSync(src)
    let doc: unknown
    try { doc = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, '')) } catch { throw new Error('任務檔不是有效的 JSON（只接受 JSON；TOML / YAML 不開放）') }
    const file = validateCustomTaskFile(doc, this.clientType(), this.policy())
    const sha = createHash('sha256').update(buf).digest('hex')
    const { base, path, write } = this.taskFilePath(`custom-${sha.slice(0, 12)}`, file)
    return {
      argv: ['run', base, '-a', target.address, '-p', target.profile],
      medicine: fileMedicine(file), task_file: path, task: file, fight: null,
      battle: file.tasks.some(t => t.type === 'Fight'),
      extra: { source: { path: src, sha256: sha } },
      write,
    }
  }

  // ------------------------------------------------------------ 執行

  status(): Record<string, unknown> {
    let clientType: string | null = null
    let clientError: string | null = null
    try { clientType = this.clientType() } catch (e) { clientError = (e as Error).message }
    return {
      enabled: true,
      dry_run: this.config.dryRun,
      client_type: clientType,
      client_type_error: clientError,
      max_runtime_ms: this.config.maxRuntimeMs,
      daily_tasks: this.config.dailyTasks,
      running: this.inflight
        ? { run_id: this.inflight.run_id, run_kind: this.inflight.kind, tool: this.inflight.tool, pid: this.inflight.pid, started_at: this.inflight.started_at, job_id: this.inflight.job_id ?? null }
        : null,
      last_result: this.last,
      guard: this.guard.status(),
    }
  }

  async launch(tool: string, kind: RunKind, need: 'fight' | 'run' | 'startup', callSignal: AbortSignal, backgroundArg: boolean | undefined, build: (t: Target) => Plan, caller: CallerInfo = {}): Promise<Record<string, unknown>> {
    const background = backgroundArg ?? this.config.background
    if (this.inflight) {
      return { ok: false, reason: 'already-running', pid: this.inflight.pid, run_id: this.inflight.run_id, run_kind: this.inflight.kind }
    }
    const runId = this.ctx.ark.newRunId()
    const inflight: Inflight = { run_id: runId, kind, tool, pid: null, started_at: new Date().toISOString(), controller: new AbortController(), done: null }
    this.inflight = inflight
    let handedOff = false
    const signal = AbortSignal.any([callSignal, inflight.controller.signal])
    try {
      const dry = this.config.dryRun
      const target = dry ? this.dryTarget() : await this.realTarget(signal, need)
      const plan = build(target)
      this.guard.authorize({ run_id: runId, tool, module: 'ark-auto', dry_run: dry, medicine: plan.medicine, stone: plan.stone ?? 0 })
      plan.write?.()
      const base = {
        run_id: runId, run_kind: kind, binary: target.binary, argv: plan.argv, task_file: plan.task_file,
        medicine_requested: plan.medicine, ...(plan.extra ?? {}),
      }
      if (dry) {
        this.ctx.ark.store.log(runId, 'ark-auto', 'dry_run', { tool, argv: plan.argv, task_file: plan.task_file })
        return { ok: true, dry_run: true, spawned: false, ...base, task: plan.task as unknown as Record<string, unknown> | null }
      }

      // 開跑前截圖：畫面全黑 → 熔斷；截不到或無效 → 拒絕（不熔斷，因尚未操作遊戲）
      const pre = await this.ctx.arkDevice.screenshotStatus(signal, true)
      const shot = (pre.screenshot ?? {}) as Record<string, unknown>
      if (shot.taken === true && shot.black === true) {
        const breaker = this.guard.trip(runId, 'black-screen', { phase: 'preflight', screenshot: shot.path ?? null })
        return { ok: false, reason: 'black-screen', ...base, breaker, screenshot: shot, notify: this.notice('畫面全黑，已熔斷') }
      }
      if (pre.ok !== true) return { ok: false, reason: 'preflight-failed', ...base, error: pre.error ?? '開跑前截圖無效', screenshot: shot }

      plan.verify?.()
      this.guard.reserveMedicine(runId, tool, plan.medicine)
      this.ctx.ark.store.log(runId, 'ark-auto', 'start', { tool, argv: plan.argv, task_file: plan.task_file, medicine: plan.medicine })

      const done = this.execute(inflight, target, plan, base)
      inflight.done = done
      handedOff = true
      if (background) {
        void done.catch(() => undefined)
        const job = this.registerJob(inflight, tool, done, caller)
        return {
          ok: true, started: true, background: true, ...base, job,
          note: job.registered
            ? `已登記為 DSH 背景工作 ${job.job_id}：完成時會自動通知；ark_auto_stop 或 job_kill 可中止`
            : '背景執行中；以 ark_auto_status 查看結果，ark_auto_stop 中止',
        }
      }
      const onAbort = () => inflight.controller.abort()
      callSignal.addEventListener('abort', onAbort, { once: true })
      try { return await done } finally { callSignal.removeEventListener('abort', onAbort) }
    } catch (e) {
      if (e instanceof GuardDenied) return { ok: false, reason: 'guard-denied', code: e.code, error: e.message, run_id: runId, run_kind: kind }
      return { ok: false, reason: 'preflight-failed', error: (e as Error).message, run_id: runId, run_kind: kind }
    } finally {
      if (!handedOff && this.inflight === inflight) this.inflight = null
    }
  }

  /**
   * 把已啟動的背景任務登記到 DSH ctx.jobs（有的話）。登記失敗不影響任務本身，
   * 只是退回 ark_auto_status 輪詢。cancel 走同一個 AbortController，與 ark_auto_stop 等價。
   */
  private registerJob(inflight: Inflight, tool: string, done: Promise<Record<string, unknown>>, caller: CallerInfo): Record<string, unknown> {
    const jobs = asJobRegistry(this.ctx.reflect.get('jobs'))
    if (!jobs) return { registered: false, reason: 'ctx.jobs 不可用（舊版 DSH 或未載入 dsh-jobs）' }
    if (!caller.owner) return { registered: false, reason: '呼叫端沒有 agent session，無法指定工作擁有者' }
    try {
      const id = jobs.start({
        kind: 'ark-auto',
        label: `${tool} ${inflight.run_id}`,
        owner: caller.owner,
        ...(caller.callId ? { toolCall: { callId: caller.callId, rootCallId: caller.rootCallId ?? caller.callId } } : {}),
        outputLimitBytes: 16 * 1024,
        run: job => {
          job.updateProgress(`maa-cli 執行中（run_id ${inflight.run_id}）`)
          return {
            cancel: () => { inflight.controller.abort() },
            done: done.then((r): JobOutcomeLike => ({
              status: r.stop_reason === 'stopped' ? 'killed' : 'completed',
              detail: `stop_reason: ${String(r.stop_reason)}；battle_result: ${String(r.battle_result)}`,
              ...(typeof (r.exit as { code?: unknown } | undefined)?.code === 'number' ? { exitCode: (r.exit as { code: number }).code } : {}),
              result: JSON.stringify(jobSummary(r)),
            }), (e: unknown): JobOutcomeLike => ({ status: 'failed', detail: (e as Error)?.message ?? String(e) })),
          }
        },
      })
      inflight.job_id = id
      return { registered: true, job_id: id }
    } catch (e) {
      return { registered: false, reason: `ctx.jobs.start 失敗：${(e as Error).message}` }
    }
  }

  private notice(message: string) {
    return { required: true, channel: 'tool_result', message: `ark-auto：${message}；需人工檢查後以 ark_guard_reset 解除` }
  }

  private async execute(inflight: Inflight, target: Target, plan: Plan, base: Record<string, unknown>): Promise<Record<string, unknown>> {
    const runner = ArkAuto.runnerOverride ?? defaultRunner
    // 紅線 9：除 startup 外，所有 ark-auto 任務執行期間登記為戰鬥中，硬擋 device_tap / device_swipe。
    const endBattle = inflight.kind === 'startup'
      ? null
      : this.guard.beginBattle(inflight.run_id, { tool: inflight.tool, kind: inflight.kind })
    let out: RunOutcome
    try {
      try {
        out = await runner(target.binary, plan.argv, {
          timeoutMs: this.config.maxRuntimeMs,
          signal: inflight.controller.signal,
          onSpawn: pid => { inflight.pid = pid },
        })
      } catch (e) {
        out = { code: null, signal: null, timed_out: false, aborted: false, pid: null, stdout: '', stderr: '', error: (e as Error).message, duration_ms: 0, killed_tree: false }
      }
      const result = await this.evaluate(inflight, plan, base, out)
      this.last = result
      this.ctx.ark.store.setKv('auto.last', result)
      this.ctx.ark.store.log(inflight.run_id, 'ark-auto', 'result', { ok: result.ok, stop_reason: result.stop_reason, battle_result: result.battle_result, exit: result.exit })
      return result
    } finally {
      endBattle?.()
      if (this.inflight === inflight) this.inflight = null
    }
  }

  private async evaluate(inflight: Inflight, plan: Plan, base: Record<string, unknown>, out: RunOutcome): Promise<Record<string, unknown>> {
    const summary: Summary = parseSummary(out.stdout)
    const medicineUsed = summary.fights.reduce((n, f) => n + f.medicine_used, 0)
    const stoneUsed = summary.fights.reduce((n, f) => n + f.stone_used, 0)
    const reasons: string[] = []
    if (out.pid === null && out.error) reasons.push('spawn-failed')
    else if (out.aborted) reasons.push('stopped')
    else if (out.timed_out) reasons.push('timeout')
    else if (out.code !== 0) reasons.push('maa-exit-nonzero')
    if (out.pid !== null && !summary.found) reasons.push('result-unknown')
    for (const t of summary.tasks) if (t.status !== 'Completed') reasons.push(`task-${t.status.toLowerCase()}`)
    if (stoneUsed > 0) reasons.push('resource-anomaly-stone')
    if (medicineUsed > plan.medicine) reasons.push('resource-anomaly-medicine')
    const ok = reasons.length === 0

    let battle: string
    if (!plan.battle) battle = 'not_applicable'
    else if (!ok) battle = 'unknown'
    else if (plan.fight && summary.fights.length > 0 && summary.fights.every(f => f.drops_seen)) battle = 'settlement_seen'
    else battle = 'unknown'

    const result: Record<string, unknown> = {
      ok,
      ...base,
      pid: out.pid,
      exit: { code: out.code, signal: out.signal, timed_out: out.timed_out, aborted: out.aborted, killed_tree: out.killed_tree, duration_ms: out.duration_ms, error: out.error },
      tasks: summary.tasks.map(t => ({ name: t.name, status: t.status, duration_s: t.duration_s })),
      fight: plan.fight ? { stage: plan.fight.stage, times_requested: plan.fight.times, medicine_used: medicineUsed, stone_used: stoneUsed, drops_seen: summary.fights.some(f => f.drops_seen), times_reported: summary.fights[0]?.times ?? null } : null,
      battle_result: battle,
      stars: null,
      goal_met: null,
      auto_deploy_available: null,
      stop_reason: ok ? 'completed' : reasons[0],
      reasons,
      evidence: {
        source: summary.found ? 'maa-cli summary（stdout）' : 'none',
        summary_lines: summary.raw.slice(0, 60),
        stdout_tail: tail(out.stdout, TAIL_CHARS),
        stderr_tail: tail(out.stderr, TAIL_CHARS / 2),
      },
      note: battle === 'settlement_seen'
        ? 'maa-cli 摘要記錄到結算掉落；星數與目標達成仍未知'
        : '沒有結算證據：不得記為已通關，不解鎖下一關、不自動重打',
      breaker: null,
    }
    // spawn 失敗代表從未操作遊戲，不熔斷；其餘失敗一律熔斷等人工
    if (!ok && reasons[0] !== 'spawn-failed') {
      let screenshot: unknown = null
      try {
        const s = await this.ctx.arkDevice.screenshotStatus(AbortSignal.timeout(20_000), true)
        screenshot = s.screenshot ?? null
      } catch (e) { screenshot = { taken: false, error: (e as Error).message } }
      result.breaker = this.guard.trip(inflight.run_id, reasons[0]!, {
        reasons, exit: result.exit, tasks: result.tasks, fight: result.fight,
        screenshot: (screenshot as { path?: string } | null)?.path ?? null,
      }) as unknown as Record<string, unknown>
      result.screenshot = screenshot as Record<string, unknown>
      result.notify = this.notice(`任務未確認完成（${reasons.join(', ')}），已熔斷`)
    }
    return result
  }

  async stop(): Promise<Record<string, unknown>> {
    const cur = this.inflight
    if (!cur) return { ok: false, reason: 'not-running' }
    cur.controller.abort()
    let result: Record<string, unknown> | null = null
    if (cur.done) {
      result = await Promise.race([cur.done, new Promise<null>(r => setTimeout(() => r(null), 15_000).unref())])
    }
    return {
      ok: true, stopped: true, run_id: cur.run_id, run_kind: cur.kind, pid: cur.pid,
      result: result ? { stop_reason: result.stop_reason, exit: result.exit, breaker: result.breaker } : null,
      note: result ? '已終止整棵程序樹；結果不明已熔斷，需人工檢查' : (cur.done ? '已送出終止，等待程序結束逾時' : '尚未啟動子程序，已取消'),
    }
  }

}

const bg = { type: 'boolean', description: '背景執行並立即回傳（預設依設定 background=true）。DSH 有 ctx.jobs 時完成會自動通知；否則以 ark_auto_status 查看' } as const

/** 從工具呼叫取出 agent session 與 callId，用於登記 DSH 背景工作。 */
function callerOf(exec: { agent?: { id?: unknown }; callId?: unknown; rootCallId?: unknown }): CallerInfo {
  return {
    ...(typeof exec.agent?.id === 'string' ? { owner: exec.agent.id } : {}),
    ...(typeof exec.callId === 'string' ? { callId: exec.callId } : {}),
    ...(typeof exec.rootCallId === 'string' ? { rootCallId: exec.rootCallId } : {}),
  }
}

function bgArg(v: unknown): boolean | undefined { return typeof v === 'boolean' ? v : undefined }

export const toolsPlugin = {
  name: 'ark-auto-tools',
  inject: ['tools', 'arkAuto', 'arkGuard'] as const,
  apply(ctx: Context) {
    const auto = () => ctx.arkAuto

    ctx.effect(() => registerArkTool(ctx, { module: 'ark-auto', tier: 'query' }, defineTool({
      name: 'ark_auto_status',
      description: '查看 ark-auto：是否 dryRun、正在執行的任務（run_id / pid）、上次結果與 ark-guard 狀態。唯讀。',
      parameters: {},
      output: { schema: openObject, render: jsonRender },
      isConcurrencySafe: () => true,
      async execute() { return asJson(auto().status()) },
    })))

    ctx.effect(() => registerArkTool(ctx, { module: 'ark-auto', tier: 'action' }, defineTool({
      name: 'ark_auto_daily',
      description: '用 maa-cli 跑日常（預設 StartUp / Recruit / Infrast / Mall）。可加 Fight 與 Award。碎石固定 0；理智藥受 ark-guard 上限；信用購買與公招加急預設關閉。',
      parameters: {
        tasks: { type: 'array', items: { type: 'string', enum: [...DAILY_TASK_TYPES] }, description: '任務清單；留空用設定檔 dailyTasks' },
        fight: {
          type: 'object', additionalProperties: false, description: 'tasks 含 Fight 時必填',
          properties: {
            stage: { type: 'string', required: true }, times: { type: 'integer', required: true },
            medicine: { type: 'integer' }, series: { type: 'integer' }, drops: { type: 'object', additionalProperties: true },
            stone: { type: 'integer', description: '只接受 0' },
          },
        },
        background: bg,
      },
      output: { schema: openObject, render: jsonRender },
      async execute(args, exec) {
        return asJson(await auto().launch('ark_auto_daily', 'daily', 'run', exec.signal, bgArg(args.background), t => auto().planDaily(t, args as Record<string, unknown>), callerOf(exec as never)))
      },
    })))

    ctx.effect(() => registerArkTool(ctx, { module: 'ark-auto', tier: 'action' }, defineTool({
      name: 'ark_auto_fight',
      description: '用 maa fight 刷指定關卡。碎石固定 0（其他值一律拒絕）；理智藥受 ark-guard 單次與每日上限。',
      parameters: {
        stage: { type: 'string', required: true, description: '關卡代號，如 1-7' },
        times: { type: 'integer', required: true, description: '次數 1~999' },
        medicine: { type: 'integer', description: '理智藥上限，預設 0' },
        series: { type: 'integer', description: '連戰次數 -1~6（選填）' },
        drops: { type: 'object', additionalProperties: true, description: '{ 物品ID: 數量 }，達到即停（選填）' },
        stone: { type: 'integer', description: '只接受 0' },
        background: bg,
      },
      output: { schema: openObject, render: jsonRender },
      async execute(args, exec) {
        const { background, ...rest } = args as Record<string, unknown>
        return asJson(await auto().launch('ark_auto_fight', 'fight', 'fight', exec.signal, bgArg(background), t => auto().planFight(t, rest), callerOf(exec as never)))
      },
    })))

    ctx.effect(() => registerArkTool(ctx, { module: 'ark-auto', tier: 'action' }, defineTool({
      name: 'ark_auto_copilot',
      description: '執行已下載並預覽過的本機作業（.json + SHA-256）。作業只當資料；執行前再核對固定副本雜湊。不吃理智藥。',
      parameters: {
        file: { type: 'string', required: true, description: '作業 JSON 絕對路徑' },
        sha256: { type: 'string', required: true, description: '預覽時記錄的 SHA-256' },
        formation: { type: 'boolean', description: '是否讓 MAA 自動編隊，預設 false' },
        loop_times: { type: 'integer', description: '重複次數 1~99，預設 1' },
        background: bg,
      },
      output: { schema: openObject, render: jsonRender },
      async execute(args, exec) {
        const file = String((args as Record<string, unknown>).file ?? '').trim()
        if (/^(prts|maa):\/\//i.test(file) || file.startsWith('{')) {
          return asJson({ ok: false, reason: 'ark_auto_copilot 只吃本機 .json + SHA-256；prts:// 或 JSON 字串請改用 maa_copilot（它支援 prts://<id>、JSON 字串、SHA-256 釘住與 dry_run）', hint: '例：maa_copilot { copilot: "prts://31061" }' })
        }
        return asJson(await auto().launch('ark_auto_copilot', 'copilot', 'run', exec.signal, bgArg(args.background), t => auto().planCopilot(t, args as Record<string, unknown>), callerOf(exec as never)))
      },
    })))

    ctx.effect(() => registerArkTool(ctx, { module: 'ark-auto', tier: 'action' }, defineTool({
      name: 'ark_auto_startup',
      description: '用 maa startup 啟動遊戲並進入主畫面（客戶端依伺服器推導）。',
      parameters: { background: bg },
      output: { schema: openObject, render: jsonRender },
      async execute(args, exec) {
        return asJson(await auto().launch('ark_auto_startup', 'startup', 'startup', exec.signal, bgArg(args.background), t => auto().planStartup(t), callerOf(exec as never)))
      },
    })))

    ctx.effect(() => registerArkTool(ctx, { module: 'ark-auto', tier: 'action' }, defineTool({
      name: 'ark_auto_task',
      description: '執行資料目錄 maa-tasks/ 中的自訂 JSON 任務檔。只當資料：白名單校驗後寫出正規化副本再執行；拒絕未知任務、未知參數與條件分支。',
      parameters: {
        file: { type: 'string', required: true, description: 'maa-tasks 目錄中的檔名，如 my-daily.json' },
        background: bg,
      },
      output: { schema: openObject, render: jsonRender },
      async execute(args, exec) {
        return asJson(await auto().launch('ark_auto_task', 'task', 'run', exec.signal, bgArg(args.background), t => auto().planCustom(t, args as Record<string, unknown>), callerOf(exec as never)))
      },
    })))

    // 停止必須在熔斷、未武裝時也能用，所以宣告為 configure（不觸發 action 門禁）
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-auto', tier: 'configure' }, defineTool({
      name: 'ark_auto_stop',
      description: '中止目前的 ark-auto 任務並終止整棵程序樹。中止後結果不明，會熔斷等人工。',
      parameters: {},
      output: { schema: openObject, render: jsonRender },
      isConcurrencySafe: () => true,
      async execute() { return asJson(await auto().stop()) },
    })))
  },
}

export const name = 'ark-auto'
export const inject = ['tools', 'ark', 'arkMaa', 'arkDevice', 'arkGuard']
export const Config = ArkAuto.Config

export function apply(ctx: Context, config: ArkAutoConfig) {
  if (!config.enabled) {
    ctx.effect(() => ctx.ark.registerModule('ark-auto', { stage: 'v1.1', implemented: true, note: '已停用（enabled=false），未註冊工具' }))
    return
  }
  if (config.dryRun) ctx.effect(() => ctx.arkGuard.allowUnarmedDryRun('ark-auto'))
  ctx.plugin(ArkAuto, config)
  ctx.plugin(toolsPlugin)
  ctx.effect(() => ctx.ark.registerModule('ark-auto', {
    stage: 'v1.1', implemented: true,
    note: config.dryRun ? 'dryRun：只產生 argv 與任務檔，不啟動程序' : 'maa-cli 子程序執行（daily / fight / copilot / startup / 自訂任務檔），受 ark-guard 門禁',
  }))
}
