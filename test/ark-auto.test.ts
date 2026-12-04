import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { Service, type Context } from '@deepseek-ai/cordis'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { createHash } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { boot, FIX, makePng, type Boot } from './helpers.ts'
import { ArkAuto } from '../src/ark-auto/index.ts'
import { approvalGate } from '../src/ark-guard/index.ts'
import { buildDailyTaskFile, parseSummary, validateCustomTaskFile } from '../src/ark-auto/tasks.ts'
import type { CommandRunner, RunOutcome } from '../src/shared/runner.ts'
import { jsonRender, openObject } from '../src/shared/tool-helpers.ts'

const skipShell = process.platform === 'win32'
const good = makePng(1920, 1080, (x, y) => [(x * 7) % 256, (y * 5) % 256, ((x + y) * 3) % 256])
const black = makePng(1920, 1080, () => [0, 0, 0])

const SUMMARY_OK = [
  'Summary',
  '----------------------------------------',
  '[Fight] 10:00:00 - 10:01:05 (1m 5s) Completed',
  'Fight 1-7 2 times, used 2 medicine, drops:',
  '1. 固源岩 × 2',
  '2. 固源岩 × 1',
  'total drops: 固源岩 × 3',
  '',
].join('\n')

function outcome(p: Partial<RunOutcome>): RunOutcome {
  return { code: 0, signal: null, timed_out: false, aborted: false, pid: 4242, stdout: '', stderr: '', error: null, duration_ms: 5, killed_tree: false, ...p }
}

interface Env { b: Boot; root: string; calls: { bin: string; argv: string[] }[]; log: string }

async function setup(t: TestContext, opts: { guard?: Record<string, unknown> | false; auto?: Record<string, unknown>; runner?: CommandRunner | null; png?: string; maaBin?: string } = {}): Promise<Env> {
  const root = mkdtempSync(join(tmpdir(), 'ark-auto-'))
  mkdirSync(join(root, 'profiles'))
  writeFileSync(join(root, 'profiles', 'default.toml'), '[connection]\n')
  const log = join(root, 'maa-calls')
  for (const [k, v] of Object.entries({ FAKE_ADB_DEVICES: '127.0.0.1:16384\tdevice', FAKE_ADB_PNG: opts.png ?? good, FAKE_MAA_CONFIG: root, FAKE_MAA_LOG: log })) {
    const old = process.env[k]
    t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old })
    process.env[k] = v
  }
  const calls: Env['calls'] = []
  const base: CommandRunner | null = opts.runner === null ? null : (opts.runner ?? (async () => outcome({ stdout: SUMMARY_OK })))
  ArkAuto.runnerOverride = base ? async (bin, argv, o) => { calls.push({ bin, argv: [...argv] }); return base(bin, argv, o) } : null
  const b = await boot({ server: 'tw', runtime: 'adb', guard: opts.guard, auto: opts.auto ?? {}, maaBin: opts.maaBin, dataDir: join(root, 'data') })
  t.after(async () => { ArkAuto.runnerOverride = null; await b.dispose(); rmSync(root, { recursive: true, force: true }) })
  return { b, root, calls, log }
}

const armed = { armed: true, medicinePerTaskLimit: 2, medicineDailyLimit: 3 }

// ---------------------------------------------------------------- 工具面與門禁

test('ark-guard 未載入 → ark-auto 不載入，只剩查詢/設定工具（紅線 2）', async t => {
  const { b } = await setup(t, { guard: false, auto: {} })
  const names = b.ctx.tools.schemas().map(s => s.name)
  assert.ok(!names.some(n => n.startsWith('ark_auto_')), names.join(','))
  assert.equal((await b.call('ark_auto_daily')).isError, true)
})

