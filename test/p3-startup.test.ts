/**
 * maa_startup（P3，tier=action）：進大廳（MAA startup 任務：按 START、點公告）。
 *
 * 測試只注入 fake runner；preflight 會 spawn 專案自己的 fake-maa/fake-adb fixtures，
 * 絕不執行真的 maa-cli startup、也不碰真遊戲。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot, makeTempDir } from './helpers.ts'
import { MAA_EXEC_OVERRIDES, buildStartupArgs, clientTypeForServer, type CommandRunner, type MaaCommandResult } from '../src/ark-maa/execute.ts'

const ARMED = { armed: true, approver: 'local-human', watchdogIntervalMs: 0 }
const SERIAL = '127.0.0.1:16384'
const PROFILE = 'tw-local'

function capture(result?: Partial<MaaCommandResult>): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = []
  const runner: CommandRunner = async (argv) => {
    calls.push([...argv])
    return { ok: true, code: 0, stdout: 'started', stderr: '', timedOut: false, ...result }
  }
  return { runner, calls }
}

function startupEnv(): { restore: () => void } {
  const dir = makeTempDir('ark-startup-')
  mkdirSync(join(dir, 'profiles'), { recursive: true })
  writeFileSync(join(dir, 'profiles', `${PROFILE}.toml`), '[connection]\n')
  const prevConfig = process.env.FAKE_MAA_CONFIG
  const prevDevices = process.env.FAKE_ADB_DEVICES
  process.env.FAKE_MAA_CONFIG = dir
  process.env.FAKE_ADB_DEVICES = `${SERIAL}\tdevice`
  return {
    restore() {
      if (prevConfig === undefined) delete process.env.FAKE_MAA_CONFIG
      else process.env.FAKE_MAA_CONFIG = prevConfig
      if (prevDevices === undefined) delete process.env.FAKE_ADB_DEVICES
      else process.env.FAKE_ADB_DEVICES = prevDevices
    },
  }
}

test('maa_startup：四個 server 推導出正確 CLIENT_TYPE（tw/cn/jp/global）', async () => {
  const env = startupEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const cases = [
    ['tw', 'Txwy'],
    ['cn', 'Official'],
    ['jp', 'YoStarJP'],
    ['global', 'YoStarEN'],
  ] as const
  try {
    for (const [server, clientType] of cases) {
      const b = await boot({ runtime: 'adb', server, profile: PROFILE, guard: ARMED })
      try {
        const before = maa.calls.length
        const r = await b.call('maa_startup', {})
        assert.equal(r.isError, false, JSON.stringify(r))
        const v = r.value as any
        assert.equal(v.ok, true, JSON.stringify(v))
        assert.deepEqual(v.argv, ['startup', clientType, '-a', SERIAL, '-p', PROFILE], server)
        assert.equal(v.client_type, clientType)
        assert.equal(v.address, SERIAL)
        assert.equal(v.profile, PROFILE)
        assert.equal(v.timeout_ms, 300_000)
        assert.equal(maa.calls.length, before + 1, `${server} 應只跑一次`)
        assert.deepEqual(maa.calls.at(-1), v.argv)
      } finally {
        await b.dispose()
      }
    }
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
  }
})

test('maa_startup：ark-maa config.clientType 可覆寫（大小寫正規化；非法值列可用清單）', async () => {
  const env = startupEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', server: 'tw', profile: PROFILE, guard: ARMED })
  try {
    ;(b.ctx.arkMaa.config as any).clientType = 'txwy'
    const r = await b.call('maa_startup', {})
    assert.equal((r.value as any).client_type, 'Txwy', '覆寫要正規化成 MAA 的固定大小寫')

    const bad = clientTypeForServer('tw', 'nope')
    assert.ok('error' in bad)
    assert.match(bad.error, /不合法/)
    assert.match(bad.error, /Official.*Bilibili.*Txwy.*YoStarEN.*YoStarJP.*YoStarKR/)

    ;(b.ctx.arkMaa.config as any).clientType = 'nope'
    const bad2 = await b.call('maa_startup', {})
    assert.equal((bad2.value as any).ok, false)
    assert.match((bad2.value as any).reason, /clientType 覆寫值不合法/)
    assert.equal(maa.calls.length, 1, '非法覆寫不得執行')
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
    await b.dispose()
  }
})

test('maa_startup：server 未設定且無覆寫 → 明確錯誤，不猜', async () => {
  const env = startupEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', server: 'unset', profile: PROFILE, guard: ARMED })
  try {
    const r = await b.call('maa_startup', {})
    const v = r.value as any
    assert.equal(v.ok, false)
    assert.match(v.reason, /未設定伺服器/)
    assert.equal(maa.calls.length, 0)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
    await b.dispose()
  }
})

test('maa_startup：profile 缺失 → maa init -n 提示，runner 不跑', async () => {
  const env = startupEnv()
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', server: 'tw', profile: 'missing-profile', guard: ARMED })
  try {
    const r = await b.call('maa_startup', {})
    const v = r.value as any
    assert.equal(v.ok, false)
    assert.match(v.reason, /maa init -n missing-profile/)
    assert.match(v.hint, /maa init -n missing-profile/)
    assert.equal(maa.calls.length, 0)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
    await b.dispose()
  }
})

test('maa_startup：未武裝被 guard deny（not-armed），runner 不跑', async () => {
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', server: 'tw', guard: {} })
  try {
    const r = await b.call('maa_startup', {})
    assert.equal(r.isError, true)
    assert.match(r.isError ? r.error.message : '', /\[ark-guard:not-armed\]/)
    assert.equal(maa.calls.length, 0)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    await b.dispose()
  }
})

test('maa_startup：win32 明確拒絕，runner 不跑', async () => {
  const maa = capture()
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'win32', server: 'tw', guard: ARMED })
  try {
    const r = await b.call('maa_startup', {})
    const v = r.value as any
    assert.equal(v.ok, false)
    assert.match(v.reason, /win32|PC 端/)
    assert.equal(maa.calls.length, 0)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    await b.dispose()
  }
})

test('maa_startup：失敗要如實回報 exit code / stderr，timeout_ms 有上下限', async () => {
  const env = startupEnv()
  const maa = capture({ ok: false, code: 3, stdout: '', stderr: 'MaaCore: failed to tap START' })
  MAA_EXEC_OVERRIDES.runner = maa.runner
  const b = await boot({ runtime: 'adb', server: 'tw', profile: PROFILE, guard: ARMED })
  try {
    const r = await b.call('maa_startup', { timeout_ms: 1 })
    const v = r.value as any
    assert.equal(v.ok, false)
    assert.equal(v.exit_code, 3)
    assert.match(v.stderr_tail, /failed to tap START/)
    assert.equal(v.timeout_ms, 10_000, 'timeout_ms 下限 10 秒')

    const over = await b.call('maa_startup', { timeout_ms: 99_999_999 })
    assert.equal((over.value as any).timeout_ms, 1_800_000, 'timeout_ms 上限 30 分鐘')
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    env.restore()
    await b.dispose()
  }
})

test('maa_startup：純函式 clientType 映射與 argv；tier=action', async () => {
  assert.deepEqual(clientTypeForServer('tw'), { client_type: 'Txwy' })
  assert.deepEqual(clientTypeForServer('cn'), { client_type: 'Official' })
  assert.deepEqual(clientTypeForServer('jp'), { client_type: 'YoStarJP' })
  assert.deepEqual(clientTypeForServer('global'), { client_type: 'YoStarEN' })
  const unset = clientTypeForServer('unset')
  assert.ok('error' in unset)
  assert.match(unset.error, /未設定伺服器/)
  assert.deepEqual(clientTypeForServer('tw', 'YoStarKR'), { error: 'clientType YoStarKR 與伺服器 tw 不符（允許：Txwy）' })
  assert.deepEqual(buildStartupArgs('Txwy', SERIAL, PROFILE), { ok: true, argv: ['startup', 'Txwy', '-a', SERIAL, '-p', PROFILE] })
  const b = await boot({ runtime: 'adb', server: 'tw', guard: {} })
  try {
    assert.equal(b.ctx.ark.toolDeclarations.get('maa_startup')!.tier, 'action')
  } finally {
    await b.dispose()
  }
})
