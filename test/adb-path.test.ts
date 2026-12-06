import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempDir } from './helpers.ts'
import { extraAdbCandidates } from '../src/ark-device/adb-path.ts'
import { AdbBackend } from '../src/ark-device/backends.ts'

/**
 * 跨平台 adb 替身：寫成 .mjs，由 shared/command.ts 的 runCommand 改用 node 執行（Windows 也能跑，不靠 sh）。
 * 只模仿 `adb devices` 的輸出與離開碼；零網路、不碰真實裝置。
 */
function fakeAdb(dir: string, name: string, opts: { devices?: string; fail?: string }): string {
  const p = join(dir, `${name}.mjs`)
  const body = opts.fail !== undefined
    ? `process.stderr.write(${JSON.stringify(opts.fail + '\n')}); process.exitCode = 1`
    : `process.stdout.write(${JSON.stringify(`List of devices attached\n${opts.devices ?? ''}\n`)}); process.exitCode = 0`
  writeFileSync(p, `${body}\n`)
  return p
}

test('extraAdbCandidates：Windows 找到 MuMu 12 新版 nx_main 與舊版 shell 的 adb，忽略非 MuMu 資料夾', () => {
  const pf = makeTempDir('ark-pf-')
  for (const rel of [['MuMuPlayer', 'nx_main'], ['MuMuPlayer-12.0', 'shell'], ['CloudMusic', 'shell']]) {
    const d = join(pf, 'Netease', ...rel)
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'adb.exe'), 'stub')
  }
  const local = makeTempDir('ark-local-')
  const c = extraAdbCandidates('win32', { ProgramFiles: pf, LOCALAPPDATA: local })
  assert.ok(c.includes(join(pf, 'Netease', 'MuMuPlayer', 'nx_main', 'adb.exe')), JSON.stringify(c))
  assert.ok(c.includes(join(pf, 'Netease', 'MuMuPlayer-12.0', 'shell', 'adb.exe')), JSON.stringify(c))
  assert.ok(!c.some(p => p.includes('CloudMusic')), JSON.stringify(c))
})

test('AdbBackend：預設 adb 無法啟動時改用候選路徑，並提示 maa-cli profile 也要設 adb_path', async () => {
  const dir = makeTempDir('ark-adb-')
  const ok = fakeAdb(dir, 'adb', { devices: '127.0.0.1:16384\tdevice' })
  const b = new AdbBackend({ adbPath: 'ark-missing-adb-xyz', serial: '127.0.0.1:16384', fallbackPaths: [ok] })
  const p = await b.probe(AbortSignal.timeout(10_000))
  assert.equal(p.connected, true, JSON.stringify(p))
  assert.equal((p.detail as any).adb_path, ok)
  assert.equal((p.detail as any).adb_auto_detected, true)
  assert.match(String((p.detail as any).maa_cli_hint), /adb_path = '/)
  assert.equal(b.adbPath, ok)
})

test('AdbBackend：adb 能啟動但回報錯誤時不換路徑（不掩蓋真實錯誤）', async () => {
  const dir = makeTempDir('ark-adb-')
  const bad = fakeAdb(dir, 'adb-bad', { fail: 'daemon not running' })
  const good = fakeAdb(dir, 'adb-good', { devices: '127.0.0.1:16384\tdevice' })
  const p = await new AdbBackend({ adbPath: bad, serial: '127.0.0.1:16384', fallbackPaths: [good] }).probe(AbortSignal.timeout(10_000))
  assert.equal(p.connected, false)
  assert.equal((p.detail as any).adb_path, bad)
  assert.deepEqual((p.detail as any).adb_tried, [bad])
})

test('AdbBackend：全部候選都無法啟動時如實回報試過哪些路徑', async () => {
  const p = await new AdbBackend({ adbPath: 'ark-missing-adb-xyz', serial: '', fallbackPaths: ['ark-missing-adb-2'] }).probe(AbortSignal.timeout(10_000))
  assert.equal(p.connected, false)
  assert.match(String(p.error), /找不到可執行的 adb/)
  assert.deepEqual((p.detail as any).adb_tried, ['ark-missing-adb-xyz', 'ark-missing-adb-2'])
})

test('AdbBackend.resolveAdbPath：給 device_tap/swipe 用，未探測過也會先找出能啟動的候選；沒有候選就回設定值', async () => {
  const dir = makeTempDir('ark-adb-')
  const ok = fakeAdb(dir, 'adb', { devices: '' })
  assert.equal(await new AdbBackend({ adbPath: 'ark-missing-adb-xyz', serial: '', fallbackPaths: [ok] }).resolveAdbPath(AbortSignal.timeout(10_000)), ok)
  assert.equal(await new AdbBackend({ adbPath: 'C:/custom/adb.exe', serial: '', fallbackPaths: [] }).resolveAdbPath(AbortSignal.timeout(10_000)), 'C:/custom/adb.exe')
})
