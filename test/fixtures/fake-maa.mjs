#!/usr/bin/env node
/**
 * 模擬 maa-cli v0.7.5（跨平台 Node 替身，取代原本的 fake-maa.sh）。
 * 輸出取自 maa-dsh-skill references/cli/commands.md；--help 直接讀同目錄的
 * maa-help-v0.7.5.txt，保證和解析測試用的是同一份基準。
 * 零網路、不呼叫真的 MAA；未知子命令一律拒絕（exit 97），避免測試誤觸真實 maa。
 */
import { appendFileSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
if (process.env.FAKE_MAA_LOG) { try { appendFileSync(process.env.FAKE_MAA_LOG, args.join(' ') + '\n') } catch { /* ignore */ } }
const first = args[0]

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
    // 支援 'dir config'：測試可用 FAKE_MAA_CONFIG 指向臨時 config 目錄（放 profiles/<name>.toml）
    process.stdout.write(`${process.env.FAKE_MAA_CONFIG ?? '/tmp/fake-maa-config'}\n`)
    break
  default:
    process.stderr.write(`fake-maa: refusing to run '${args.join(' ')}' in tests\n`)
    process.exit(97)
}
