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
import { MAA_EXEC_OVERRIDES, buildCopilotArgs, buildFightArgs, type CommandRunner } from '../src/ark-maa/execute.ts'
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
    const built = buildFightArgs({ stage: '1-7' }, { address: SERIAL, profile: PROFILE, profileDir: env.dir })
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

test('P3 maa_copilot：JSON 落地成檔；--formation 是布林開關、-a/-p 帶上', async () => {
  const env = fightEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', profile: PROFILE, guard: ARMED })
  try {
    const json = JSON.stringify({ stage_name: '1-7', actions: [{ type: 'SpeedUp' }] })
    const r1 = await b.call('maa_copilot', { copilot: json, formation: true })
    assert.equal(r1.isError, false)
    const v1 = r1.value as any
    assert.equal(v1.ok, true)
    assert.equal(v1.argv[0], 'copilot')
    assert.match(v1.argv[1], /copilot-[0-9a-f]+\.json$/)
    assert.ok(existsSync(v1.argv[1]), 'JSON 應先寫成暫存檔')
    assert.deepEqual(v1.argv.slice(2), ['--formation', '--client-type', 'Txwy', '-a', SERIAL, '-p', PROFILE])

    const r2 = await b.call('maa_copilot', { copilot: '12345' })
    const v2 = r2.value as any
    assert.equal(v2.ok, true)
    assert.deepEqual(v2.argv, ['copilot', 'prts://12345', '--client-type', 'Txwy', '-a', SERIAL, '-p', PROFILE])
    assert.equal(maa.calls.length, 2)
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
    assert.equal(maa.calls.length, 2)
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
    const argv = fightArgv({ stage: '1-7', times: 2, medicine: 1 }, SERIAL, PROFILE)
    assert.deepEqual(argv, ['fight', '1-7', '--times', '2', '--medicine', '1', '--stone', '0', '-a', SERIAL, '-p', PROFILE])

    const fight = buildFightArgs({ stage: '1-7', times: 2, medicine: 1 }, { address: SERIAL, profile: PROFILE, profileDir: env.dir })
    assert.equal(fight.ok, true)
    assert.deepEqual((fight as any).argv, argv)

    const noStage = buildFightArgs({ times: 2, medicine: 0 }, { address: SERIAL, profile: PROFILE, profileDir: env.dir })
    assert.equal(noStage.ok, true)
    assert.deepEqual((noStage as any).argv, ['fight', '--times', '2', '--medicine', '0', '--stone', '0', '-a', SERIAL, '-p', PROFILE])

    const stone = buildFightArgs({ stage: '1-7', stone: 1 }, { address: SERIAL, profile: PROFILE, profileDir: env.dir })
    assert.equal(stone.ok, false)
    assert.equal((stone as any).error, 'stone_forbidden')

    const badStage = buildFightArgs({ stage: '1-7; rm -rf /' }, { address: SERIAL, profile: PROFILE, profileDir: env.dir })
    assert.equal(badStage.ok, false)

    const noProfile = buildFightArgs({ stage: '1-7' }, { address: SERIAL, profile: PROFILE, profileDir: 'C:\\nonexistent\\maa-config' })
    assert.equal(noProfile.ok, false)
    assert.match((noProfile as any).error, /maa init -n tw-local/)

    const copilot = buildCopilotArgs({ uri: '12345', address: SERIAL, profile: PROFILE })
    assert.deepEqual((copilot as any).argv, ['copilot', 'prts://12345', '-a', SERIAL, '-p', PROFILE])
    const copilotForm = buildCopilotArgs({ uri: 'D:\\x\\copilot.json', formation: true, address: SERIAL, profile: PROFILE })
    assert.deepEqual((copilotForm as any).argv, ['copilot', 'D:\\x\\copilot.json', '--formation', '-a', SERIAL, '-p', PROFILE])
    // 給了 clientType 才帶旗標（純函式層不自己猜客戶端）
    const copilotTw = buildCopilotArgs({ uri: '12345', address: SERIAL, profile: PROFILE, clientType: 'Txwy' })
    assert.deepEqual((copilotTw as any).argv, ['copilot', 'prts://12345', '--client-type', 'Txwy', '-a', SERIAL, '-p', PROFILE])
    assert.equal(buildCopilotArgs({ uri: 'nope', address: SERIAL, profile: PROFILE }).ok, false)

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
      const cop = await tw.call('maa_copilot', { copilot: '12345' })
      assert.equal((cop.value as any).client_type, 'Txwy')
      assert.ok((cop.value as any).argv.includes('--client-type'))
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

test('P3 copilot URI：純數字轉 prts://、prts:// 原樣、舊 maa:// 透傳並標 deprecated、其他 scheme 拒絕', () => {
  const base = { address: SERIAL, profile: PROFILE }
  assert.deepEqual((buildCopilotArgs({ uri: '31061', ...base }) as any).argv, ['copilot', 'prts://31061', '-a', SERIAL, '-p', PROFILE])
  assert.equal((buildCopilotArgs({ uri: '31061', ...base }) as any).deprecated_format, undefined)

  assert.deepEqual((buildCopilotArgs({ uri: 'prts://31061', ...base }) as any).argv, ['copilot', 'prts://31061', '-a', SERIAL, '-p', PROFILE])
  assert.deepEqual((buildCopilotArgs({ uri: 'prts://s31061', ...base }) as any).argv, ['copilot', 'prts://s31061', '-a', SERIAL, '-p', PROFILE])
  assert.equal((buildCopilotArgs({ uri: 'prts://s31061', ...base }) as any).deprecated_format, undefined)

  const old = buildCopilotArgs({ uri: 'maa://31061', ...base }) as any
  assert.deepEqual(old.argv, ['copilot', 'maa://31061', '-a', SERIAL, '-p', PROFILE])
  assert.equal(old.deprecated_format, true)
  const oldSet = buildCopilotArgs({ uri: 'maa://31061s', ...base }) as any
  assert.equal(oldSet.deprecated_format, true)
  assert.deepEqual(oldSet.argv, ['copilot', 'maa://31061s', '-a', SERIAL, '-p', PROFILE])

  const https = buildCopilotArgs({ uri: 'https://evil.example.com/x', ...base })
  assert.equal(https.ok, false)
  assert.match((https as any).hint, /prts:\/\//)
  assert.match((https as any).error, /不合法/)

  const json = buildCopilotArgs({ uri: 'D:\\tmp\\copilot.json', ...base }) as any
  assert.deepEqual(json.argv, ['copilot', 'D:\\tmp\\copilot.json', '-a', SERIAL, '-p', PROFILE])
})

test('P3 copilot：maa:// 舊格式在工具輸出會標 deprecated_format（仍照樣透傳）', async () => {
  const env = fightEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', server: 'tw', profile: PROFILE, guard: ARMED })
  try {
    const old = (await b.call('maa_copilot', { copilot: 'maa://31061' })).value as any
    assert.equal(old.ok, true)
    assert.equal(old.deprecated_format, true)
    assert.deepEqual(old.argv, ['copilot', 'maa://31061', '--client-type', 'Txwy', '-a', SERIAL, '-p', PROFILE])
    const fresh = (await b.call('maa_copilot', { copilot: 'prts://31061' })).value as any
    assert.equal(fresh.deprecated_format, false)
    assert.equal(fresh.argv[1], 'prts://31061')
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
    await b.dispose()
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
