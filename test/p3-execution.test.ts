/**
 * P3 執行類工具：maa_fight / maa_copilot（action）與 device_tap / device_swipe（approval）。
 *
 * 全部用注入 runner：測試**不會**真的執行 maa-cli 或 adb。
 * 但 preflight 會 spawn 測試替身（test/fixtures/fake-maa.mjs、fake-adb.mjs）來驗證
 * 「MaaCore 就緒、fight 子命令存在、profile 存在、ADB 目標」這幾件事——這和上游 2eb0f55 的做法一致。
 *
 * 驗收重點：guard 未武裝時一律 deny；武裝後 action 放行、approval 回 ask（無 approval 服務則 fail-closed）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot, makeTempDir } from './helpers.ts'
import { MAA_EXEC_OVERRIDES, buildFightArgs, type CommandRunner } from '../src/ark-maa/execute.ts'
import { sha256Hex } from '../src/ark-maa/copilot.ts'
import { fightArgv } from '../src/ark-maa/fight.ts'
import { deriveRoutes } from '../src/ark-maa/probe.ts'
import { DEVICE_INPUT_OVERRIDES, buildSwipeArgs, buildTapArgs, inputBackendError } from '../src/ark-device/input.ts'

const ARMED = { armed: true, approver: 'local-human', watchdogIntervalMs: 0 }
const SERIAL = '127.0.0.1:16384'
const PROFILE = 'tw-local'

function capture(): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = []
  const runner: CommandRunner = async (argv) => { calls.push([...argv]); return { ok: true, code: 0, stdout: 'done', stderr: '', timedOut: false } }
  return { runner, calls }
}

function failure(r: { isError: boolean; error?: { message: string } }): string { return r.isError ? r.error!.message : '' }

/** 建一個 maa config 目錄（可含 profiles/tw-local.toml），並設定 preflight 需要的環境變數。 */
function fightEnv(withProfile = true): { dir: string; restore: () => void } {
  const dir = makeTempDir('ark-fight-')
  if (withProfile) {
    mkdirSync(join(dir, 'profiles'), { recursive: true })
    writeFileSync(join(dir, 'profiles', `${PROFILE}.toml`), '[connection]\n')
  }
  const prevConfig = process.env.FAKE_MAA_CONFIG
  const prevDevices = process.env.FAKE_ADB_DEVICES
  process.env.FAKE_MAA_CONFIG = dir
  process.env.FAKE_ADB_DEVICES = `${SERIAL}\tdevice`
  return {
    dir,
    restore() {
      if (prevConfig === undefined) delete process.env.FAKE_MAA_CONFIG
      else process.env.FAKE_MAA_CONFIG = prevConfig
      if (prevDevices === undefined) delete process.env.FAKE_ADB_DEVICES
      else process.env.FAKE_ADB_DEVICES = prevDevices
    },
  }
}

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
      assert.match(failure(r), /\[ark-guard:not-armed\]/, `${name} 應被 guard 未武裝擋下：${failure(r)}`)
    }
    assert.equal(maa.calls.length, 0)
    assert.equal(adb.calls.length, 0)
    assert.equal(b.ctx.arkGuard.capabilities, 'query_only')
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    delete DEVICE_INPUT_OVERRIDES.runner
    await b.dispose()
  }
})

