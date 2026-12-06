/**
 * P1 ark-guard 護欄測試。
 * 這些測試全部在 Node 內跑（不碰真機、不呼叫外部程式）：
 * 用 dsh 的真實 ToolRegistry + pre-execute waterfall 餵假工具，驗證門禁是真的擋住（工具 body 沒被呼叫）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineTool, type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { boot, makeTempDir, type Boot } from './helpers.ts'
import { jsonRender, openObject } from '../src/shared/tool-helpers.ts'
import { getArkToolDeclaration, registerArkTool, type ArkToolTier } from '../src/shared/tool-helpers.ts'
import type * as Ts from 'typescript'
import {
  APPROVER_WHITELIST, MedicineLedger, STONE_ALLOWANCE, dayKey, detectSensitiveArgs, detectSpend, isSensitiveTool,
} from '../src/ark-guard/limits.ts'
import { buildTransfer, diagnose, type GuardSnapshot } from '../src/ark-guard/transfer.ts'
import {
  STILLNESS_BYTES_DELTA_RATIO_MAX, STILLNESS_LUMA_DELTA_MAX, STILLNESS_STDDEV_DELTA_MAX, isScreenStill, statsOf,
} from '../src/ark-guard/stillness.ts'
import { CollectingNotifier } from '../src/ark-guard/notify.ts'
import { argsDigest, stableJson } from '../src/ark-guard/audit.ts'

const ARMED = { armed: true, approver: 'local-human', watchdogIntervalMs: 0 }
const TZ = 'Asia/Hong_Kong'

function fakeTool(name: string, body: (args: Record<string, unknown>) => Promise<unknown>) {
  return defineTool({
    name,
    description: `測試用假工具（${name}）：只被用來驗證 guard 是否擋得住`,
    parameters: {},
    output: { schema: openObject, render: jsonRender },
    async execute(args) { return (await body(args as Record<string, unknown>)) as never },
  })
}

async function withFake(
  b: Boot,
  name: string,
  body: (args: Record<string, unknown>) => Promise<unknown>,
  opts: { declare?: boolean; tier?: ArkToolTier; extra?: Record<string, unknown> } = {},
): Promise<() => void> {
  // 預設先宣告（action tier）；要測試「未宣告」就傳 declare:false，要測 query/configure/approval 就指定 tier。
  if (opts.declare !== false) {
    b.ctx.ark.declareTools([{ name, source: 'test', tier: opts.tier ?? 'action', ...(opts.extra ?? {}) }] as never)
  }
  return b.ctx.tools.register(fakeTool(name, body))
}

function bypassOf(dataDir: string): any[] {
  const dir = join(dataDir, 'guard')
  if (!existsSync(dir)) return []
  const lines: any[] = []
  for (const f of readdirSync(dir).filter(n => n.startsWith('bypass-'))) {
    for (const line of readFileSync(join(dir, f), 'utf8').trim().split('\n')) if (line) lines.push(JSON.parse(line))
  }
  return lines
}

// 單一入口掃描：用 TypeScript AST 找所有 callee 為 *.tools.register 的呼叫（AST 天生忽略註解/字串）。
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src')
const REGISTER_TOOL_FILE = join(SRC, 'shared', 'tool-helpers.ts')

function loadTypescript(): typeof Ts {
  return createRequire(import.meta.url)('typescript') as typeof Ts
}

function walkTs(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) walkTs(p, out)
    else if (entry.name.endsWith('.ts')) out.push(p)
  }
  return out
}

function directRegistrationHits(): { file: string; line: number }[] {
  const ts = loadTypescript()
  const hits: { file: string; line: number }[] = []
  for (const file of walkTs(SRC)) {
    const source = readFileSync(file, 'utf8')
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const visit = (node: Ts.Node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(sf)
        if (/\.tools\.register$/.test(callee)) {
          hits.push({ file, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 })
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return hits
}

function failureMessage(r: ToolExecutionResult): string {
  return r.isError ? r.error.message : ''
}

function notificationsOf(dataDir: string): any[] {
  const dir = join(dataDir, 'guard')
  if (!existsSync(dir)) return []
  const lines: any[] = []
  for (const f of readdirSync(dir).filter(n => n.startsWith('notifications-'))) {
    for (const line of readFileSync(join(dir, f), 'utf8').trim().split('\n')) if (line) lines.push(JSON.parse(line))
  }
  return lines
}

function approvalsOf(dataDir: string): any[] {
  const dir = join(dataDir, 'guard')
  if (!existsSync(dir)) return []
  const lines: any[] = []
  for (const f of readdirSync(dir).filter(n => n.startsWith('approvals-'))) {
    for (const line of readFileSync(join(dir, f), 'utf8').trim().split('\n')) if (line) lines.push(JSON.parse(line))
  }
  return lines
}

function startupOf(dataDir: string): any[] {
  const file = join(dataDir, 'guard', 'startup.jsonl')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l))
}

// ---------------- 資源上限 ----------------

test('guard 資源上限：碎石恆 0——物件鍵、巢狀設定、argv 陣列三種寫法都抓得到，並真的擋掉', async () => {
  assert.equal(STONE_ALLOWANCE, 0)
  assert.equal(detectSpend({ stage: '1-7', stone: 2 }).stone, 2)
  assert.equal(detectSpend({ stone: 0 }).stone, 0)
  assert.equal(detectSpend({ maa_args: { fight: { stone: 1 } } }).stone, 1)
  assert.equal(detectSpend({ maa_args: ['fight', '1-7', '--stone', '1'] }).stone, 1)
  assert.equal(detectSpend({ stage: '1-7' }).stone, 0)

  const b = await boot({ runtime: 'unset', guard: ARMED })
  let calls = 0
  await withFake(b, 'maa_fake_action', async () => { calls++; return { ok: true } })
  const r = await b.call('maa_fake_action', { stage: '1-7', stone: 1 })
  assert.equal(r.isError, true)
  assert.match(failureMessage(r), /\[ark-guard:stone\]/)
  assert.match(failureMessage(r), /碎石恆 0/)
  assert.equal(calls, 0, '碎石請求必須在 pre-execute 就被擋掉，工具 body 不得執行')
  const events = notificationsOf(b.dataDir).filter(e => e.code === 'stone_forbidden')
  assert.equal(events.length, 1)
  assert.equal(events[0].severity, 'critical')
  await b.dispose()
})

test('guard 資源上限：理智藥超過每日上限即拒，帳本跨重啟仍以當日累計', async () => {
  const day = dayKey(new Date(), TZ)
  const dataDir = makeTempDir('ark-data-medicine-')
  const b1 = await boot({ runtime: 'unset', dataDir, guard: { ...ARMED, medicineDailyLimit: 2 } })
  let calls = 0
  await withFake(b1, 'maa_fake_action', async () => { calls++; return { ok: true } })
  const ok = await b1.call('maa_fake_action', { stage: 'CE-5', medicine: 2 })
  assert.equal(ok.isError, false, JSON.stringify(ok))
  const over = await b1.call('maa_fake_action', { stage: 'CE-5', medicine: 1 })
  assert.equal(over.isError, true)
  assert.match(failureMessage(over), /\[ark-guard:medicine-limit\]/)
  assert.match(failureMessage(over), /每日上限 2 支/)
  assert.equal(calls, 1, '超過上限的那次不得真的去用藥')
  const summary = b1.ctx.arkGuard.summary() as any
  assert.equal(summary.limits.medicine.day_key, day)
  assert.equal(summary.limits.medicine.used_today, 2)
  assert.equal(summary.limits.medicine.remaining, 0)
  await b1.dispose()

  const b2 = await boot({ runtime: 'unset', dataDir, guard: { ...ARMED, medicineDailyLimit: 2 } })
  const restored = (b2.ctx.arkGuard.summary() as any).limits.medicine.used_today
  assert.equal(restored, 2, '重啟後當日用量必須還在（帳本落盤）')
  await withFake(b2, 'maa_fake_action', async () => ({ ok: true }))
  const again = await b2.call('maa_fake_action', { medicine: 1 })
  assert.equal(again.isError, true)
  assert.match(failureMessage(again), /medicine-limit/)
  await b2.dispose()
})

test('guard 資源上限：帳本記不到（路徑不可寫）就拋錯，不靜默放行', () => {
  const dir = makeTempDir('ark-ledger-')
  const blocker = join(dir, 'not-a-dir')
  writeFileSync(blocker, 'x')
  const ledger = new MedicineLedger(join(blocker, 'ledger.json'))
  assert.equal(ledger.used('2026-11-23'), 0)
  assert.throws(() => ledger.commit('2026-11-23', 1), '記不到帳就不准用藥')
})

test('guard 資源上限：帳本寫不進去就鎖死用藥（記不到帳不准用，不是只記 log）', async () => {
  const dataDir = makeTempDir('ark-data-')
  writeFileSync(join(dataDir, 'guard'), '我是檔案，不是目錄')   // 讓 guard 目錄建不起來
  const b = await boot({ runtime: 'unset', dataDir, guard: { ...ARMED, medicineDailyLimit: 5 } })
  let calls = 0
  await withFake(b, 'maa_fake_action', async () => { calls++; return { ok: true } })
  const first = await b.call('maa_fake_action', { medicine: 1 })
  assert.equal(first.isError, false, '第一次呼叫本身的用藥請求仍由上限把關')
  assert.equal((b.ctx.arkGuard.summary() as any).limits.medicine.ledger_ok, false)
  const second = await b.call('maa_fake_action', { medicine: 1 })
  assert.equal(second.isError, true)
  assert.match(failureMessage(second), /\[ark-guard:medicine-ledger\]/)
  assert.equal(calls, 1, '帳本壞掉後不得再放行用藥')
  await b.dispose()
})

// ---------------- 權限門禁 ----------------

test('guard 門禁：未武裝時執行類工具一律 deny，capabilities 仍是 query_only', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  let calls = 0
  await withFake(b, 'maa_fake_action', async () => { calls++; return { ok: true } })
  const r = await b.call('maa_fake_action', { stage: '1-7' })
  assert.equal(r.isError, true)
  assert.match(failureMessage(r), /\[ark-guard:not-armed\]/)
  assert.equal(calls, 0)

  const status = (await b.call('ark_status')).value as any
  assert.equal(status.guard_loaded, true)
  assert.equal(status.guard.armed, false)
  assert.equal(status.capabilities, 'query_only')
  assert.equal(status.modules['ark-guard'].implemented, true)
  assert.equal(status.guard.limits.stone_allowance, 0)
  await b.dispose()
})

test('guard 門禁：需批准的動作在 tools/pre-execute 回 ask；沒有 approval 服務時 fail-closed', async () => {
  const b = await boot({ runtime: 'unset', guard: ARMED })
  let calls = 0
  await withFake(b, 'maa_recruit_expedite', async () => { calls++; return { ok: true } })
  await withFake(b, 'maa_recruit_high_star', async () => { calls++; return { ok: true } })

  const r = await b.call('maa_recruit_expedite', { count: 1 })
  assert.equal(r.isError, true)
  assert.match(failureMessage(r), /\[ark-guard:approval\]/)
  assert.match(failureMessage(r), /需要人批准/)
  assert.equal(calls, 0, '沒批准就不准真的去呼叫')

  // 直接驅動 dsh 的 pre-execute waterfall：決策必須是 ask（批准交給 dsh approval 服務）
  const exec = (callId: string, name: string, args: unknown) => ({
    callId, rootCallId: callId, token: callId, name, arguments: args, signal: new AbortController().signal,
  }) as never
  const decision = await b.ctx.waterfall('tools/pre-execute', exec('c-ask', 'maa_recruit_high_star', { tag: '6' }), async () => ({ kind: 'allow' as const }))
  assert.equal(decision.kind, 'ask')
  assert.match((decision as { reason?: string }).reason ?? '', /需要人批准/)

  // 參數層的敏感訊號也要抓（工具名不敏感、但 args 要加急）
  assert.equal(isSensitiveTool('maa_recruit', []), false)
  assert.match(detectSensitiveArgs({ expedite: true }) ?? '', /加急/)
  assert.match(detectSensitiveArgs({ tag: '6' }) ?? '', /高星標籤/)
  await b.dispose()
})

test('guard 門禁：批准記錄落盤（動作 / 誰批准 / 什麼時間），未批准記 denied', async () => {
  const b = await boot({ runtime: 'unset', guard: ARMED })
  await withFake(b, 'maa_recruit_expedite', async () => ({ ok: true }))
  const denied = await b.call('maa_recruit_expedite', { count: 1 })
  assert.equal(denied.isError, true)

  // 模擬 dsh 批准後真的派發：pre-execute(ask) → tools/execute → tools/post-execute
  const exec = (callId: string) => ({
    callId, rootCallId: callId, token: callId, name: 'maa_recruit_expedite', arguments: { count: 1 },
    signal: new AbortController().signal,
  }) as never
  const decision = await b.ctx.waterfall('tools/pre-execute', exec('c-grant'), async () => ({ kind: 'allow' as const }))
  assert.equal(decision.kind, 'ask')
  await b.ctx.waterfall('tools/execute', exec('c-grant'), async () => ({ isError: false, value: {}, content: [] }) as never)
  await b.ctx.waterfall('tools/post-execute', exec('c-grant'), { isError: false, value: {}, content: [] } as never, async () => ({ kind: 'accept' as const }))

  const lines = approvalsOf(b.dataDir)
  const granted = lines.find(l => l.event === 'granted' && l.call_id === 'c-grant')
  assert.ok(granted, `找不到 granted 記錄：${JSON.stringify(lines)}`)
  assert.equal(granted.action, 'maa_recruit_expedite')
  assert.equal(granted.approved_by, 'local-human')
  assert.match(granted.approval_source, /dsh approval/)
  assert.ok(!Number.isNaN(Date.parse(granted.ts)), 'ts 必須是可解析的時間')
  assert.equal(granted.args_digest, argsDigest({ count: 1 }))

  const rejected = lines.find(l => l.event === 'denied')
  assert.ok(rejected, '未批准的呼叫必須留下 denied 記錄')
  assert.equal(rejected.approved_by, 'none')
  assert.match(rejected.reason, /需要人批准/)
  assert.equal(lines.filter(l => l.event === 'requested').length >= 2, true)
  await b.dispose()
})

// ---------------- 熔斷 ----------------

test('guard 熔斷：同一關連續失敗達門檻 → 停手，訊息可直接轉述（停在哪/缺什麼/要人）', async () => {
  const b = await boot({ runtime: 'win32', guard: ARMED })
  const collecting = new CollectingNotifier()
  b.ctx.arkGuard.setNotifier(collecting)
  b.ctx.arkGuard.observeDevice({ active_backend: 'win32', connected: false, error: '找不到標題為「明日方舟」的遊戲視窗（遊戲需先手動啟動）' })
  let calls = 0
  await withFake(b, 'maa_fake_action', async () => { calls++; throw new Error('作戰失敗（漏怪 3 隻）') })

  for (let i = 0; i < 3; i++) {
    const r = await b.call('maa_fake_action', { stage: '1-7' })
    assert.equal(r.isError, true)
  }
  assert.equal(b.ctx.arkGuard.breaker.isOpen, true)

  const blocked = await b.call('maa_fake_action', { stage: '1-7' })
  assert.equal(blocked.isError, true)
  const message = failureMessage(blocked)
  assert.match(message, /\[ark-guard:circuit-open\]/)
  assert.match(message, /停在「1-7」（步驟：執行失敗）/)
  assert.match(message, /同一關連續失敗 3 次（門檻 3 次）/)
  assert.match(message, /缺 遊戲視窗/)
  assert.match(message, /需要人介入/)
  assert.equal(calls, 3, '熔斷後不得再自動重試')

  const trips = collecting.events.filter(e => e.type === 'breaker_tripped')
  assert.equal(trips.length, 1)
  assert.equal(trips[0]!.code, 'circuit_open:stage_failure')
  assert.equal(trips[0]!.severity, 'critical')
  assert.equal(trips[0]!.requires_human, true)
  assert.equal(trips[0]!.stage, '1-7')
  assert.match(trips[0]!.missing.join('、'), /遊戲視窗/)
  await b.dispose()
})

test('guard 熔斷：連續異常畫面（全黑/單色/尺寸不對）達門檻 → 停手', async () => {
  const b = await boot({ runtime: 'win32', guard: ARMED })
  const collecting = new CollectingNotifier()
  b.ctx.arkGuard.setNotifier(collecting)
  b.ctx.arkGuard.observeDevice({ active_backend: 'win32', connected: false, error: '找不到標題為「明日方舟」的遊戲視窗' })
  const g = b.ctx.arkGuard
  assert.equal(await g.recordScreen({ valid: false, reason: '畫面全黑' }, '1-7'), null)
  assert.equal(await g.recordScreen({ valid: false, reason: '畫面為單一顏色' }, '1-7'), null)
  const trip = await g.recordScreen({ valid: false, reason: '解析度過低 640x360（需 ≥ 1280x720）' }, '1-7')
  assert.ok(trip)
  assert.equal(trip.code, 'abnormal_screen')
  const transfer = g.transfer(trip)!
  assert.match(transfer.message, /停在「1-7」（步驟：截圖檢查）/)
  assert.match(transfer.message, /連續 3 張異常畫面/)
  assert.match(transfer.message, /最後一張：解析度過低/)
  assert.match(transfer.message, /需要人介入/)
  assert.equal(transfer.requires_human, true)
  assert.equal(collecting.events.filter(e => e.type === 'breaker_tripped').length, 1)
  await b.dispose()
})

test('guard 熔斷：卡住逾時 → 停手並停止執行', async () => {
  const b = await boot({ runtime: 'unset', guard: { ...ARMED, stallTimeoutMs: 1000 } })
  const g = b.ctx.arkGuard
  g.beginOperation('1-7')
  assert.equal(await g.tick(Date.now() + 500), null, '還沒超時不得誤判卡住')
  const trip = await g.tick(Date.now() + 2000)
  assert.ok(trip)
  assert.equal(trip.code, 'stall')
  assert.equal(trip.stage, '1-7')
  assert.match(g.transfer(trip)!.message, /卡住 \d+ 秒沒有進展/)
  await withFake(b, 'maa_fake_action', async () => ({ ok: true }))
  const blocked = await b.call('maa_fake_action', { stage: '1-7' })
  assert.equal(blocked.isError, true)
  assert.match(failureMessage(blocked), /\[ark-guard:circuit-open\]/)
  await b.dispose()
})

test('guard 熔斷：同一關重試超過上限 → 不再自動重試', async () => {
  const b = await boot({ runtime: 'unset', guard: { ...ARMED, maxAttemptsPerStage: 2, maxConsecutiveFailures: 99 } })
  let calls = 0
  await withFake(b, 'maa_fake_action', async () => { calls++; throw new Error('失敗') })
  assert.equal((await b.call('maa_fake_action', { stage: '2-3' })).isError, true)
  assert.equal((await b.call('maa_fake_action', { stage: '2-3' })).isError, true)
  assert.equal(b.ctx.arkGuard.breaker.isOpen, false)
  const blocked = await b.call('maa_fake_action', { stage: '2-3' })
  assert.equal(blocked.isError, true)
  assert.match(failureMessage(blocked), /不再自動重試/)
  assert.match(failureMessage(blocked), /已自動嘗試 2 次（上限 2 次）/)
  assert.equal(calls, 2)
  await b.dispose()
})

test('guard 熔斷：一次成功會清零連續失敗計數（不誤殺）', async () => {
  const b = await boot({ runtime: 'unset', guard: ARMED })
  let mode: 'fail' | 'ok' = 'fail'
  await withFake(b, 'maa_fake_action', async () => {
    if (mode === 'fail') throw new Error('失敗')
    return { ok: true }
  })
  await b.call('maa_fake_action', { stage: '3-4' })
  await b.call('maa_fake_action', { stage: '3-4' })
  assert.equal(b.ctx.arkGuard.breaker.isOpen, false)
  mode = 'ok'
  assert.equal((await b.call('maa_fake_action', { stage: '3-4' })).isError, false)
  assert.deepEqual(b.ctx.arkGuard.breaker.counters.consecutive_failures, 0)
  mode = 'fail'
  await b.call('maa_fake_action', { stage: '3-4' })
  await b.call('maa_fake_action', { stage: '3-4' })
  assert.equal(b.ctx.arkGuard.breaker.isOpen, false)
  await b.call('maa_fake_action', { stage: '3-4' })
  assert.equal(b.ctx.arkGuard.breaker.isOpen, true)
  await b.dispose()
})

// ---------------- 通知 / 取圖基準 / 不越界 ----------------

test('guard 通知：上限觸發時產生結構化事件並落 JSONL（不發任何網路通知）', async () => {
  const b = await boot({ runtime: 'unset', guard: { ...ARMED, medicineDailyLimit: 0 } })
  await withFake(b, 'maa_fake_action', async () => ({ ok: true }))
  const r = await b.call('maa_fake_action', { medicine: 1 })
  assert.equal(r.isError, true)
  const events = notificationsOf(b.dataDir).filter(e => e.type === 'limit_blocked')
  assert.equal(events.length, 1)
  assert.equal(events[0].code, 'medicine_limit')
  assert.equal(events[0].severity, 'critical')
  assert.equal(events[0].requires_human, true)
  assert.match(events[0].message, /理智藥/)
  assert.ok(!Number.isNaN(Date.parse(events[0].ts)))
  assert.ok(events[0].id)
  await b.dispose()
})

test('guard 取圖基準：luma/stddev 差 ≤0.1 且檔案大小差 <0.5% 才算靜止（來源：阿米婭 2026-11-22 實測）', () => {
  assert.equal(STILLNESS_LUMA_DELTA_MAX, 0.1)
  assert.equal(STILLNESS_STDDEV_DELTA_MAX, 0.1)
  assert.equal(STILLNESS_BYTES_DELTA_RATIO_MAX, 0.005)

  const a = { mean_luma: 100, luma_stddev: 40, bytes: 100000 }
  assert.equal(isScreenStill(a, { mean_luma: 100.1, luma_stddev: 40, bytes: 100000 }).still, true, '差 0.1 仍算靜止')
  assert.equal(isScreenStill(a, { mean_luma: 100.11, luma_stddev: 40, bytes: 100000 }).still, false, '差 0.11 不算靜止')
  assert.equal(isScreenStill(a, { mean_luma: 100, luma_stddev: 40.1, bytes: 100000 }).still, true)
  assert.equal(isScreenStill(a, { mean_luma: 100, luma_stddev: 40.2, bytes: 100000 }).still, false)
  assert.equal(isScreenStill(a, { mean_luma: 100, luma_stddev: 40, bytes: 100400 }).still, true, '0.4% < 0.5%')
  assert.equal(isScreenStill(a, { mean_luma: 100, luma_stddev: 40, bytes: 100500 }).still, false, '剛好 0.5% 不算靜止')
  assert.equal(isScreenStill(a, { mean_luma: 100, luma_stddev: 40, bytes: 99500 }).still, false)
  assert.equal(isScreenStill(a, { mean_luma: 100, luma_stddev: 40, bytes: 99999 }).still, true)

  assert.equal(statsOf({ mean_luma: null, luma_stddev: null }, 1000), null, '解不開的圖不給統計值，不猜')
})

test('guard 無法自我武裝：工具面只有查詢/設定/執行/批准四類，沒有任何 arm/unarm/enable/disable 類工具', async () => {
  const b = await boot({ runtime: 'unset', guard: ARMED })
  const names = b.ctx.tools.schemas().map(s => s.name).sort()
  assert.deepEqual(names, ['ark_auto_copilot', 'ark_auto_daily', 'ark_auto_fight', 'ark_auto_startup', 'ark_auto_status', 'ark_auto_stop', 'ark_auto_task', 'ark_configure', 'ark_list_stages', 'ark_next_stage', 'ark_record_stage', 'ark_screenshot', 'ark_status', 'box_find_substitute', 'box_import', 'box_query', 'copilot_diagnose', 'copilot_dry_run', 'copilot_preflight', 'copilot_validate', 'device_swipe', 'device_tap', 'guide_box_build', 'guide_fetch_bili', 'guide_import', 'guide_search', 'guide_search_remote', 'maa_copilot', 'maa_fight', 'maa_probe', 'maa_startup'])
  assert.deepEqual(names.filter(n => /guard|arm|unarm|enable|disable|approv|grant/i.test(n)), [], '不得有武裝／授權類工具')

  // 就算模型硬叫這些名字，也只會得到「未知工具」，不會有任何武裝效果
  for (const n of ['ark_guard_arm', 'ark_arm', 'ark_unarm', 'ark_guard_enable', 'device_disable', 'maa_grant', 'ark_approve']) {
    const r = await b.call(n)
    assert.equal(r.isError, true, `${n} 不該存在`)
  }
  assert.equal(b.ctx.arkGuard.armed, true, '假工具呼叫不得改變 armed')
  await b.dispose()
})

test('guard 無法自我武裝：armed 只由設定檔決定，沒有執行期 API 或事件能改（含偽造 tools/execute）', async () => {
  const b = await boot({ runtime: 'unset', guard: { watchdogIntervalMs: 0 } })
  const g = b.ctx.arkGuard
  assert.equal(g.armed, false)

  // armed 必須是唯讀 getter（沒有 setter）
  const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(g), 'armed')
  assert.ok(desc?.get, 'armed 應該是 getter')
  assert.equal(desc?.set, undefined, 'armed 不得有 setter')

  // 服務上不得有 arm/unarm/enable/disable/grant/approve 之類的方法
  const methods: string[] = []
  for (let p = Object.getPrototypeOf(g); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) methods.push(...Object.getOwnPropertyNames(p))
  assert.deepEqual(methods.filter(n => /^(arm|unarm|setArmed|setApprover|enable|disable|grant|approve|forceArm)$/i.test(n)), [])

  // 偽造 tools/execute（假裝有一個武裝工具被派發）也不會改 armed
  const forged = (callId: string, name: string) => ({
    callId, rootCallId: callId, token: callId, name, arguments: {}, signal: new AbortController().signal,
  }) as never
  await b.ctx.waterfall('tools/execute', forged('forge-1', 'ark_guard_arm'), async () => ({ isError: false, value: {}, content: [] }) as never)
  assert.equal(g.armed, false)

  // 偽造 pre-execute 也一樣：ark_guard_arm 未宣告被擋下，不會變成武裝後門
  const decision = await b.ctx.waterfall('tools/pre-execute', forged('forge-2', 'ark_guard_arm'), async () => ({ kind: 'allow' as const }))
  assert.equal(decision.kind, 'deny')
  assert.match((decision as { reason?: string }).reason ?? '', /漏宣告|未宣告/)
  assert.equal(g.armed, false)
  await b.dispose()

  // 反向控制：只有設定檔寫對（armed=true + 白名單 approver）才真的武裝
  const armed = await boot({ runtime: 'unset', guard: ARMED })
  assert.equal(armed.ctx.arkGuard.armed, true)
  assert.equal(armed.ctx.arkGuard.capabilities, 'guarded')
  await armed.dispose()
})

test('guard 無法自我武裝：approver 非白名單（bot id／任意字串／空白／大小寫不同）時 armed 一律 false', async () => {
  assert.deepEqual(APPROVER_WHITELIST, ['local-human'], '白名單只能是主人本人')
  for (const approver of ['ark-bot', 'bot:local', 'someone-else', '', '   ', 'LOCAL-HUMAN']) {
    const b = await boot({ runtime: 'unset', guard: { armed: true, approver, watchdogIntervalMs: 0 } })
    assert.equal(b.ctx.arkGuard.armed, false, `approver=${JSON.stringify(approver)} 不得武裝`)
    assert.equal(b.ctx.arkGuard.capabilities, 'query_only')
    await b.dispose()
  }
  const ok = await boot({ runtime: 'unset', guard: { armed: true, approver: 'local-human', watchdogIntervalMs: 0 } })
  assert.equal(ok.ctx.arkGuard.armed, true, '白名單內的 approver 才能武裝')
  await ok.dispose()
})

test('guard 武裝啟動留痕：armed=true 寫 startup 稽核（時間／approver／config 摘要／指紋）、摘要亮出指紋、發高優先通知', async () => {
  const b = await boot({ runtime: 'unset', guard: ARMED })
  const startups = startupOf(b.dataDir)
  assert.equal(startups.length, 1, '每次 boot 恰好一行啟動留痕')
  const rec = startups[0]!
  assert.equal(rec.event, 'guard_startup')
  assert.equal(rec.armed_requested, true)
  assert.equal(rec.armed_effective, true)
  assert.equal(rec.approver, 'local-human')
  assert.equal(rec.approver_authorized, true)
  assert.equal(rec.config.armed, true)
  assert.equal(rec.config.medicineDailyLimit, 0)
  assert.match(rec.config_fingerprint, /^[0-9a-f]{64}$/, '要留 sha256 指紋')
  assert.ok(!Number.isNaN(Date.parse(rec.ts)), '要留時間')
  assert.ok(rec.boot_id, '要留 boot id')

  const summary = (await b.call('ark_status')).value as any
  assert.equal(summary.capabilities, 'guarded')
  assert.equal(summary.guard.armed, true)
  assert.equal(summary.guard.armed_requested, true)
  assert.equal(summary.guard.approver_authorized, true)
  assert.equal(summary.guard.config_fingerprint, rec.config_fingerprint, 'ark_status 要亮出同一組指紋')

  const armedEvents = notificationsOf(b.dataDir).filter(e => e.type === 'guard_armed')
  assert.equal(armedEvents.length, 1)
  assert.equal(armedEvents[0].severity, 'critical')
  assert.equal(armedEvents[0].code, 'guard_armed')
  assert.match(armedEvents[0].message, /local-human/)
  assert.ok(armedEvents[0].message.includes(rec.config_fingerprint), '通知要帶指紋')
  assert.ok(!Number.isNaN(Date.parse(armedEvents[0].ts)))
  await b.dispose()
})

test('guard 武裝啟動留痕：armed=false 不寫武裝噪音（仍留一行啟動指紋）', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  const rec = startupOf(b.dataDir)[0]!
  assert.equal(rec.armed_requested, false)
  assert.equal(rec.armed_effective, false)
  assert.match(rec.config_fingerprint, /^[0-9a-f]{64}$/)
  const noise = notificationsOf(b.dataDir).filter(e => e.type === 'guard_armed' || e.type === 'guard_arm_rejected')
  assert.deepEqual(noise, [], '未武裝時不得發武裝／拒絕通知')
  await b.dispose()
})

test('guard 武裝啟動留痕：armed=true 但 approver 不在白名單 → 不亮武裝、發 arm-rejected 通知', async () => {
  const b = await boot({ runtime: 'unset', guard: { armed: true, approver: 'ark-bot', watchdogIntervalMs: 0 } })
  const rec = startupOf(b.dataDir)[0]!
  assert.equal(rec.armed_requested, true)
  assert.equal(rec.armed_effective, false)
  assert.equal(rec.approver_authorized, false)
  assert.match(rec.config_fingerprint, /^[0-9a-f]{64}$/)

  const events = notificationsOf(b.dataDir)
  assert.equal(events.filter(e => e.type === 'guard_armed').length, 0, '未授權不得亮武裝')
  const rejected = events.filter(e => e.type === 'guard_arm_rejected')
  assert.equal(rejected.length, 1)
  assert.equal(rejected[0].requires_human, true)
  assert.match(rejected[0].message, /白名單/)

  const summary = (await b.call('ark_status')).value as any
  assert.equal(summary.capabilities, 'query_only')
  assert.equal(summary.guard.armed, false)
  assert.equal(summary.guard.armed_requested, true)
  assert.equal(summary.guard.approver_authorized, false)
  await b.dispose()
})

// ---------------- 宣告式門禁（P2 前置） ----------------

test('guard 宣告式門禁：所有由 ark 插件註冊的工具都必須出現在宣告表（漏宣告就紅）', async () => {
  const b = await boot({ runtime: 'unset' })
  // 建置期防線：registry 裡的 ark 工具集合，必須等於宣告表集合（少一個就紅）
  const registered = b.ctx.tools.schemas().map(s => s.name).sort()
  const declared = [...b.ctx.ark.toolDeclarations.keys()].sort()
  assert.deepEqual(declared, registered, '有工具註冊了卻沒宣告 → 宣告式門禁會漏掉它')
  assert.equal(registered.length, 31)

  // tier 契約：查詢類 query、設定類 configure（Phase B 後全部工具都只能是這兩種）
  const tiers = Object.fromEntries([...b.ctx.ark.toolDeclarations.values()].map(d => [d.name, d.tier]))
  assert.deepEqual(tiers, {
    ark_status: 'query',
    ark_configure: 'configure',
    ark_auto_status: 'query',
    ark_auto_daily: 'action',
    ark_auto_fight: 'action',
    ark_auto_copilot: 'action',
    ark_auto_startup: 'action',
    ark_auto_task: 'action',
    ark_auto_stop: 'configure',
    ark_record_stage: 'configure',
    ark_list_stages: 'query',
    ark_next_stage: 'query',
    ark_screenshot: 'query',
    maa_probe: 'query',
    guide_search: 'query',
    guide_box_build: 'action',
    guide_import: 'configure',
    box_import: 'configure',
    box_query: 'query',
    copilot_validate: 'query',
    copilot_dry_run: 'query',
    copilot_diagnose: 'query',
    copilot_preflight: 'query',
    guide_search_remote: 'query',
    guide_fetch_bili: 'query',
    box_find_substitute: 'query',
    maa_fight: 'action',
    maa_copilot: 'action',
    maa_startup: 'action',
    device_tap: 'approval',
    device_swipe: 'approval',
  })
  assert.deepEqual(getArkToolDeclaration('ark_configure'), { name: 'ark_configure', module: 'ark-core', tier: 'configure' })
  await b.dispose()
})

test('guard 宣告式門禁：未宣告的 ark 前綴工具一律 deny（武裝後也 deny）', async () => {
  const b = await boot({ runtime: 'unset', guard: ARMED })
  assert.equal(b.ctx.arkGuard.armed, true, '這條要在武裝狀態下驗')
  let calls = 0
  await withFake(b, 'maa_fake_action', async () => { calls++; return { ok: true } }, { declare: false })

  const r = await b.call('maa_fake_action', { stage: '1-7' })
  assert.equal(r.isError, true)
  assert.match(failureMessage(r), /\[ark-guard:undeclared\]/)
  assert.match(failureMessage(r), /未宣告|漏宣告/)
  assert.equal(calls, 0, '未宣告的 ark 工具不得被執行')
  await b.dispose()
})

test('guard 宣告式門禁：已宣告 readOnly=false 的工具，未武裝時 deny、武裝後可通過', async () => {
  // 宣告但不在 guard 唯讀白名單 → 一律視為非唯讀
  let calls = 0
  const unarmed = await boot({ runtime: 'unset', guard: { watchdogIntervalMs: 0 } })
  await withFake(unarmed, 'maa_fake_action', async () => { calls++; return { ok: true } })
  const denied = await unarmed.call('maa_fake_action', { stage: '1-7' })
  assert.equal(denied.isError, true)
  assert.match(failureMessage(denied), /\[ark-guard:not-armed\]/)
  assert.equal(calls, 0)
  await unarmed.dispose()

  const armed = await boot({ runtime: 'unset', guard: ARMED })
  await withFake(armed, 'maa_fake_action', async () => { calls++; return { ok: true } })
  const allowed = await armed.call('maa_fake_action', { stage: '1-7' })
  assert.equal(allowed.isError, false, JSON.stringify(allowed))
  assert.equal(calls, 1, '武裝後才放行')
  await armed.dispose()
})

test('guard 宣告式門禁：模組自稱 readOnly=true 但不在 guard 白名單 → 仍 deny', async () => {
  let calls = 0
  const unarmed = await boot({ runtime: 'unset', guard: { watchdogIntervalMs: 0 } })
  await withFake(unarmed, 'battle_scan', async () => { calls++; return { ok: true } }, { extra: { readOnly: true } })
  const denied = await unarmed.call('battle_scan', {})
  assert.equal(denied.isError, true, '自報唯讀不得放行')
  assert.match(failureMessage(denied), /\[ark-guard:not-armed\]/)
  assert.equal(calls, 0)
  const summary = (await unarmed.call('ark_status')).value as any
  assert.ok(summary.guard.declarations.read_only_claims_ignored >= 1, '自報 readOnly 要被記錄並忽略')
  assert.ok(!summary.guard.declarations.read_only_whitelist.includes('battle_scan'))
  await unarmed.dispose()
})

test('guard 宣告式門禁：query/configure 類免武裝直接放行，action/approval 未武裝一律 deny', async () => {
  const b = await boot({ runtime: 'unset', guard: { watchdogIntervalMs: 0 } })
  let calls = 0
  await withFake(b, 'ark_query_probe', async () => { calls++; return { ok: true } }, { tier: 'query' })
  await withFake(b, 'ark_config_probe', async () => { calls++; return { ok: true } }, { tier: 'configure' })
  await withFake(b, 'maa_action_probe', async () => { calls++; return { ok: true } }, { tier: 'action' })
  await withFake(b, 'maa_approval_probe', async () => { calls++; return { ok: true } }, { tier: 'approval' })

  assert.equal((await b.call('ark_query_probe', {})).isError, false, 'query 未武裝可呼叫')
  assert.equal((await b.call('ark_config_probe', {})).isError, false, 'configure 未武裝可呼叫')
  assert.match(failureMessage(await b.call('maa_action_probe', {})), /\[ark-guard:not-armed\]/)
  assert.match(failureMessage(await b.call('maa_approval_probe', {})), /\[ark-guard:not-armed\]/)
  assert.equal(calls, 2, '未武裝時只有 query/configure 會真的執行')

  // 真的內建工具：未武裝時 ark_configure 可用，但 capabilities 必須還是 query_only
  assert.equal((await b.call('ark_configure', {})).isError, false)
  const status = (await b.call('ark_status')).value as any
  assert.equal(status.capabilities, 'query_only')
  assert.equal(status.guard.armed, false)
  await b.dispose()

  // approval tier 在武裝後要回 ask（沒有 approval 服務 → fail-closed deny，理由帶 approval）
  const armed = await boot({ runtime: 'unset', guard: ARMED })
  await withFake(armed, 'maa_approval_probe', async () => ({ ok: true }), { tier: 'approval' })
  const asked = await armed.call('maa_approval_probe', {})
  assert.equal(asked.isError, true)
  assert.match(failureMessage(asked), /\[ark-guard:approval\]/)
  await armed.dispose()
})

test('guard 作用域：未宣告的非 ark 工具（read/write/pwsh 等）一律 allow', async () => {
  const b = await boot({ runtime: 'unset', guard: ARMED })
  let calls = 0
  for (const name of ['read', 'write', 'pwsh', 'bot_send_message']) {
    await withFake(b, name, async () => { calls++; return { ok: true } }, { declare: false })
    const r = await b.call(name, {})
    assert.equal(r.isError, false, `${name} 是域外工具，guard 不該碰`)
  }
  assert.equal(calls, 4)
  await b.dispose()
})

test('guard 逃生門降級：guard.enabled=false 或 ARK_GUARD_DISABLED=1 時只放行唯讀，其餘 ark 工具照樣 deny', async () => {
  let calls = 0
  const b = await boot({ runtime: 'unset', guard: { enabled: false, watchdogIntervalMs: 0 } })
  await withFake(b, 'maa_fake_action', async () => { calls++; return { ok: true } })
  const denied = await b.call('maa_fake_action', { stage: '1-7' })
  assert.equal(denied.isError, true, '逃生門只降級成唯讀，不得放行非唯讀 ark 工具')
  assert.match(failureMessage(denied), /\[ark-guard:bypass-readonly\]/)
  assert.equal(calls, 0)

  const status = await b.call('ark_status')
  assert.equal(status.isError, false, '唯讀工具在逃生門下照樣可用')
  let outside = 0
  await withFake(b, 'read', async () => { outside++; return { ok: true } }, { declare: false })
  assert.equal((await b.call('read', { path: 'x' })).isError, false, '域外工具照舊')
  assert.equal(outside, 1)

  const bypass = bypassOf(b.dataDir)
  assert.ok(bypass.some(r => r.event === 'guard_bypass_triggered' && r.actor === 'config:guard.enabled=false'), '觸發要留稽核')
  assert.ok(bypass.some(r => r.event === 'guard_bypassed' && r.tool === 'maa_fake_action' && r.decision === 'deny'))
  assert.ok(bypass.some(r => r.event === 'guard_bypassed' && r.tool === 'ark_status' && r.decision === 'allow'))
  const events = notificationsOf(b.dataDir).filter(e => e.type === 'guard_bypass')
  assert.equal(events.length, 1, '逃生門觸發要發一筆通知')
  assert.equal(events[0].severity, 'critical')
  assert.equal(events[0].requires_human, true)
  await b.dispose()

  // 環境變數版：連設定都改不動時的逃生門
  process.env.ARK_GUARD_DISABLED = '1'
  try {
    const eb = await boot({ runtime: 'unset', guard: { watchdogIntervalMs: 0 } })
    await withFake(eb, 'maa_fake_action', async () => { calls++; return { ok: true } })
    const envDenied = await eb.call('maa_fake_action', { stage: '1-7' })
    assert.equal(envDenied.isError, true)
    assert.match(failureMessage(envDenied), /bypass-readonly/)
    assert.ok(bypassOf(eb.dataDir).some(r => r.event === 'guard_bypass_triggered' && r.actor === 'env:ARK_GUARD_DISABLED=1'))
    assert.ok(notificationsOf(eb.dataDir).some(e => e.type === 'guard_bypass' && e.severity === 'critical'))
    await eb.dispose()
  } finally {
    delete process.env.ARK_GUARD_DISABLED
  }
})

test('guard 單一入口：src 底下除 tool-helpers.ts 外不得直接呼叫 ctx.tools.register', () => {
  const hits = directRegistrationHits()
  const offenders = hits.filter(h => resolve(h.file) !== resolve(REGISTER_TOOL_FILE))
  assert.deepEqual(offenders, [], `不允許直接註冊（請走 registerArkTool）：${JSON.stringify(offenders)}`)
  assert.ok(hits.some(h => resolve(h.file) === resolve(REGISTER_TOOL_FILE)), '白名單檔案必須真的有一個 tools.register 呼叫')
})

test('guard 單一入口：宣告與註冊不會出現半套狀態（先宣告後註冊，任一步失敗會拋錯）', () => {
  const order: string[] = []
  const declared = new Map<string, unknown>()
  const failingCtx = {
    ark: {
      declareTools: (decls: readonly { name: string }[]) => {
        order.push('declare')
        for (const d of decls) declared.set(d.name, d)
        return () => { declared.clear() }
      },
    },
    tools: {
      register: () => { order.push('register'); throw new Error('boom') },
    },
  }
  assert.throws(
    () => registerArkTool(failingCtx as never, { module: 'test', tier: 'action' }, { name: 'test_failing_tool' } as never),
    /註冊失敗/,
  )
  assert.deepEqual(order, ['declare', 'register'], '順序必須是先宣告、後註冊')
  assert.equal(declared.size, 0, '註冊失敗要把宣告撤掉，不留半套')
  assert.equal(getArkToolDeclaration('test_failing_tool'), undefined, '失敗時模組級宣告表也不得留殘留')

  // 正常路徑：先宣告、後註冊；disposer 一起清掉
  const okDeclared = new Map<string, unknown>()
  const okTools = new Map<string, unknown>()
  const healthyCtx = {
    ark: {
      declareTools: (decls: readonly { name: string }[]) => {
        for (const d of decls) okDeclared.set(d.name, d)
        return () => { okDeclared.clear() }
      },
    },
    tools: {
      register: () => { okTools.set('test_ok_tool', true); return () => { okTools.clear() } },
    },
  }
  const dispose = registerArkTool(healthyCtx as never, { module: 'test', tier: 'query' }, { name: 'test_ok_tool' } as never)
  assert.equal(okDeclared.size, 1)
  assert.equal(okTools.size, 1)
  assert.deepEqual(getArkToolDeclaration('test_ok_tool'), { name: 'test_ok_tool', module: 'test', tier: 'query' })
  dispose()
  assert.equal(okDeclared.size, 0)
  assert.equal(okTools.size, 0)
  assert.equal(getArkToolDeclaration('test_ok_tool'), undefined)
})

// ---------------- 熔斷訊息 / 診斷 ----------------

test('guard 診斷：缺視窗 / 缺裝置 / 缺 MAA / 缺設定與需人工介入都會寫進熔斷訊息', () => {
  const windowMissing: GuardSnapshot = {
    settings: { runtime: 'win32', server: 'tw' },
    device: { active_backend: 'win32', connected: false, error: '找不到標題為「明日方舟」的遊戲視窗（遊戲需先手動啟動）' },
    maa: { found: true, core_ready: true },
  }
  const d1 = diagnose(windowMissing)
  assert.deepEqual(d1.missing, ['window'])
  assert.deepEqual(d1.missing_labels, ['遊戲視窗'])

  const allMissing: GuardSnapshot = {
    settings: { runtime: 'unset', server: 'unset' },
    device: { active_backend: null, connected: false, error: '未設定遊戲運行方式（ark-core.runtime）' },
    maa: { found: false, core_ready: false },
  }
  const d2 = diagnose(allMissing)
  assert.deepEqual(d2.missing, ['settings', 'device', 'maa'])

  const unprobed: GuardSnapshot = { settings: { runtime: 'win32', server: 'tw' }, device: null, maa: null }
  assert.deepEqual(diagnose(unprobed).unprobed, ['device', 'maa'])

  const summary = buildTransfer({
    code: 'stage_failure', stage: '1-7', step: '第 3 次嘗試', at: new Date().toISOString(),
    attempts: 3, consecutive: 3, limit: 3, idle_ms: null, last_reason: null,
  }, windowMissing)
  assert.equal(summary.stage, '1-7')
  assert.equal(summary.requires_human, true)
  assert.match(summary.message, /^停在「1-7」（步驟：第 3 次嘗試）：/)
  assert.match(summary.message, /同一關連續失敗 3 次（門檻 3 次）/)
  assert.match(summary.message, /缺 遊戲視窗/)
  assert.match(summary.message, /需要人介入：請手動把遊戲視窗開好/)
})

// ---------------- 常數 / 摘要 ----------------

test('guard 設定與摘要：預設不武裝、碎石欄位為 0、時區帳本可讀', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  const summary = b.ctx.arkGuard.summary() as any
  assert.equal(summary.armed, false)
  assert.equal(summary.capabilities, 'query_only')
  assert.equal(summary.limits.stone_allowance, 0)
  assert.equal(summary.limits.medicine.daily_limit, 0)
  assert.equal(summary.limits.medicine.timezone, TZ)
  // 宣告式門禁：免武裝工具（query/configure）由各自的插件宣告進 core 的宣告表
  const declared = summary.declarations.tools.map((t: any) => t.name).sort()
  assert.deepEqual(declared, ['ark_auto_copilot', 'ark_auto_daily', 'ark_auto_fight', 'ark_auto_startup', 'ark_auto_status', 'ark_auto_stop', 'ark_auto_task', 'ark_configure', 'ark_list_stages', 'ark_next_stage', 'ark_record_stage', 'ark_screenshot', 'ark_status', 'box_find_substitute', 'box_import', 'box_query', 'copilot_diagnose', 'copilot_dry_run', 'copilot_preflight', 'copilot_validate', 'device_swipe', 'device_tap', 'guide_box_build', 'guide_fetch_bili', 'guide_import', 'guide_search', 'guide_search_remote', 'maa_copilot', 'maa_fight', 'maa_probe', 'maa_startup'])
  assert.deepEqual(summary.declarations.read_only_whitelist, ['ark_status', 'ark_configure', 'ark_screenshot', 'maa_probe'])
  assert.equal(summary.declarations.count, 31)
  assert.equal(b.ctx.arkGuard.capabilities, 'query_only')
  assert.equal(stableJson({ b: 1, a: [2] }), '{"a":[2],"b":1}', '參數摘要的鍵要排序，跨次呼叫才穩定')
  await b.dispose()
})