test('v1.1 工具面：7 個 ark_auto_* + 2 個 ark_guard_*；仍無 device_tap / device_swipe', async t => {
  const { b } = await setup(t)
  const names = b.ctx.tools.schemas().map(s => s.name).sort()
  for (const n of ['ark_auto_status', 'ark_auto_daily', 'ark_auto_fight', 'ark_auto_copilot', 'ark_auto_startup', 'ark_auto_task', 'ark_auto_stop', 'ark_guard_status', 'ark_guard_reset'])
    assert.ok(names.includes(n), `缺少 ${n}`)
  assert.ok(!names.includes('device_tap') && !names.includes('device_swipe'))
})

test('未武裝（armed=false, dryRun=false）：所有執行類工具被 guard 拒絕，不 spawn', async t => {
  const { b, calls } = await setup(t)
  for (const [n, a] of [['ark_auto_daily', {}], ['ark_auto_fight', { stage: '1-7', times: 1 }], ['ark_auto_startup', {}]] as const) {
    const r = await b.call(n, a)
    assert.equal(r.isError, true, `${n} 應被拒絕：${JSON.stringify(r)}`)
    assert.match(JSON.stringify(r), /未武裝/)
  }
  assert.equal(calls.length, 0)
  const st = (await b.call('ark_auto_status')).value as any
  assert.equal(st.guard.armed, false)
})

test('ark-guard：未宣告的 ark_ 工具與 device_tap 一律拒絕；approval 層回 ask', async t => {
  const { b } = await setup(t, { guard: armed })
  const d1 = b.ctx.tools.register(defineTool({ name: 'ark_rogue', description: 'x', parameters: {}, output: { schema: openObject, render: jsonRender }, async execute() { return { ok: true } } }))
  const d2 = b.ctx.tools.register(defineTool({ name: 'device_tap', description: 'x', parameters: {}, output: { schema: openObject, render: jsonRender }, async execute() { return { ok: true } } }))
  t.after(() => { d1(); d2() })
  assert.equal((await b.call('ark_rogue')).isError, true)
  assert.equal((await b.call('device_tap')).isError, true)
  assert.deepEqual(await approvalGate('ark_guard_reset', async () => ({ kind: 'allow' })), { kind: 'ask', reason: 'ark-guard：ark_guard_reset 需要人工批准' })
  assert.deepEqual(await approvalGate('ark_guard_reset', async () => ({ kind: 'deny', reason: 'x' })), { kind: 'deny', reason: 'x' })
  assert.deepEqual(await approvalGate('ark_status', async () => ({ kind: 'allow' })), { kind: 'allow' })
  // 沒有答覆者時 ask 必須 fail-closed
  const reset = await b.call('ark_guard_reset', { note: 'x' })
  assert.equal(reset.isError, true)
  assert.match(JSON.stringify(reset), /人工批准/)
})

// ---------------------------------------------------------------- dryRun

test('dryRun：不需武裝、不 spawn、不探測；產生 argv 與安全任務檔', async t => {
  const { b, calls, log } = await setup(t, { auto: { dryRun: true } })
  const r = await b.call('ark_auto_daily')
  assert.equal(r.isError, false, JSON.stringify(r))
  const v = r.value as any
  assert.equal(v.ok, true)
  assert.equal(v.dry_run, true)
  assert.equal(v.spawned, false)
  assert.equal(v.argv[0], 'run')
  assert.ok(!basename(v.argv[1]).includes('.'), 'maa run 路徑不可含點號')
  assert.deepEqual(v.argv.slice(2), ['-a', '127.0.0.1:16384', '-p', 'default'])
  const file = JSON.parse(readFileSync(v.task_file, 'utf8'))
  assert.equal(file.client_type, 'Txwy')
  assert.deepEqual(file.tasks.map((x: any) => x.type), ['StartUp', 'Recruit', 'Infrast', 'Mall'])
  const by = Object.fromEntries(file.tasks.map((x: any) => [x.type, x.params]))
  assert.equal(by.Mall.shopping, false)
  assert.equal(by.Mall.credit_fight, false)
  assert.equal(by.Recruit.expedite, false)
  assert.equal(by.Infrast.replenish, false)
  assert.equal(by.Infrast.drones, '_NotUse')

  const f = (await b.call('ark_auto_fight', { stage: '1-7', times: 2, medicine: 0, series: 1, drops: { '30012': 5 } })).value as any
  assert.equal(f.ok, true, JSON.stringify(f))
  assert.deepEqual(f.argv, ['fight', '1-7', '--times', '2', '--medicine', '0', '--stone', '0', '--series', '1', '-D', '30012=5', '--client-type', 'Txwy', '-a', '127.0.0.1:16384', '-p', 'default'])
  const s = (await b.call('ark_auto_startup')).value as any
  assert.deepEqual(s.argv, ['startup', 'Txwy', '-a', '127.0.0.1:16384', '-p', 'default'])

  assert.equal(calls.length, 0, '注入的 runner 不得被呼叫')
  assert.equal(existsSync(log), false, 'dryRun 不得呼叫 maa（連探測都不做）')
})

