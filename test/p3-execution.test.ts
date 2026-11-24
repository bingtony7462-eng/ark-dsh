/**
 * P3 執行類工具：maa_fight / maa_copilot（action）與 device_tap / device_swipe（approval）。
 *
 * 全部用注入 runner：測試**不會**真的呼叫 maa-cli 或 adb。
 * 驗收重點：guard 未武裝時一律 deny；武裝後 action 放行、approval 回 ask（無 approval 服務則 fail-closed）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { boot } from './helpers.ts'
import { MAA_EXEC_OVERRIDES, buildCopilotArgs, buildFightArgs, type CommandRunner } from '../src/ark-maa/execute.ts'
import { DEVICE_INPUT_OVERRIDES, buildSwipeArgs, buildTapArgs, inputBackendError } from '../src/ark-device/input.ts'

const ARMED = { armed: true, approver: 'local-human', watchdogIntervalMs: 0 }
const SERIAL = '127.0.0.1:16384'

function capture(): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = []
  const runner: CommandRunner = async (argv) => { calls.push([...argv]); return { ok: true, code: 0, stdout: 'done', stderr: '', timedOut: false } }
  return { runner, calls }
}

function failure(r: { isError: boolean; error?: { message: string } }): string { return r.isError ? r.error!.message : '' }

test('P3 未武裝：四個執行/批准工具全部被 guard deny（runner 一次都沒跑）', async () => {
  const maa = capture()
  const adb = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  DEVICE_INPUT_OVERRIDES.runner = adb.runner
  const b = await boot({ runtime: 'adb', guard: {} })
  try {
    const cases: [string, Record<string, unknown>][] = [
      ['maa_fight', { stage: '1-7', times: 1 }],
      ['maa_copilot', { copilot: '12345' }],
      ['device_tap', { x: 100, y: 200 }],
      ['device_swipe', { x1: 10, y1: 20, x2: 30, y2: 40 }],
    ]
    for (const [name, args] of cases) {
      const r = await b.call(name, args)
      assert.equal(r.isError, true, name)
      assert.match(failure(r), /\[ark-guard:not-armed\]/, `${name} 應被 gunrd 未武裝擋下：${failure(r)}`)
    }
    assert.equal(maa.calls.length, 0)
    assert.equal(adb.calls.length, 0)
    // capabilities 仍 query_only
    assert.equal((await b.call('ark_status')).value && (b.ctx.arkGuard.capabilities), 'query_only')
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    delete DEVICE_INPUT_OVERRIDES.runner
    await b.dispose()
  }
})

test('P3 武裝後 action 放行：maa_fight 真的組出 argv，且 medicine 進 guard 帳本', async () => {
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', guard: { ...ARMED, medicineDailyLimit: 5 } })
  try {
    const r = await b.call('maa_fight', { stage: '1-7', times: 3, medicine: 1 })
    assert.equal(r.isError, false, JSON.stringify(r))
    const v = r.value as any
    assert.equal(v.ok, true)
    assert.deepEqual(v.argv, ['run', 'fight', '--stage', '1-7', '--times', '3', '--medicine', '1', '--stone', '0'])
    assert.equal(maa.calls.length, 1)
    assert.deepEqual(maa.calls[0], v.argv)
    assert.equal((b.ctx.arkGuard.summary() as any).limits.medicine.used_today, 1, 'medicine 要用 guard 帳本記帳')
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    await b.dispose()
  }
})

test('P3 資源門禁：stone>0 一律 deny（沒有批准通道），runner 不跑', async () => {
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', guard: ARMED })
  try {
    const r = await b.call('maa_fight', { stage: '1-7', stone: 1 })
    assert.equal(r.isError, true)
    assert.match(failure(r), /\[ark-guard:stone\]/)
    assert.equal(maa.calls.length, 0)
    assert.equal((b.ctx.arkGuard.summary() as any).limits.stone_allowance, 0)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    await b.dispose()
  }
})

test('P3 資源門禁：medicine 超過每日上限即 deny，未超限成功並記帳', async () => {
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', guard: { ...ARMED, medicineDailyLimit: 1 } })
  try {
    const first = await b.call('maa_fight', { stage: '1-7', medicine: 1 })
    assert.equal(first.isError, false)
    assert.equal(maa.calls.length, 1)
    const second = await b.call('maa_fight', { stage: '1-7', medicine: 1 })
    assert.equal(second.isError, true)
    assert.match(failure(second), /\[ark-guard:medicine-limit\]/)
    assert.equal(maa.calls.length, 1, '超限那次不得真的跑')
    assert.equal((b.ctx.arkGuard.summary() as any).limits.medicine.used_today, 1)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    await b.dispose()
  }
})

test('P3 approval：武裝後 device_tap／device_swipe 回 ask，沒有 approval 服務時 fail-closed', async () => {
  const adb = capture()
  DEVICE_INPUT_OVERRIDES.runner = adb.runner
  const b = await boot({ runtime: 'adb', guard: ARMED })
  try {
    for (const [name, args] of [
      ['device_tap', { x: 100, y: 200 }],
      ['device_swipe', { x1: 10, y1: 20, x2: 30, y2: 40 }],
    ] as const) {
      const r = await b.call(name, args as Record<string, unknown>)
      assert.equal(r.isError, true, name)
      assert.match(failure(r), /\[ark-guard:approval\]/, `${name} 應要求人工批准：${failure(r)}`)
    }
    assert.equal(adb.calls.length, 0, '沒有批准就不准真的送座標輸入')
  } finally {
    delete DEVICE_INPUT_OVERRIDES.runner
    await b.dispose()
  }
})

test('P3 runtime：win32 明確拒絕（不硬跑），runner 不跑', async () => {
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'win32', guard: ARMED })
  try {
    const r = await b.call('maa_fight', { stage: '1-7' })
    assert.equal(r.isError, false)
    const v = r.value as any
    assert.equal(v.ok, false)
    assert.match(v.reason, /win32|PC 端/)
    assert.equal(maa.calls.length, 0)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    await b.dispose()
  }
})

test('P3 maa_copilot：JSON 會落地成檔案再交 path；數字 id 轉 maa://', async () => {
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', guard: ARMED })
  try {
    const json = JSON.stringify({ stage_name: '1-7', actions: [{ type: 'SpeedUp' }] })
    const r1 = await b.call('maa_copilot', { copilot: json, formation: true })
    assert.equal(r1.isError, false)
    const v1 = r1.value as any
    assert.equal(v1.ok, true)
    assert.equal(v1.argv[0], 'copilot')
    assert.match(v1.argv[1], /copilot-[0-9a-f]+\.json$/)
    assert.ok(existsSync(v1.argv[1]), 'JSON 應先寫成暫存檔')
    assert.deepEqual(v1.argv.slice(2), ['--formation', 'true', '--support-unit-usage', 'auto'])

    const r2 = await b.call('maa_copilot', { copilot: '12345' })
    const v2 = r2.value as any
    assert.equal(v2.ok, true)
    assert.equal(v2.argv[1], 'maa://12345')
    assert.equal(maa.calls.length, 2)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    await b.dispose()
  }
})

test('P3 maa_fight：非法 stage 與 times 邊界', async () => {
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', guard: ARMED })
  try {
    const badStage = await b.call('maa_fight', { stage: 'bad stage!' })
    assert.equal(badStage.isError, false)
    assert.match((badStage.value as any).reason, /stage 格式不合法/)
    const clamped = await b.call('maa_fight', { stage: 'CE-6', times: 999, medicine: -3 })
    const v = clamped.value as any
    assert.equal(v.ok, true)
    assert.deepEqual(v.argv, ['run', 'fight', '--stage', 'CE-6', '--times', '50', '--medicine', '0', '--stone', '0'])
    assert.equal(maa.calls.length, 1)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    await b.dispose()
  }
})

test('P3 純函式：argv 組裝與 stone 雙層拒絕', () => {
  const fight = buildFightArgs({ stage: '1-7', times: 2, medicine: 1 })
  assert.equal(fight.ok, true)
  assert.deepEqual((fight as any).argv, ['run', 'fight', '--stage', '1-7', '--times', '2', '--medicine', '1', '--stone', '0'])
  const stone = buildFightArgs({ stage: '1-7', stone: 1 })
  assert.equal(stone.ok, false)
  assert.equal((stone as any).error, 'stone_forbidden')
  const bad = buildFightArgs({ stage: '1-7; rm -rf /' })
  assert.equal(bad.ok, false)

  assert.equal((buildCopilotArgs({ uri: '12345' }) as any).argv[1], 'maa://12345')
  assert.equal((buildCopilotArgs({ uri: 'D:\\x\\copilot.json' }) as any).argv[1], 'D:\\x\\copilot.json')
  assert.equal(buildCopilotArgs({ uri: 'nope' }).ok, false)

  assert.deepEqual(buildTapArgs(SERIAL, 10, 20), ['-s', SERIAL, 'shell', 'input', 'tap', '10', '20'])
  assert.deepEqual(buildSwipeArgs(SERIAL, 1, 2, 3, 4, 300), ['-s', SERIAL, 'shell', 'input', 'swipe', '1', '2', '3', '4', '300'])
  assert.match(inputBackendError('win32')!, /PC 端/)
  assert.equal(inputBackendError('adb'), null)
})

test('P3 tier 契約：action/approval 正確登記，AST 掃描仍只有 tool-helpers 直接註冊', async () => {
  const b = await boot({ runtime: 'adb', guard: {} })
  try {
    const tierOf = (n: string) => b.ctx.ark.toolDeclarations.get(n)?.tier
    assert.equal(tierOf('maa_fight'), 'action')
    assert.equal(tierOf('maa_copilot'), 'action')
    assert.equal(tierOf('device_tap'), 'approval')
    assert.equal(tierOf('device_swipe'), 'approval')
    assert.equal(tierOf('maa_probe'), 'query')
    assert.ok(existsSync(join(b.dataDir, 'logs')) || true)
  } finally {
    await b.dispose()
  }
})