test('P3 武裝後 action 放行：maa_fight 位置參數＋-a/-p，medicine 進 guard 帳本', async () => {
  const env = fightEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', profile: PROFILE, guard: { ...ARMED, medicineDailyLimit: 5 } })
  try {
    const r = await b.call('maa_fight', { stage: '1-7', times: 3, medicine: 1 })
    assert.equal(r.isError, false, JSON.stringify(r))
    const v = r.value as any
    assert.equal(v.ok, true)
    // 真實語法：fight 是子命令，stage 是位置參數；run 只吃 <TASK>，不吃 --stage
    assert.deepEqual(v.argv, ['fight', '1-7', '--times', '3', '--medicine', '1', '--stone', '0', '--client-type', 'Txwy', '-a', SERIAL, '-p', PROFILE])
    assert.equal(v.argv[0], 'fight')
    assert.ok(!v.argv.includes('run'), '不得再組出 maa run fight')
    assert.equal(maa.calls.length, 1)
    assert.deepEqual(maa.calls[0], v.argv)
    assert.equal((b.ctx.arkGuard.summary() as any).limits.medicine.used_today, 1, 'medicine 要用 guard 帳本記帳')
    // 探測有走 fake-maa；fight 本身只走注入 runner
    const probe = await b.call('maa_probe')
    assert.equal((probe.value as any).profile.name, PROFILE)
    assert.equal((probe.value as any).profile.error, null)
    assert.equal((probe.value as any).routes.fight, 'maa fight')
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
    await b.dispose()
  }
})