test('dryRun copilot：固定副本 + 雜湊；任務檔不吃理智藥', async t => {
  const { b, calls, root } = await setup(t, { auto: { dryRun: true } })
  const job = join(root, 'job.json')
  const buf = Buffer.from(JSON.stringify({ stage_name: 'main_01-07', actions: [{ type: 'Deploy', name: 'x' }] }))
  writeFileSync(job, buf)
  const sha = createHash('sha256').update(buf).digest('hex')
  const v = (await b.call('ark_auto_copilot', { file: job, sha256: sha })).value as any
  assert.equal(v.ok, true, JSON.stringify(v))
  assert.equal(v.task.tasks[0].params.use_sanity_potion, false)
  assert.equal(v.copilot.sha256, sha)
  const bad = (await b.call('ark_auto_copilot', { file: job, sha256: '0'.repeat(64) })).value as any
  assert.equal(bad.ok, false)
  assert.match(bad.error, /雜湊不符/)
  assert.equal(calls.length, 0)
})

// ---------------------------------------------------------------- 紅線

test('紅線 3：stone=1 一律拒絕（fight 與 daily），不 spawn', { skip: skipShell }, async t => {
  const { b, calls } = await setup(t, { guard: armed })
  const f = (await b.call('ark_auto_fight', { stage: '1-7', times: 1, stone: 1 })).value as any
  assert.equal(f.ok, false)
  assert.equal(f.reason, 'guard-denied')
  assert.equal(f.code, 'stone')
  const d = (await b.call('ark_auto_daily', { tasks: ['Fight'], fight: { stage: '1-7', times: 1, stone: 1 } })).value as any
  assert.equal(d.code, 'stone')
  assert.equal(calls.length, 0)
})

test('紅線 3：dryRun 也拒絕 stone=1', async t => {
  const { b, calls } = await setup(t, { auto: { dryRun: true } })
  const f = (await b.call('ark_auto_fight', { stage: '1-7', times: 1, stone: 1 })).value as any
  assert.equal(f.code, 'stone')
  assert.equal(calls.length, 0)
})

test('ark_auto_task：只讀 maa-tasks/ 內的 JSON，校驗後執行正規化副本', async t => {
  const { b, calls } = await setup(t, { auto: { dryRun: true } })
  const dir = join(b.dataDir, 'maa-tasks')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'my-daily.json'), JSON.stringify({ tasks: [{ type: 'Mall', params: { visit_friends: true } }, { type: 'Award', params: { mail: true } }] }))
  writeFileSync(join(dir, 'evil.json'), JSON.stringify({ tasks: [{ type: 'Award', params: { recruit: true } }] }))
  const v = (await b.call('ark_auto_task', { file: 'my-daily.json' })).value as any
  assert.equal(v.ok, true, JSON.stringify(v))
  assert.notEqual(v.task_file, join(dir, 'my-daily.json'), '必須執行正規化副本')
  assert.equal(v.task.tasks[0].params.shopping, false)
  assert.equal(v.source.sha256.length, 64)
  const e = (await b.call('ark_auto_task', { file: 'evil' })).value as any
  assert.equal(e.ok, false)
  assert.match(e.error, /recruit/)
  for (const file of ['../x', '/etc/passwd', 'a.b.json']) {
    const r = (await b.call('ark_auto_task', { file })).value as any
    assert.equal(r.ok, false, file)
  }
  assert.equal(calls.length, 0)
})

