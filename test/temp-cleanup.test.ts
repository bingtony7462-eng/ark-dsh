/**
 * 測試不應該在 %TEMP% 留下垃圾：boot() 自己建的 dataDir 要由 dispose 刪掉，
 * makePng() 這類 helper 建的目錄由 process exit hook（或 cleanupTempDirs）收拾。
 * 只清本 process 建的東西，不碰別人的 %TEMP%。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { boot, cleanupTempDirs, makePng, pendingTempDirs } from './helpers.ts'

test('測試 helper：boot() 建的 dataDir 在 dispose 後立刻消失', async () => {
  const b = await boot({ runtime: 'unset' })
  const dir = b.dataDir
  assert.ok(existsSync(dir), 'boot 應該建出 dataDir')
  await b.dispose()
  assert.equal(existsSync(dir), false, 'dispose 之後 dataDir 不得殘留')
  assert.ok(!pendingTempDirs().includes(dir), '也不該留在待清理清單')
})

test('測試 helper：沙箱 TEMP 下跑一輪 boot+dispose 不留任何 ark-* 殘留', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'ark-sandbox-'))
  const prev = process.env.ARK_TEST_TMP
  process.env.ARK_TEST_TMP = sandbox
  try {
    // makePng 會建 ark-png-*；boot 會建 ark-data-*；兩者都必須被收拾
    const png = makePng(64, 32, () => [1, 2, 3])
    assert.ok(png.startsWith(sandbox), 'makePng 應建在沙箱 TEMP 內')
    const b = await boot({ runtime: 'unset' })
    assert.ok(b.dataDir.startsWith(sandbox), 'boot 建立的 dataDir 應在沙箱 TEMP 內')
    await b.dispose()
    assert.equal(existsSync(b.dataDir), false)
    cleanupTempDirs()
    assert.deepEqual(readdirSync(sandbox), [], '沙箱裡不得留下任何殘留目錄')
    assert.deepEqual(pendingTempDirs(), [])
  } finally {
    if (prev === undefined) delete process.env.ARK_TEST_TMP
    else process.env.ARK_TEST_TMP = prev
    cleanupTempDirs()
    rmSync(sandbox, { recursive: true, force: true })
  }
})
