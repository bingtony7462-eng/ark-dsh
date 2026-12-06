import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { extraAdbCandidates } from '../src/ark-device/adb-path.ts'
import { AdbBackend } from '../src/ark-device/backends.ts'

const posix = process.platform !== 'win32'

function fakeAdb(dir: string, name: string, body: string): string {
  const p = join(dir, name)
  writeFileSync(p, `#!/bin/sh\n${body}\n`)
  chmodSync(p, 0o755)
  return p
}

test('extraAdbCandidates：Windows 找到 MuMu 12 新版 nx_main 與舊版 shell 的 adb，忽略非 MuMu 資料夾', () => {
  const pf = mkdtempSync(join(tmpdir(), 'ark-pf-'))
  for (const rel of [['MuMuPlayer', 'nx_main'], ['MuMuPlayer-12.0', 'shell'], ['CloudMusic', 'shell']]) {
    const d = join(pf, 'Netease', ...rel)
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'adb.exe'), 'stub')
  }
  const local = mkdtempSync(join(tmpdir(), 'ark-local-'))
  const c = extraAdbCandidates('win32', { ProgramFiles: pf, LOCALAPPDATA: local })
  assert.ok(c.includes(join(pf, 'Netease', 'MuMuPlayer', 'nx_main', 'adb.exe')), JSON.stringify(c))
  assert.ok(c.includes(join(pf, 'Netease', 'MuMuPlayer-12.0', 'shell', 'adb.exe')), JSON.stringify(c))
  assert.ok(!c.some(p => p.includes('CloudMusic')), JSON.stringify(c))
})

test('AdbBackend：預設 adb 無法啟動時改用候選路徑，並提示 maa-cli profile 也要設 adb_path', { skip: !posix }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ark-adb-'))
  const ok = fakeAdb(dir, 'adb', `printf 'List of devices attached\\n127.0.0.1:16384\\tdevice\\n'`)
  const b = new AdbBackend({ adbPath: 'ark-missing-adb-xyz', serial: '127.0.0.1:16384', fallbackPaths: [ok] })
  const p = await b.probe(AbortSignal.timeout(10_000))
  assert.equal(p.connected, true, JSON.stringify(p))
  assert.equal((p.detail as any).adb_path, ok)
  assert.equal((p.detail as any).adb_auto_detected, true)
  assert.match(String((p.detail as any).maa_cli_hint), /adb_path = '/)
  assert.equal(b.adbPath, ok)
})

test('AdbBackend：adb 能啟動但回報錯誤時不換路徑（不掩蓋真實錯誤）', { skip: !posix }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ark-adb-'))
  const bad = fakeAdb(dir, 'adb-bad', `echo 'daemon not running' >&2; exit 1`)
  const good = fakeAdb(dir, 'adb-good', `printf 'List of devices attached\\n127.0.0.1:16384\\tdevice\\n'`)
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