test('紅線 4：理智藥超過單次 / 每日上限被拒；帳本累計', { skip: skipShell }, async t => {
  const { b, calls } = await setup(t, { guard: armed })
  const over = (await b.call('ark_auto_fight', { stage: '1-7', times: 2, medicine: 3 })).value as any
  assert.equal(over.code, 'medicine')
  assert.match(over.error, /單次任務上限/)
  const ok = (await b.call('ark_auto_fight', { stage: '1-7', times: 2, medicine: 2 })).value as any
  assert.equal(ok.ok, true, JSON.stringify(ok))
  assert.equal(ok.fight.medicine_used, 2)
  const day = (await b.call('ark_auto_fight', { stage: '1-7', times: 2, medicine: 2 })).value as any
  assert.equal(day.code, 'medicine')
  assert.match(day.error, /每日上限/)
  assert.equal(calls.length, 1)
  const g = (await b.call('ark_guard_status')).value as any
  assert.equal(g.medicine.used, 2)
  assert.equal(g.medicine.remaining, 1)
})

test('結果真實性：Summary 有結算掉落 → settlement_seen；stars / goal_met 仍為 null', { skip: skipShell }, async t => {
  const { b } = await setup(t, { guard: armed })
  const v = (await b.call('ark_auto_fight', { stage: '1-7', times: 2, medicine: 2 })).value as any
  assert.equal(v.ok, true)
  assert.equal(v.run_kind, 'fight')
  assert.equal(v.battle_result, 'settlement_seen')
  assert.equal(v.stars, null)
  assert.equal(v.goal_met, null)
  assert.equal(v.auto_deploy_available, null)
  assert.equal(v.stop_reason, 'completed')
  assert.equal(v.breaker, null)
  assert.deepEqual(v.tasks, [{ name: 'Fight', status: 'Completed', duration_s: 65 }])
})

test('紅線 10：結束碼 0 但沒有 Summary → 結果不明、熔斷、後續拒絕，只有人工解除', { skip: skipShell }, async t => {
  const { b, calls } = await setup(t, { guard: armed, runner: async () => outcome({ stdout: 'some log only\n' }) })
  const v = (await b.call('ark_auto_daily')).value as any
  assert.equal(v.ok, false)
  assert.equal(v.stop_reason, 'result-unknown')
  assert.equal(v.battle_result, 'not_applicable')
  assert.equal(v.breaker.tripped, true)
  assert.equal(v.notify.required, true)
  assert.equal(v.screenshot.taken, true)
  // 熔斷後一律拒絕，不自行恢復
  assert.equal((await b.call('ark_auto_startup')).isError, true)
  assert.equal(calls.length, 1)
  // 停止仍可用（configure 層）
  assert.equal(((await b.call('ark_auto_stop')).value as any).reason, 'not-running')
  // 人工解除（模擬 ask 已被批准後的服務呼叫）
  b.ctx.arkGuard.resetBreaker('test', '人工檢查完畢')
  assert.equal((await b.call('ark_auto_startup')).isError, false)
})

test('紅線 10：Summary 顯示用了碎石 / 任務 Error → 資源異常熔斷', { skip: skipShell }, async t => {
  const stone = 'Summary\n----------------------------------------\n[Fight] 10:00:00 - 10:00:30 (30s) Completed\nFight 1-7 1 times, used 1 stone\n'
  const { b } = await setup(t, { guard: armed, runner: async () => outcome({ stdout: stone }) })
  const v = (await b.call('ark_auto_fight', { stage: '1-7', times: 1 })).value as any
  assert.equal(v.ok, false)
  assert.ok(v.reasons.includes('resource-anomaly-stone'))
  assert.equal(v.battle_result, 'unknown')
  assert.equal(v.breaker.tripped, true)
})

