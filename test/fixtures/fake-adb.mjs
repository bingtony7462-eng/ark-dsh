#!/usr/bin/env node
/**
 * 模擬 adb（跨平台 Node 替身，取代原本的 fake-adb.sh）。
 * 環境變數：FAKE_ADB_DEVICES 控制裝置清單（等同 `adb devices` 的內容行），
 *           FAKE_ADB_PNG 指向 exec-out screencap -p 要回傳的 PNG。
 * 零網路、不碰真實裝置；只模仿 adb 的輸出格式與離開碼。
 *
 * 注意：寫完 stdout 後不可直接 process.exit()。POSIX 上 stdout 管線是非同步寫入，
 * 立刻 exit 會截斷大型輸出（例如 PNG）；Windows 管線是同步的所以不會發生。
 * 這裡改用 process.exitCode，讓 Node 寫完再自然結束。
 */
import { readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const out = s => process.stdout.write(s)

function main() {
  if (args[0] === 'devices') {
    out('List of devices attached\n')
    if (process.env.FAKE_ADB_DEVICES) out(`${process.env.FAKE_ADB_DEVICES}\n`)
    return 0
  }

  if (args[0] === '-s') args.splice(0, 2)
  if (args[0] === 'exec-out' && args[1] === 'screencap' && args[2] === '-p') {
    const png = process.env.FAKE_ADB_PNG
    if (!png) {
      process.stderr.write('fake-adb: FAKE_ADB_PNG is not set\n')
      return 1
    }
    process.stdout.write(readFileSync(png))
    return 0
  }

  process.stderr.write(`fake-adb: unsupported ${args.join(' ')}\n`)
  return 1
}

process.exitCode = main()
