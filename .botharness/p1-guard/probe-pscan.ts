// 一次性檢查（scratch）：證明 win32.test.ts 的 `!PS_SCAN.includes('明日方舟')` 失敗，是因為使用者
// 自己加的 UTF-8 註解出現在腳本字串裡，而不是把標題拼進腳本（實際仍從 $env:ARK_W32_TITLES 讀）。
import { PS_SCAN } from '../../src/ark-device/win32.ts'

const lines = PS_SCAN.split('\n').filter(l => l.includes('明日方舟'))
console.log('包含「明日方舟」的行：')
for (const l of lines) console.log('  |', l.trim())
console.log('其中是否為 PowerShell 字串字面量（單引號）：', PS_SCAN.includes("'明日方舟'"))
console.log('是否從環境變數讀標題：', PS_SCAN.includes('$env:ARK_W32_TITLES'))