test('開跑前畫面全黑 → 熔斷，不 spawn', { skip: skipShell }, async t => {
  const { b, calls } = await setup(t, { guard: armed, png: black })
  const v = (await b.call('ark_auto_startup')).value as any
  assert.equal(v.reason, 'black-screen')
  assert.equal(v.breaker.tripped, true)
  assert.equal(calls.length, 0)
})

test('單一 inflight：背景執行中再呼叫 → already-running + pid；stop 會中止', { skip: skipShell }, async t => {
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  const runner: CommandRunner = async (_b, _a, o) => {
    o.onSpawn?.(9999)
    await new Promise<void>(r => { o.signal?.addEventListener('abort', () => r(), { once: true }); void gate.then(r) })
    return outcome({ pid: 9999, aborted: o.signal?.aborted === true, code: o.signal?.aborted ? null : 0, stdout: o.signal?.aborted ? '' : SUMMARY_OK })
  }
  const { b, calls } = await setup(t, { guard: armed, runner })
  t.after(() => release())
  const first = (await b.call('ark_auto_startup', { background: true })).value as any
  assert.equal(first.started, true, JSON.stringify(first))
  const again = (await b.call('ark_auto_daily')).value as any
  assert.deepEqual({ ok: again.ok, reason: again.reason, pid: again.pid }, { ok: false, reason: 'already-running', pid: 9999 })
  const st = (await b.call('ark_auto_status')).value as any
  assert.equal(st.running.pid, 9999)
  const stop = (await b.call('ark_auto_stop')).value as any
  assert.equal(stop.stopped, true)
  assert.equal(stop.result.stop_reason, 'stopped')
  assert.equal(stop.result.breaker.tripped, true)
  assert.equal(calls.length, 1)
  assert.equal(((await b.call('ark_auto_status')).value as any).running, null)
})

// ---------------------------------------------------------------- 真實子程序：逾時 / 停止 / 子程序樹

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}
async function waitDead(pid: number, ms = 5_000): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) { if (!alive(pid)) return true; await new Promise(r => setTimeout(r, 100)) }
  return !alive(pid)
}

test('超過 maxRuntimeMs → 終止整棵程序樹並回報 timeout（真實 spawn）', { skip: skipShell }, async t => {
  const { b, root } = await setup(t, { guard: armed, runner: null, maaBin: join(FIX, 'fake-maa-exec.sh'), auto: { maxRuntimeMs: 800 } })
  const childFile = join(root, 'child.pid')
  process.env.FAKE_MAA_MODE = 'hang'
  process.env.FAKE_MAA_CHILD = childFile
  t.after(() => { delete process.env.FAKE_MAA_MODE; delete process.env.FAKE_MAA_CHILD })
  const v = (await b.call('ark_auto_fight', { stage: '1-7', times: 1 })).value as any
  assert.equal(v.ok, false, JSON.stringify(v))
  assert.equal(v.stop_reason, 'timeout')
  assert.equal(v.exit.timed_out, true)
  assert.equal(v.exit.killed_tree, true)
  assert.equal(v.breaker.tripped, true)
  const child = Number(readFileSync(childFile, 'utf8').trim())
  assert.ok(child > 0)
  assert.equal(await waitDead(child), true, '子程序（sleep）必須一起被終止')
})

test('ark_auto_stop：中止背景任務，不留孤兒程序（真實 spawn）', { skip: skipShell }, async t => {
  const { b, root } = await setup(t, { guard: armed, runner: null, maaBin: join(FIX, 'fake-maa-exec.sh') })
  const childFile = join(root, 'child.pid')
  process.env.FAKE_MAA_MODE = 'hang'
  process.env.FAKE_MAA_CHILD = childFile
  t.after(() => { delete process.env.FAKE_MAA_MODE; delete process.env.FAKE_MAA_CHILD })
  const start = (await b.call('ark_auto_daily', { background: true })).value as any
  assert.equal(start.started, true, JSON.stringify(start))
  for (let i = 0; i < 50 && !existsSync(childFile); i++) await new Promise(r => setTimeout(r, 50))
  const child = Number(readFileSync(childFile, 'utf8').trim())
  const st = (await b.call('ark_auto_status')).value as any
  const pid = st.running.pid as number
  assert.ok(pid > 0 && alive(pid) && alive(child))
  const stop = (await b.call('ark_auto_stop')).value as any
  assert.equal(stop.stopped, true)
  assert.equal(stop.result.stop_reason, 'stopped')
  assert.equal(await waitDead(pid), true, 'maa 程序必須結束')
  assert.equal(await waitDead(child), true, '子程序必須結束（無孤兒）')
})

