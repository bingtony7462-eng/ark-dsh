#!/usr/bin/env node
/**
 * 最小探測腳本：企鵝物流（penguin-stats.io）材料掉落統計 API。
 *
 * 規格硬規定：不確定的外部 API 先探測再寫程式碼。
 * 這支腳本只做 GET、可重複執行、輸出 JSON；不送任何使用者資料。
 *
 * 用法：
 *   node scripts/probe-penguin-stats.mjs
 *   node scripts/probe-penguin-stats.mjs --out probe.json
 *
 * 已知（2026-11 實測）：server=CN/JP/KR/US 可用；server=TW → 400（台服沒有統計）。
 */
const argv = process.argv.slice(2)
const argOf = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d }
const OUT = argOf('--out', '')
const UA = 'ark-dsh-probe/0.1 (+https://github.com/bingtony7462-eng/ark-dsh; minimal GET probe)'
const BASE = 'https://penguin-stats.io/PenguinStats/api/v2'

const urls = [
  `${BASE}/items`,
  `${BASE}/stages?server=CN`,
  `${BASE}/result/matrix?server=CN&show_closed_zones=false`,
  `${BASE}/result/matrix?server=TW&show_closed_zones=false`,
]

const report = { tool: 'probe-penguin-stats', generated_at: new Date().toISOString(), note: '只做 GET；server=TW 預期 400（台服沒有企鵝物流統計）', probes: [] }

for (const url of urls) {
  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  const entry = { url }
  try {
    const res = await fetch(url, { method: 'GET', signal: controller.signal, headers: { 'user-agent': UA, accept: 'application/json' } })
    const buf = Buffer.from(await res.arrayBuffer())
    const text = buf.toString('utf8')
    entry.status = res.status
    entry.ms = Date.now() - started
    entry.bytes = buf.length
    entry.content_type = res.headers.get('content-type')
    entry.server = res.headers.get('server')
    entry.rate_limit = Object.fromEntries([...res.headers].filter(([k]) => /ratelimit|retry-after/i.test(k)))
    let json
    try { json = JSON.parse(text) } catch { json = undefined }
    entry.json = json !== undefined
    if (Array.isArray(json)) {
      entry.shape = 'array'
      entry.length = json.length
      entry.sample_keys = json[0] && typeof json[0] === 'object' ? Object.keys(json[0]).slice(0, 20) : null
      entry.sample = JSON.stringify(json[0]).slice(0, 300)
    } else if (json && typeof json === 'object') {
      entry.shape = Object.keys(json).slice(0, 10)
      if (Array.isArray(json.matrix)) { entry.matrix_length = json.matrix.length; entry.sample = JSON.stringify(json.matrix[0]).slice(0, 300) }
      else entry.sample = text.slice(0, 300)
    } else {
      entry.sample = text.slice(0, 300)
    }
  } catch (e) {
    entry.error = e?.name === 'AbortError' ? 'timeout 15000ms' : String(e?.message ?? e)
  } finally { clearTimeout(timer) }
  report.probes.push(entry)
  console.error(`# ${url} → ${entry.status ?? entry.error} ${entry.bytes ?? ''}B ${entry.ms}ms`)
}

const json = JSON.stringify(report, null, 2)
if (OUT) { const { writeFileSync } = await import('node:fs'); writeFileSync(OUT, json + '\n'); console.error(`# wrote ${OUT}`) }
console.log(json)
