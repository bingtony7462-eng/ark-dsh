#!/usr/bin/env node
/**
 * 模擬 adb（跨平台 Node 替身，取代原本的 fake-adb.sh）。
 * 環境變數：FAKE_ADB_DEVICES 控制裝置清單（等同 `adb devices` 的內容行），
 *           FAKE_ADB_PNG 指向 exec-out screencap -p 要回傳的 PNG。
 * 零網路、不碰真實裝置；只模仿 adb 的輸出格式與離開碼。
 */
import { readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const out = s => process.stdout.write(s)

if (args[0] === 'devices') {
  out('List of devices attached\n')
  if (process.env.FAKE_ADB_DEVICES) out(`${process.env.FAKE_ADB_DEVICES}\n`)
  process.exit(0)
}

if (args[0] === '-s') args.splice(0, 2)
if (args[0] === 'exec-out' && args[1] === 'screencap' && args[2] === '-p') {
  const png = process.env.FAKE_ADB_PNG
  if (!png) {
    process.stderr.write('fake-adb: FAKE_ADB_PNG is not set\n')
    process.exit(1)
  }
  process.stdout.write(readFileSync(png))
  process.exit(0)
}

process.stderr.write(`fake-adb: unsupported ${args.join(' ')}\n`)
process.exit(1)