test('真實 spawn 完成：解析 fake maa 的 Summary', { skip: skipShell }, async t => {
  const { b } = await setup(t, { guard: armed, runner: null, maaBin: join(FIX, 'fake-maa-exec.sh') })
  process.env.FAKE_MAA_MODE = 'complete'
  t.after(() => { delete process.env.FAKE_MAA_MODE })
  const v = (await b.call('ark_auto_fight', { stage: '1-7', times: 1 })).value as any
  assert.equal(v.ok, true, JSON.stringify(v))
  assert.equal(v.battle_result, 'settlement_seen')
  assert.equal(v.exit.code, 0)
})

// ---------------------------------------------------------------- 純程式碼

test('自訂任務檔白名單：拒絕抽卡、購買、碎石、未知任務與條件分支；補上安全值', () => {
  const p = { allowCreditPurchase: false, allowRecruitExpedite: false }
  const ok = validateCustomTaskFile({ tasks: [{ type: 'Mall', params: { visit_friends: true } }, { type: 'Fight', params: { stage: '1-7', times: 1 } }] }, 'Txwy', p)
  assert.equal(ok.client_type, 'Txwy')
  assert.equal(ok.tasks[0]!.params.shopping, false)
  assert.equal(ok.tasks[1]!.params.stone, 0)
  assert.equal(ok.tasks[1]!.params.medicine, 0)
  assert.equal(ok.tasks[1]!.params.server, undefined, '台服沒有 server_report')
  const bad: [unknown, RegExp][] = [
    [{ tasks: [{ type: 'Roguelike', params: {} }] }, /不允許的任務類型/],
    [{ tasks: [{ type: 'Copilot', params: {} }] }, /不允許的任務類型/],
    [{ tasks: [{ type: 'Award', params: { recruit: true } }] }, /recruit/],
    [{ tasks: [{ type: 'Mall', params: { shopping: true } }] }, /shopping/],
    [{ tasks: [{ type: 'Recruit', params: { expedite: true } }] }, /expedite/],
    [{ tasks: [{ type: 'Fight', params: { stage: '1-7', times: 1, stone: 1 } }] }, /stone/],
    [{ tasks: [{ type: 'Fight', params: { stage: '1-7' } }] }, /times/],
    [{ tasks: [{ type: 'Fight', params: { stage: '1-7', times: 1, report_to_penguin: true } }] }, /report_to_penguin/],
    [{ tasks: [{ type: 'Infrast', params: { mode: 10000, filename: '/x' } }] }, /mode|filename/],
    [{ tasks: [{ type: 'Fight', params: { stage: '1-7', times: 1 }, variants: [] }] }, /variants/],
    [{ tasks: [{ type: 'Fight', params: { stage: '1-7', times: 1, evil: 1 } }] }, /evil/],
    [{ client_type: 'Official', tasks: [{ type: 'Award' }] }, /不符/],
    [{ tasks: [], script: 'rm -rf /' }, /頂層鍵/],
  ]
  for (const [doc, re] of bad) assert.throws(() => validateCustomTaskFile(doc, 'Txwy', p), re, JSON.stringify(doc))
  // 授權後才允許購買
  const allowed = validateCustomTaskFile({ tasks: [{ type: 'Mall', params: { shopping: true } }] }, 'Txwy', { ...p, allowCreditPurchase: true })
  assert.equal(allowed.tasks[0]!.params.shopping, true)
})

