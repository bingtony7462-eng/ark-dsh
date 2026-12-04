/**
 * 跨平台（含 Windows）的程序樹終止測試：子程序與孫程序都用 node 本身，不依賴 bash。
 * Windows 上走 taskkill /T /F，POSIX 走程序群組。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultRunner, killTreeNow } from '../src/shared/runner.ts'

const alive = (p: number) => { try { process.kill(p, 0); return true } catch { return false } }
async function waitDead(p: number, ms = 5000) {
  for (let t = 0; t < ms; t += 50) { if (!alive(p)) return true; await new Promise(r => setTimeout(r, 50)) }
  return !alive(p)
}

/** 父程序啟動一個孫程序（都睡 60 秒），把孫程序 pid 寫進檔案。 */
function parentScript(pidFile: string): string[] {
  const grand = 'setTimeout(() => {}, 60000)'
  const parent = `const { spawn } = require('node:child_process');
const c = spawn(process.execPath, ['-e', ${JSON.stringify(grand)}], { stdio: 'ignore' });
require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
setTimeout(() => {}, 60000)`
  return ['-e', parent]
}

async function waitFile(p: string) {
  for (let i = 0; i < 100 && !existsSync(p); i++) await new Promise(r => setTimeout(r, 50))
  return Number(readFileSync(p, 'utf8'))
}

test('defaultRunner 逾時：終止整棵程序樹（含孫程序）', async () => {
  const pidFile = join(mkdtempSync(join(tmpdir(), 'runner-')), 'grand.pid')
  let grand = 0
  const p = defaultRunner(process.execPath, parentScript(pidFile), { timeoutMs: 1500 })
  grand = await waitFile(pidFile)
  const out = await p
  assert.equal(out.timed_out, true)
  assert.equal(out.killed_tree, true)
  assert.equal(await waitDead(grand), true, '孫程序必須一起被終止')
})

test('killTreeNow：同步終止整棵程序樹（卸載 / 結束時用）', async () => {
  const pidFile = join(mkdtempSync(join(tmpdir(), 'runner-')), 'grand.pid')
  let pid = 0
  const p = defaultRunner(process.execPath, parentScript(pidFile), { timeoutMs: 60_000, onSpawn: x => { pid = x } })
  const grand = await waitFile(pidFile)
  assert.ok(pid > 0 && alive(pid) && alive(grand))
  assert.equal(killTreeNow(pid), true)
  await p
  assert.equal(await waitDead(pid), true)
  assert.equal(await waitDead(grand), true, '孫程序必須一起被終止')
})
