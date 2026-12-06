/**
 * guide_box_build：一鍵 OperBox → box_import。
 *
 * 全部注入 runner 與假 asst.log：不執行真 maa-cli、不碰真遊戲、不讀真 %APPDATA%。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot, makeTempDir } from './helpers.ts'
import { MAA_EXEC_OVERRIDES, type CommandRunner } from '../src/ark-maa/execute.ts'
import { findLatestOperBoxInfo, operBoxToImport } from '../src/ark-box/operbox.ts'

const SERIAL = '127.0.0.1:16384'
const PROFILE = 'tw-local'
const ARMED = { armed: true, approver: 'local-human', watchdogIntervalMs: 0 }

function env(): { dir: string; log: string; restore: () => void } {
  const dir = makeTempDir('ark-boxbuild-')
  mkdirSync(join(dir, 'profiles'), { recursive: true })
  writeFileSync(join(dir, 'profiles', `${PROFILE}.toml`), '[connection]\n')
  const log = join(dir, 'asst.log')
  const prev = { config: process.env.FAKE_MAA_CONFIG, devices: process.env.FAKE_ADB_DEVICES, asst: process.env.ARK_MAA_ASST_LOG }
  process.env.FAKE_MAA_CONFIG = dir
  process.env.FAKE_ADB_DEVICES = `${SERIAL}\tdevice`
  process.env.ARK_MAA_ASST_LOG = log
  return {
    dir, log,
    restore() {
      for (const [k, v] of [['FAKE_MAA_CONFIG', prev.config], ['FAKE_ADB_DEVICES', prev.devices], ['ARK_MAA_ASST_LOG', prev.asst]] as const) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    },
  }
}

const OLD_INFO = '{"what":"OperBoxInfo","details":{"done":true,"own_opers":[{"name":"舊幹員","rarity":4,"elite":1,"level":40,"potential":0}],"all_opers":["舊幹員"]}}'
const NEW_INFO = '{"what":"OperBoxInfo","details":{"done":true,"own_opers":[' +
  '{"name":"能天使","rarity":6,"elite":2,"level":90,"potential":1},' +
  '{"name":"砾","rarity":4,"elite":1,"level":60,"potential":0}],' +
  '"all_opers":["能天使","砾","未擁有"]}}'

function runnerThatWrites(logPath: string, text: string): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = []
  const runner: CommandRunner = async (argv) => {
    calls.push([...argv])
    writeFileSync(logPath, text)
    return { ok: true, code: 0, stdout: 'done', stderr: '', timedOut: false }
  }
  return { runner, calls }
}

test('OperBox 解析：多筆 OperBoxInfo 取最新一筆；own 帶練度、all 只補 own=false', () => {
  const latest = findLatestOperBoxInfo(`${OLD_INFO}\n${NEW_INFO}\n`)
  assert.ok(latest)
  assert.equal(latest!.own_opers.length, 2)
  const importShape = operBoxToImport(latest!)
  assert.equal(importShape.length, 3)
  const own = importShape.filter(o => o.owned)
  assert.deepEqual(own.map(o => o.name), ['能天使', '砾'])
  assert.equal(own[0]!.elite, 2)
  assert.equal(own[0]!.level, 90)
  assert.equal(own[0]!.potential, 1)
  assert.deepEqual(importShape.find(o => o.name === '未擁有'), { name: '未擁有', rarity: null, elite: null, level: null, potential: null, owned: false })
})

test('guide_box_build：跑 maa run（OperBox 任務檔）→ 解析 asst.log → 匯入 box', async () => {
  const e = env()
  const { runner, calls } = runnerThatWrites(e.log, `${OLD_INFO}\n${NEW_INFO}\n`)
  MAA_EXEC_OVERRIDES.runner = runner
  const b = await boot({ runtime: 'adb', profile: PROFILE, guard: ARMED })
  try {
    const r = await b.call('guide_box_build', {})
    assert.equal(r.isError, false, JSON.stringify(r))
    const v = r.value as any
    assert.equal(v.ok, true, JSON.stringify(v))
    assert.equal(v.owned, 2)
    assert.equal(v.total, 3)
    assert.equal(v.source, 'maa-operbox')
    assert.equal(v.client_type, 'Txwy')
    assert.equal(v.exit_code, 0)
    assert.equal(v.address, SERIAL)
    assert.equal(v.profile, PROFILE)

    assert.equal(calls.length, 1)
    assert.equal(calls[0]![0], 'run')
    assert.match(calls[0]![1]!, /maa-tasks[\\/]operbox-/)
    assert.ok(!calls[0]![1]!.endsWith('.json'), 'maa run 的位置參數不帶副檔名')
    assert.deepEqual(calls[0]!.slice(2), ['-a', SERIAL, '-p', PROFILE])

    // 任務檔：client_type 由 server 推導（台服→Txwy），不是寫死別的值
    const task = JSON.parse(readFileSync(`${calls[0]![1]}.json`, 'utf8'))
    assert.equal(task.client_type, 'Txwy')
    assert.deepEqual(task.tasks, [{ type: 'OperBox' }])

    const roster = b.ctx.ark.store.getKv('ark.box.roster') as any
    assert.equal(roster.operators.length, 3)
    assert.equal(roster.operators.filter((o: any) => o.owned).length, 2)
    assert.equal(roster.operators.find((o: any) => o.name === '能天使').level, 90)
    assert.equal(roster.operators.find((o: any) => o.name === '未擁有').owned, false)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    e.restore()
    await b.dispose()
  }
})

test('guide_box_build：maa 失敗 → 明確錯誤＋請先回到主畫面，且不改 box', async () => {
  const e = env()
  const calls: string[][] = []
  MAA_EXEC_OVERRIDES.runner = async argv => {
    calls.push([...argv])
    return { ok: false, code: 1, stdout: '', stderr: 'OperBoxBegin retry 20/20\nError: OperBox failed', timedOut: false }
  }
  const b = await boot({ runtime: 'adb', profile: PROFILE, guard: ARMED })
  try {
    const r = await b.call('guide_box_build', {})
    const v = r.value as any
    assert.equal(v.ok, false)
    assert.match(v.reason, /OperBox 執行失敗|maa OperBox/)
    assert.match(v.hint, /回到遊戲主畫面/)
    assert.match(v.stderr_tail, /OperBoxBegin/)
    assert.equal(v.exit_code, 1)
    assert.equal(b.ctx.ark.store.getKv('ark.box.roster'), undefined)
    assert.equal(calls.length, 1)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    e.restore()
    await b.dispose()
  }
})

test('guide_box_build：asst.log 沒有 OperBoxInfo → 明確錯誤（不靜默成功）', async () => {
  const e = env()
  MAA_EXEC_OVERRIDES.runner = runnerThatWrites(e.log, 'random log line\nno operbox here\n').runner
  const b = await boot({ runtime: 'adb', profile: PROFILE, guard: ARMED })
  try {
    const v = (await b.call('guide_box_build', {})).value as any
    assert.equal(v.ok, false)
    assert.match(v.reason, /找不到 OperBoxInfo/)
    assert.match(v.hint, /主畫面/)
    assert.equal(b.ctx.ark.store.getKv('ark.box.roster'), undefined)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    e.restore()
    await b.dispose()
  }
})

test('guide_box_build：未武裝被 guard deny（不 spawn），且 tier=action', async () => {
  const e = env()
  const calls: string[][] = []
  MAA_EXEC_OVERRIDES.runner = async argv => { calls.push([...argv]); return { ok: true, code: 0, stdout: '', stderr: '', timedOut: false } }
  const b = await boot({ runtime: 'adb', profile: PROFILE, guard: {} })
  try {
    assert.equal(b.ctx.ark.toolDeclarations.get('guide_box_build')?.tier, 'action')
    const r = await b.call('guide_box_build', {})
    assert.equal(r.isError, true)
    assert.match(r.isError ? r.error.message : '', /\[ark-guard:not-armed\]/)
    assert.equal(calls.length, 0)
  } finally {
    delete MAA_EXEC_OVERRIDES.runner
    e.restore()
    await b.dispose()
  }
})