test('日常任務檔：Fight 必帶參數、Award 不抽卡、國服帶 server=CN', () => {
  const p = { allowCreditPurchase: false, allowRecruitExpedite: false }
  assert.throws(() => buildDailyTaskFile(['Fight'], 'Txwy', p), /fight 參數/)
  assert.throws(() => buildDailyTaskFile(['Roguelike'], 'Txwy', p), /不支援/)
  const f = buildDailyTaskFile(['StartUp', 'Fight', 'Award'], 'Official', p, { stage: '1-7', times: 1, medicine: 0 })
  assert.equal(f.startup, true)
  assert.equal(f.tasks[1]!.params.server, 'CN')
  assert.equal(f.tasks[2]!.params.recruit, false)
})

test('parseSummary：maa-cli v0.7.8 格式', () => {
  const s = parseSummary('[INFO] x\n' + SUMMARY_OK + '----------------------------------------\n[Infrast] 10:01:05 - 10:03:00 (1m 55s) Error\n')
  assert.equal(s.found, true)
  assert.deepEqual(s.tasks.map(t => [t.name, t.status, t.duration_s]), [['Fight', 'Completed', 65], ['Infrast', 'Error', 115]])
  assert.deepEqual(s.fights, [{ stage: '1-7', times: 2, medicine_used: 2, expiring_used: 0, stone_used: 0, drops_seen: true }])
  assert.equal(parseSummary('no summary here').found, false)
  const u = parseSummary('Summary\n----------------------------------------\n[Mall] Unstarted\n')
  assert.deepEqual(u.tasks.map(t => t.status), ['Unstarted'])
})

// ---------------------------------------------------------------- v1.1.1：生命週期與背景工作

test('插件卸載時終止仍在跑的 maa-cli（無孤兒程序，真實 spawn）', { skip: skipShell }, async t => {
  const { b, root } = await setup(t, { guard: armed, runner: null, maaBin: join(FIX, 'fake-maa-exec.sh') })
  const childFile = join(root, 'child.pid')
  process.env.FAKE_MAA_MODE = 'hang'
  process.env.FAKE_MAA_CHILD = childFile
  t.after(() => { delete process.env.FAKE_MAA_MODE; delete process.env.FAKE_MAA_CHILD })
  const start = (await b.call('ark_auto_daily', { background: true })).value as any
  assert.equal(start.started, true, JSON.stringify(start))
  for (let i = 0; i < 50 && !existsSync(childFile); i++) await new Promise(r => setTimeout(r, 50))
  const pid = ((b.ctx.arkAuto.status() as any).running.pid) as number
  const child = Number(readFileSync(childFile, 'utf8').trim())
  assert.ok(alive(pid) && alive(child))
  await b.dispose()
  assert.equal(await waitDead(pid), true, '卸載後 maa 程序必須結束')
  assert.equal(await waitDead(child), true, '卸載後子程序必須結束')
})

test('ark-guard 拒絕時不寫出任務檔', async t => {
  const { b, calls } = await setup(t, { guard: armed })
  const v = (await b.call('ark_auto_daily', { tasks: ['Fight'], fight: { stage: '1-7', times: 1, medicine: 9 } })).value as any
  assert.equal(v.ok, false, JSON.stringify(v))
  assert.equal(calls.length, 0)
  const dir = join(b.dataDir, 'maa-tasks')
  const left = existsSync(dir) ? readdirSync(dir).filter(f => f.startsWith('daily-')) : []
  assert.deepEqual(left, [], '被拒絕的任務不應留下任務檔')
})

const SUMMARY_PLAIN = ['Summary', '----------------------------------------', '[StartUp] 10:00:00 - 10:00:30 (30s) Completed', ''].join('\n')
const plain: CommandRunner = async () => outcome({ stdout: SUMMARY_PLAIN })

