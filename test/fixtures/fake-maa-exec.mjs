#!/usr/bin/env node
/**
 * 模擬「真的會執行」的 maa-cli（ark-auto 的逾時/停止/程序樹測試用）。
 * 對應上游 test/fixtures/fake-maa-exec.sh 的 Node 等價物（Windows 沒有 bash）。
 *
 * 探測指令與 fake-maa.mjs 相同；fight / run / startup 依 FAKE_MAA_MODE：
 *   hang      啟動一個子程序並等待，用來驗證整棵程序樹被終止（子程序 pid 寫到 FAKE_MAA_CHILD）
 *   complete  印出 maa-cli 格式的 Summary 後結束
 */
import { appendFileSync, readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
if (process.env.FAKE_MAA_LOG) {
  try { appendFileSync(process.env.FAKE_MAA_LOG, args.join(' ') + '\n') } catch { /* ignore */ }
}
const first = args[0]
const SUMMARY = `Summary
----------------------------------------
[Fight] 10:00:00 - 10:01:05 (1m 5s) Completed
Fight 1-7 1 times, drops:
1. 固源岩 × 2
total drops: 固源岩 × 2
`

switch (first) {
  case '--version':
  case '-V':
    process.stdout.write('maa-cli v0.7.5\n')
    break
  case 'version':
    process.stdout.write('maa-cli v0.7.5\nMaaCore v6.16.8\n')
    break
  case '--help':
  case '-h':
    process.stdout.write(readFileSync(join(here, 'maa-help-v0.7.5.txt')))
    break
  case 'dir':
    process.stdout.write(`${process.env.FAKE_MAA_CONFIG ?? '/tmp/fake-maa-config'}\n`)
    break
  case 'fight':
  case 'run':
  case 'startup': {
    const mode = process.env.FAKE_MAA_MODE
    if (mode === 'complete') {
      process.stdout.write(SUMMARY)
      break
    }
    if (mode === 'hang') {
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true })
      if (process.env.FAKE_MAA_CHILD && child.pid) {
        try { appendFileSync(process.env.FAKE_MAA_CHILD, String(child.pid)) } catch { /* ignore */ }
      }
      const keepAlive = setInterval(() => {}, 1000)
      const stop = () => { clearInterval(keepAlive); try { child.kill('SIGKILL') } catch { /* ignore */ } process.exit(143) }
      process.once('SIGTERM', stop)
      process.once('SIGINT', stop)
      break
    }
    process.stderr.write('fake-maa-exec: FAKE_MAA_MODE 未設定\n')
    process.exit(98)
  }
  default:
    process.stderr.write(`fake-maa-exec: refusing '${args.join(' ')}'\n`)
    process.exit(97)
}