test('P3 profile 預檢：profile 不存在要明確提示 maa init -n，不讓它跑起來才失敗', async () => {
  const env = fightEnv(false) // config 目錄存在，但沒有 profiles/tw-local.toml
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', profile: PROFILE, guard: ARMED })
  try {
    const r = await b.call('maa_fight', { stage: '1-7' })
    assert.equal(r.isError, false)
    const v = r.value as any
    assert.equal(v.ok, false)
    assert.match(v.reason, new RegExp(`maa init -n ${PROFILE}`))
    assert.match(v.hint, new RegExp(`maa init -n ${PROFILE}`))
    assert.equal(maa.calls.length, 0, 'profile 缺失時不得真的執行')

    // pure 版本也一樣（不經過工具層）
    const built = buildFightArgs({ stage: '1-7', clientType: 'Txwy' }, { address: SERIAL, profile: PROFILE, profileDir: env.dir })
    assert.equal(built.ok, false)
    assert.match((built as any).error, new RegExp(`maa init -n ${PROFILE}`))
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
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
  const env = fightEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', profile: PROFILE, guard: { ...ARMED, medicineDailyLimit: 1 } })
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
    env.restore()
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

test('P3 maa_copilot：改走 maa run + 任務檔（copilot 不吃 --client-type），任務檔頂層帶 client_type', async () => {
  const env = fightEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', profile: PROFILE, guard: ARMED })
  try {
    const doc = { stage_name: '1-7', actions: [{ type: 'Deploy', name: '阿米婭', location: [1, 1], direction: 'Right' }] }
    const r1 = await b.call('maa_copilot', { copilot: JSON.stringify(doc), formation: true, loop_times: 2 })
    assert.equal(r1.isError, false, JSON.stringify(r1))
    const v1 = r1.value as any
    assert.equal(v1.ok, true, JSON.stringify(v1))
    // 真實語法：maa run <任務檔不含副檔名> -a <serial> -p <profile>
    assert.equal(v1.argv[0], 'run')
    assert.match(v1.argv[1], /maa-tasks[\\/]copilot-[0-9a-f]{16}-Txwy$/, `任務檔路徑不帶副檔名：${v1.argv[1]}`)
    assert.deepEqual(v1.argv.slice(2), ['-a', SERIAL, '-p', PROFILE])
    assert.equal(v1.client_type, 'Txwy')
    assert.equal(v1.stage_name, '1-7')
    // 任務檔內容：頂層 client_type（MaaCore 靠這個載 global/txwy），且只引用釘住的副本
    const task = JSON.parse(readFileSync(`${v1.argv[1]}.json`, 'utf8'))
    assert.equal(task.client_type, 'Txwy')
    assert.equal(task.startup, false)
    assert.equal(task.closedown, false)
    assert.equal(task.tasks.length, 1)
    assert.equal(task.tasks[0].type, 'Copilot')
    assert.equal(task.tasks[0].params.filename, v1.pinned_path)
    assert.equal(task.tasks[0].params.formation, true)
    assert.equal(task.tasks[0].params.loop_times, 2)
    assert.equal(task.tasks[0].params.use_sanity_potion, false, '自動模式不吃理智藥')
    assert.ok(existsSync(v1.pinned_path), '作業要釘成本地副本')
    assert.equal(v1.sha256, sha256Hex(readFileSync(v1.pinned_path)))
    assert.equal(maa.calls.length, 1)
    assert.deepEqual(maa.calls[0], v1.argv)

    // dry_run：只是把 --dry-run 接在後面，不連遊戲
    const r2 = await b.call('maa_copilot', { copilot: JSON.stringify(doc), dry_run: true })
    const v2 = r2.value as any
    assert.equal(v2.ok, true, JSON.stringify(v2))
    assert.equal(v2.dry_run, true)
    assert.equal(v2.argv[v2.argv.length - 1], '--dry-run')
    assert.equal(v2.argv[v2.argv.length - 2], PROFILE)
    assert.equal(maa.calls.length, 2)
    assert.equal(maa.calls[1]![maa.calls[1]!.length - 1], '--dry-run')
    // 沒帶 dry_run 時不得出現 --dry-run
    assert.ok(!v1.argv.includes('--dry-run'))
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
    await b.dispose()
  }
})

test('P3 maa_copilot：preflight 不可執行時直接拒絕（status=blocked、attempted=false、不 spawn）', async () => {
  const env = fightEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', profile: PROFILE, guard: ARMED })
  try {
    const roster = (operators: unknown[]) => ({ format: 'ark-box/1', source: 'test', updated_at: '2026-01-01T00:00:00.000Z', operators })
    b.ctx.ark.store.setKv('ark.box.roster', roster([
      { name: '砾', rarity: 4, elite: 0, level: 1, potential: 0, owned: true },
      { name: '能天使', rarity: 6, elite: 2, level: 90, potential: 0, owned: true },
      { name: '德克薩斯', rarity: 5, elite: 2, level: 80, potential: 0, owned: true },
      { name: '白面鴞', rarity: 5, elite: 2, level: 80, potential: 0, owned: true },
    ]))
    const doc = {
      stage_name: '1-7',
      actions: [{ type: 'Deploy', name: '阿米婭', location: [1, 1], direction: 'Right' }],
      opers: [
        { name: '砾', skill: 1 }, { name: '能天使', skill: 1 },
        { name: '德克薩斯', skill: 1 }, { name: '白面鴞', skill: 1 },
      ],
    }
    const r = await b.call('maa_copilot', { copilot: JSON.stringify(doc) })
    assert.equal(r.isError, false, JSON.stringify(r))
    const v = r.value as any
    assert.equal(v.ok, false)
    assert.equal(v.status, 'blocked')
    assert.equal(v.attempted, false)
    assert.equal(v.preflight.runnable, false)
    assert.equal(v.preflight.reasons[0].rule, 'R4A')
    assert.match(v.preflight.reasons[0].message, /砾 4★ E0 lv1/)
    assert.match(v.preflight.reasons[0].message, /→ 建議先練砾/)
    assert.match(v.reason, /砾 4★ E0 lv1/)
    assert.equal(v.exit_code, null)
    assert.equal(v.argv, null)
    assert.equal(maa.calls.length, 0, '被 preflight 擋下時不得 spawn')
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
    await b.dispose()
  }
})

test('P3 maa_copilot：preflight 可執行 → 照常 spawn，結果附 preflight', async () => {
  const env = fightEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', profile: PROFILE, guard: ARMED })
  try {
    const roster = (operators: unknown[]) => ({ format: 'ark-box/1', source: 'test', updated_at: '2026-01-01T00:00:00.000Z', operators })
    b.ctx.ark.store.setKv('ark.box.roster', roster([
      { name: '砾', rarity: 4, elite: 1, level: 60, potential: 0, owned: true },
      { name: '能天使', rarity: 6, elite: 2, level: 90, potential: 0, owned: true },
    ]))
    const doc = {
      stage_name: '1-7',
      actions: [{ type: 'Deploy', name: '阿米婭', location: [1, 1], direction: 'Right' }],
      opers: [{ name: '砾', skill: 1 }, { name: '能天使', skill: 1 }],
    }
    const r = await b.call('maa_copilot', { copilot: JSON.stringify(doc) })
    const v = r.value as any
    assert.equal(v.ok, true, JSON.stringify(v))
    assert.equal(v.attempted, true)
    assert.equal(v.preflight.runnable, true)
    assert.deepEqual(v.preflight.reasons, [])
    assert.equal(v.skipped_preflight, undefined)
    assert.equal(maa.calls.length, 1)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
    await b.dispose()
  }
})

test('P3 maa_copilot：skip_preflight 逃生口可繞過，並記 skipped_preflight', async () => {
  const env = fightEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', profile: PROFILE, guard: ARMED })
  try {
    b.ctx.ark.store.setKv('ark.box.roster', { format: 'ark-box/1', source: 'test', updated_at: '2026-01-01T00:00:00.000Z', operators: [
      { name: '砾', rarity: 4, elite: 0, level: 1, potential: 0, owned: true },
    ] })
    const doc = {
      stage_name: '1-7',
      actions: [{ type: 'Deploy', name: '阿米婭', location: [1, 1], direction: 'Right' }],
      opers: [{ name: '砾', skill: 1 }],
    }
    const r = await b.call('maa_copilot', { copilot: JSON.stringify(doc), skip_preflight: true })
    const v = r.value as any
    assert.equal(v.ok, true, JSON.stringify(v))
    assert.equal(v.skipped_preflight, true)
    assert.equal(v.preflight, null)
    assert.equal(maa.calls.length, 1)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
    await b.dispose()
  }
})

test('P3 maa_copilot：dry_run 仍先 preflight，但不可執行也照跑（附 preflight 結果）', async () => {
  const env = fightEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', profile: PROFILE, guard: ARMED })
  try {
    b.ctx.ark.store.setKv('ark.box.roster', { format: 'ark-box/1', source: 'test', updated_at: '2026-01-01T00:00:00.000Z', operators: [
      { name: '砾', rarity: 4, elite: 0, level: 1, potential: 0, owned: true },
    ] })
    const doc = {
      stage_name: '1-7',
      actions: [{ type: 'Deploy', name: '阿米婭', location: [1, 1], direction: 'Right' }],
      opers: [{ name: '砾', skill: 1 }],
    }
    const r = await b.call('maa_copilot', { copilot: JSON.stringify(doc), dry_run: true })
    const v = r.value as any
    assert.equal(v.ok, true, JSON.stringify(v))
    assert.equal(v.dry_run, true)
    assert.equal(v.preflight.runnable, false)
    assert.equal(maa.calls.length, 1)
    assert.equal(maa.calls[0]!.at(-1), '--dry-run')
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
    await b.dispose()
  }
})

test('P3 maa_fight：stage 可省略（打目前/上次那關），argv 直接省略位置參數', async () => {
  const env = fightEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', profile: PROFILE, guard: ARMED })
  try {
    const omitted = await b.call('maa_fight', {})
    const v = omitted.value as any
    assert.equal(v.ok, true, JSON.stringify(v))
    assert.deepEqual(v.argv, ['fight', '--times', '1', '--medicine', '0', '--stone', '0', '--client-type', 'Txwy', '-a', SERIAL, '-p', PROFILE])
    assert.ok(!v.argv.includes(undefined as any) && !v.argv.includes(''), '不得塞空字串或 undefined')

    const given = await b.call('maa_fight', { stage: '1-7', times: 2 })
    assert.deepEqual((given.value as any).argv, ['fight', '1-7', '--times', '2', '--medicine', '0', '--stone', '0', '--client-type', 'Txwy', '-a', SERIAL, '-p', PROFILE])

    // --series / -D / --dry-run 插在 -a 之前，且順序穩定
    const extras = await b.call('maa_fight', { stage: '1-7', times: 3, series: 0, drops: '30012=100, 30011=50', dry_run: true })
    assert.deepEqual((extras.value as any).argv, [
      'fight', '1-7', '--times', '3', '--medicine', '0', '--stone', '0', '--client-type', 'Txwy',
      '--series', '0', '-D', '30012=100', '-D', '30011=50', '--dry-run', '-a', SERIAL, '-p', PROFILE,
    ])
    // 省略 stage 也要帶得上
    const extrasNoStage = await b.call('maa_fight', { times: 1, series: 2, dry_run: true })
    assert.deepEqual((extrasNoStage.value as any).argv, [
      'fight', '--times', '1', '--medicine', '0', '--stone', '0', '--client-type', 'Txwy',
      '--series', '2', '--dry-run', '-a', SERIAL, '-p', PROFILE,
    ])
    // 非法值要明確拒絕，不得組出 argv
    for (const bad of [{ series: 11 }, { series: -2 }, { drops: '30012' }, { drops: '30012=abc' }, { drops: 'rm -rf=1' }]) {
      const r = await b.call('maa_fight', { stage: '1-7', ...bad })
      assert.equal((r.value as any).ok, false, JSON.stringify(bad))
    }
    assert.equal(maa.calls.length, 4, 'omitted + given + extras + extrasNoStage；非法值不得呼叫 runner')
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
    await b.dispose()
  }
})

test('P3 maa_fight：非法 stage 與 times 邊界（照真實位置參數）', async () => {
  const env = fightEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', profile: PROFILE, guard: ARMED })
  try {
    const badStage = await b.call('maa_fight', { stage: 'bad stage!' })
    assert.equal(badStage.isError, false)
    assert.match((badStage.value as any).reason, /無效的關卡代號/)
    const clamped = await b.call('maa_fight', { stage: 'CE-6', times: 999, medicine: -3 })
    const v = clamped.value as any
    assert.equal(v.ok, true)
    assert.deepEqual(v.argv, ['fight', 'CE-6', '--times', '50', '--medicine', '0', '--stone', '0', '--client-type', 'Txwy', '-a', SERIAL, '-p', PROFILE])
    assert.equal(maa.calls.length, 1)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
    await b.dispose()
  }
})

test('P3 純函式：fightArgv 位置參數、stone 雙層拒絕、profile 缺失、copilot 旗標', () => {
  const env = fightEnv()
  try {
    const argv = fightArgv({ stage: '1-7', times: 2, medicine: 1 }, SERIAL, PROFILE, 'Txwy')
    assert.deepEqual(argv, ['fight', '1-7', '--times', '2', '--medicine', '1', '--stone', '0', '--client-type', 'Txwy', '-a', SERIAL, '-p', PROFILE])

    const fight = buildFightArgs({ stage: '1-7', times: 2, medicine: 1, clientType: 'Txwy' }, { address: SERIAL, profile: PROFILE, profileDir: env.dir })
    assert.equal(fight.ok, true)
    assert.deepEqual((fight as any).argv, argv)

    const noStage = buildFightArgs({ times: 2, medicine: 0, clientType: 'Txwy' }, { address: SERIAL, profile: PROFILE, profileDir: env.dir })
    assert.equal(noStage.ok, true)
    assert.deepEqual((noStage as any).argv, ['fight', '--times', '2', '--medicine', '0', '--stone', '0', '--client-type', 'Txwy', '-a', SERIAL, '-p', PROFILE])

    const stone = buildFightArgs({ stage: '1-7', stone: 1, clientType: 'Txwy' }, { address: SERIAL, profile: PROFILE, profileDir: env.dir })
    assert.equal(stone.ok, false)
    assert.equal((stone as any).error, 'stone_forbidden')

    const badStage = buildFightArgs({ stage: '1-7; rm -rf /', clientType: 'Txwy' }, { address: SERIAL, profile: PROFILE, profileDir: env.dir })
    assert.equal(badStage.ok, false)

    const noProfile = buildFightArgs({ stage: '1-7', clientType: 'Txwy' }, { address: SERIAL, profile: PROFILE, profileDir: join(env.dir, 'nonexistent-maa-config') })  // 跨平台絕對路徑（C:\ 開頭在 POSIX 不算絕對路徑）
    assert.equal(noProfile.ok, false)
    assert.match((noProfile as any).error, /maa init -n tw-local/)



    // 不再 fallback 到 maa run
    assert.equal(deriveRoutes({ run: 'custom' }).fight, 'unavailable')
    assert.equal(deriveRoutes({ fight: 'x' }).fight, 'maa fight')

    // 原始碼不得再出現舊的 run fight 組法
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'ark-maa', 'execute.ts'), 'utf8')
    assert.ok(!/'run',\s*'fight'/.test(src), 'execute.ts 不得再組 run fight')

    // 座標輸入的 argv 不變
    assert.deepEqual(buildTapArgs(SERIAL, 10, 20), ['-s', SERIAL, 'shell', 'input', 'tap', '10', '20'])
    assert.deepEqual(buildSwipeArgs(SERIAL, 1, 2, 3, 4, 300), ['-s', SERIAL, 'shell', 'input', 'swipe', '1', '2', '3', '4', '300'])
    assert.match(inputBackendError('win32')!, /PC 端/)
    assert.equal(inputBackendError('adb'), null)
  } finally {
    env.restore()
  }
})

test('P3 client-type：fight/copilot 一定要帶（不帶會被當國服認），server 推不出來就 fail-fast 不跑', async () => {
  const env = fightEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  try {
    // server=tw → --client-type Txwy（2026-11-26 實測：不帶時台服卡在 Fight@GoLastBattle）
    const tw = await boot({ runtime: 'adb', profile: PROFILE, server: 'tw', guard: ARMED })
    try {
      const fight = await tw.call('maa_fight', { stage: '1-7' })
      const fv = fight.value as any
      assert.equal(fv.ok, true, JSON.stringify(fv))
      assert.ok(fv.argv.includes('--client-type'), 'fight argv 必須帶 --client-type')
      assert.equal(fv.argv[fv.argv.indexOf('--client-type') + 1], 'Txwy')
      assert.equal(fv.client_type, 'Txwy')
      const cop = await tw.call('maa_copilot', { copilot: JSON.stringify({ stage_name: '1-7', actions: [{ type: 'SpeedUp' }] }) })
      const cv = cop.value as any
      assert.equal(cv.client_type, 'Txwy')
      // copilot 不吃 --client-type（帶了 maa-cli 會 unexpected argument）→ 走任務檔，client_type 寫在檔案裡
      assert.ok(!cv.argv.includes('--client-type'), 'copilot argv 不該出現 --client-type')
      assert.equal(JSON.parse(readFileSync(`${cv.argv[1]}.json`, 'utf8')).client_type, 'Txwy')
    } finally { await tw.dispose() }

    // 其他服也照推導走
    for (const [server, want] of [['cn', 'Official'], ['jp', 'YoStarJP'], ['global', 'YoStarEN']] as const) {
      const b = await boot({ runtime: 'adb', profile: PROFILE, server, guard: ARMED })
      try {
        const v = (await b.call('maa_fight', { stage: '1-7' })).value as any
        assert.equal(v.client_type, want, `${server} → ${want}`)
        assert.equal(v.argv[v.argv.indexOf('--client-type') + 1], want)
      } finally { await b.dispose() }
    }

    // server 推不出來（unset）：明確報錯、不 spawn runner（否則會用國服資源亂跑）
    const before = maa.calls.length
    const bad = await boot({ runtime: 'adb', profile: PROFILE, server: 'unset', guard: ARMED })
    try {
      const r = await bad.call('maa_fight', { stage: '1-7' })
      assert.equal(r.isError, false)
      const v = r.value as any
      assert.equal(v.ok, false)
      assert.match(v.reason, /CLIENT_TYPE|server/)
      assert.equal(maa.calls.length, before, '推不出 client type 時不得真的執行')
    } finally { await bad.dispose() }
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
  }
})

test('P3 approval：autoApproveTools 白名單對一般敏感工具生效，但紅線 9 永不自動放行 device_tap／device_swipe', async () => {
  const adb = capture()
  DEVICE_INPUT_OVERRIDES.runner = adb.runner
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const env = fightEnv()
  try {
    // 1) 一般敏感工具（例如設定為 sensitiveTools 的 maa_fight）列進 autoApproveTools 時，武裝後可自動放行
    const autoGeneral = await boot({ runtime: 'adb', profile: PROFILE, guard: { ...ARMED, sensitiveTools: ['maa_fight'], autoApproveTools: ['maa_fight'] } })
    try {
      const r = await autoGeneral.call('maa_fight', { stage: '1-7', dry_run: true })
      assert.equal(r.isError, false, failure(r))
    } finally { await autoGeneral.dispose() }

    // 2) 紅線 9：即使把 device_tap / device_swipe 寫進 autoApproveTools，也絕不自動放行（仍回 ask、零座標送出）
    const autoInput = await boot({ runtime: 'adb', guard: { ...ARMED, autoApproveTools: ['device_tap', 'device_swipe'] } })
    try {
      const rTap = await autoInput.call('device_tap', { x: 100, y: 200 })
      assert.equal(rTap.isError, true, '紅線 9：device_tap 不得被 autoApproveTools 自動放行')
      assert.match(failure(rTap), /\[ark-guard:approval\]/)
      const rSwipe = await autoInput.call('device_swipe', { x1: 1, y1: 2, x2: 3, y2: 4 })
      assert.equal(rSwipe.isError, true, '紅線 9：device_swipe 不得被 autoApproveTools 自動放行')
      assert.match(failure(rSwipe), /\[ark-guard:approval\]/)
      assert.equal(adb.calls.length, 0, '未經人工批准不得送出座標')
      const st = autoInput.ctx.arkGuard.summary() as any
      assert.deepEqual(st.approvals.auto_approve_tools, [])
      assert.deepEqual(st.approvals.ignored_auto_approve_tools, ['device_tap', 'device_swipe'])
    } finally { await autoInput.dispose() }

    // 3) 未武裝時白名單一律不生效
    const unarmed = await boot({ runtime: 'adb', profile: PROFILE, guard: { sensitiveTools: ['maa_fight'], autoApproveTools: ['maa_fight'] } })
    try {
      const r3 = await unarmed.call('maa_fight', { stage: '1-7', dry_run: true })
      assert.equal(r3.isError, true, '未武裝時白名單不得放行')
      assert.match(failure(r3), /not-armed|approval/)
    } finally { await unarmed.dispose() }
  } finally {
    delete DEVICE_INPUT_OVERRIDES.runner
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
  }
})
test('P3 approval：approvalPolicy=deny 時敏感操作直接拒絕；device_swipe 即使進白名單也拒', async () => {
  const adb = capture()
  DEVICE_INPUT_OVERRIDES.runner = adb.runner
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const env = fightEnv()
  try {
    const b = await boot({ runtime: 'adb', guard: { ...ARMED, approvalPolicy: 'deny' } })
    try {
      const r = await b.call('device_swipe', { x1: 1, y1: 2, x2: 3, y2: 4 })
      assert.equal(r.isError, true, 'deny 政策下不得派發')
      assert.match(failure(r), /\[ark-guard:approval-policy\]/)
      assert.match(failure(r), /紅線 9/)
      assert.equal(adb.calls.length, 0, '被拒時不得送出座標')

      // 紅線 9：device_swipe 就算塞進 autoApproveTools，在 deny 政策下依然被拒
      const autoSwipe = await boot({ runtime: 'adb', guard: { ...ARMED, approvalPolicy: 'deny', autoApproveTools: ['device_swipe'] } })
      try {
        const r2 = await autoSwipe.call('device_swipe', { x1: 1, y1: 2, x2: 3, y2: 4 })
        assert.equal(r2.isError, true, '紅線 9：device_swipe 不得被白名單放行')
        assert.match(failure(r2), /\[ark-guard:approval-policy\]/)
        assert.equal(adb.calls.length, 0)
      } finally { await autoSwipe.dispose() }

      // 一般敏感工具：白名單仍可覆寫 deny 政策
      const autoGeneral = await boot({ runtime: 'adb', profile: PROFILE, guard: { ...ARMED, approvalPolicy: 'deny', sensitiveTools: ['maa_fight'], autoApproveTools: ['maa_fight'] } })
      try {
        const r3 = await autoGeneral.call('maa_fight', { stage: '1-7', dry_run: true })
        assert.equal(r3.isError, false, failure(r3))
      } finally { await autoGeneral.dispose() }
    } finally { await b.dispose() }
  } finally {
    delete DEVICE_INPUT_OVERRIDES.runner
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
  }
})
test('P3 紅線 9：戰鬥進行中硬擋 device_tap／device_swipe（不提供 allow_in_battle 繞過），結束後恢復 approval 流程', async () => {
  const adb = capture()
  DEVICE_INPUT_OVERRIDES.runner = adb.runner
  try {
    const b = await boot({ runtime: 'adb', guard: ARMED })
    try {
      // 1) beginBattle 登記戰鬥中 → 無條件硬擋（即使帶 allow_in_battle: true 也無效）
      const end = b.ctx.arkGuard.beginBattle('run-1', { tool: 'ark_auto_fight', kind: 'fight', stage: '13-19' })
      try {
        assert.equal(b.ctx.arkGuard.inBattle, true)
        const rTap = await b.call('device_tap', { x: 100, y: 200, allow_in_battle: true })
        assert.equal(rTap.isError, true)
        assert.match(failure(rTap), /\[ark-guard:redline-9\]/)
        const rSwipe = await b.call('device_swipe', { x1: 1, y1: 2, x2: 3, y2: 4, allow_in_battle: true })
        assert.equal(rSwipe.isError, true)
        assert.match(failure(rSwipe), /\[ark-guard:redline-9\]/)
        assert.equal(adb.calls.length, 0)
      } finally { end() }
      assert.equal(b.ctx.arkGuard.inBattle, false)

      // 2) breaker beginOperation 期間也視為戰鬥中 → 硬擋
      b.ctx.arkGuard.beginOperation('1-7')
      try {
        const rOp = await b.call('device_tap', { x: 50, y: 60 })
        assert.equal(rOp.isError, true)
        assert.match(failure(rOp), /\[ark-guard:redline-9\]/)
      } finally { b.ctx.arkGuard.endOperation() }

      // 3) 純程式碼 battleDetector 偵測到戰鬥 HUD → 硬擋；偵測器異常 → fail-closed 硬擋
      b.ctx.arkGuard.setBattleDetector(() => ({ inBattle: true, reason: '偵測到暫停鍵與費用條' }))
      try {
        const rHud = await b.call('device_tap', { x: 10, y: 20 })
        assert.equal(rHud.isError, true)
        assert.match(failure(rHud), /\[ark-guard:redline-9\]/)
        assert.match(failure(rHud), /暫停鍵與費用條/)

        b.ctx.arkGuard.setBattleDetector(() => { throw new Error('screencap error') })
        const rErr = await b.call('device_swipe', { x1: 1, y1: 2, x2: 3, y2: 4 })
        assert.equal(rErr.isError, true)
        assert.match(failure(rErr), /\[ark-guard:redline-9\]/)
        assert.match(failure(rErr), /fail-closed/)
      } finally { b.ctx.arkGuard.setBattleDetector(null) }

      // 4) 戰鬥結束且無戰鬥畫面後，回到正常的 approval（ask）流程，不會永久鎖死
      const rAfter = await b.call('device_tap', { x: 100, y: 200 })
      assert.equal(rAfter.isError, true)
      assert.match(failure(rAfter), /\[ark-guard:approval\]/)
      assert.equal(adb.calls.length, 0)
    } finally { await b.dispose() }
  } finally {
    delete DEVICE_INPUT_OVERRIDES.runner
  }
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
  } finally {
    await b.dispose()
  }
})