class FakeJobs extends Service {
  specs: any[] = []
  hooks: any[] = []
  fail = false
  constructor(ctx: Context) { super(ctx, 'jobs') }
  start(spec: any): string {
    if (this.fail) throw new Error('no job controller')
    const id = `ark-auto-${this.specs.length.toString(16).padStart(16, '0')}`
    const progress: string[] = []
    this.specs.push(spec)
    this.hooks.push({ progress, ...spec.run({ id, append() {}, updateProgress: (l: string) => progress.push(l) }) })
    return id
  }
}

async function callAs(b: Boot, name: string, args: Record<string, unknown>, agentId?: string) {
  return (await b.ctx.tools.execute({ callId: 'c-jobs' as never, name, arguments: args, signal: new AbortController().signal, ...(agentId ? { agent: { id: agentId } } : {}) } as never)).value as any
}

test('背景執行預設開啟，並登記為 DSH ctx.jobs 背景工作；完成時回報精簡結果', async t => {
  const { b } = await setup(t, { guard: armed, auto: { background: true }, runner: plain })
  b.ctx.plugin(FakeJobs)
  await new Promise(r => setTimeout(r, 10))
  const v = await callAs(b, 'ark_auto_daily', {}, 'session-1')
  assert.equal(v.started, true, JSON.stringify(v))
  assert.equal(v.background, true)
  assert.equal(v.job.registered, true, JSON.stringify(v.job))
  const jobs = b.ctx.reflect.get('jobs') as unknown as FakeJobs
  assert.equal(jobs.specs[0].owner, 'session-1')
  assert.equal(jobs.specs[0].kind, 'ark-auto')
  assert.deepEqual(jobs.specs[0].toolCall, { callId: 'c-jobs', rootCallId: 'c-jobs' })
  const out = await jobs.hooks[0].done
  assert.equal(out.status, 'completed')
  const r = JSON.parse(out.result)
  assert.equal(r.ok, true)
  assert.equal(r.stop_reason, 'completed')
  assert.equal(r.stars, null, '星數沒有證據時保持 null')
})

test('ctx.jobs 取消 → 等同 ark_auto_stop：終止並熔斷', async t => {
  let release: (() => void) | undefined
  const runner: CommandRunner = (_b, _a, o) => new Promise(res => {
    const fin = () => res(outcome({ code: null, signal: 'SIGTERM', aborted: true, killed_tree: true }))
    if (o.signal?.aborted) fin(); else o.signal?.addEventListener('abort', fin, { once: true })
    release = fin
  })
  const { b } = await setup(t, { guard: armed, auto: { background: true }, runner })
  b.ctx.plugin(FakeJobs)
  await new Promise(r => setTimeout(r, 10))
  const v = await callAs(b, 'ark_auto_daily', {}, 'session-2')
  assert.equal(v.job.registered, true)
  const jobs = b.ctx.reflect.get('jobs') as unknown as FakeJobs
  jobs.hooks[0].cancel('user')
  const out = await jobs.hooks[0].done
  assert.equal(out.status, 'killed')
  assert.equal(JSON.parse(out.result).breaker.tripped, true)
  assert.ok(release)
})

test('沒有 ctx.jobs 或沒有 agent → 退回 ark_auto_status 輪詢，任務照常執行', async t => {
  const { b } = await setup(t, { guard: armed, auto: { background: true }, runner: plain })
  const v = await callAs(b, 'ark_auto_startup', {})
  assert.equal(v.started, true, JSON.stringify(v))
  assert.equal(v.job.registered, false)
  for (let i = 0; i < 50 && (b.ctx.arkAuto.status() as any).running; i++) await new Promise(r => setTimeout(r, 10))
  assert.equal(((b.ctx.arkAuto.status() as any).last_result).ok, true)
})

test('明確指定 background:false 仍可前景執行', async t => {
  const { b } = await setup(t, { guard: armed, auto: { background: true }, runner: plain })
  const v = await callAs(b, 'ark_auto_startup', { background: false })
  assert.equal(v.ok, true, JSON.stringify(v))
  assert.equal(v.background, undefined)
})
