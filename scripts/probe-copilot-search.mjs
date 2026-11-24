#!/usr/bin/env node
/**
 * 最小探測腳本：MAA 作業站（copilot）有沒有「按關卡搜作業」的結構化端點？
 *
 * 規格硬規定：不確定的外部 API 先探測再寫程式碼，不得臆造端點。
 * 這支腳本只做 GET、可重複執行、輸出 JSON（方便貼進 docs/），不做任何寫入。
 *
 * 用法：
 *   node scripts/probe-copilot-search.mjs                    # 探測預設站點與候選端點
 *   node scripts/probe-copilot-search.mjs --site prts.maa.plus
 *   node scripts/probe-copilot-search.mjs --stage 1-7        # 指定關卡
 *   node scripts/probe-copilot-search.mjs --timeout 8000     # 每個請求逾時（ms）
 *   node scripts/probe-copilot-search.mjs --out probe.json   # 另存 JSON
 *
 * 注意：結果需要人工判讀；就算某個候選端點回 200，也要看內容是不是「按關卡搜尋的結果」。
 */

const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback
}
const STAGE = argOf('--stage', '1-7')
const TIMEOUT_MS = Number(argOf('--timeout', '8000'))
const OUT = argOf('--out', '')
const ONLY_SITE = argOf('--site', '')
const UA = 'ark-dsh-probe/0.1 (+https://github.com/bingtony7462-eng/ark-dsh; minimal GET probe)'

const ALL_SITES = ['https://prts.maa.plus', 'https://prts.plus']
const SITES = ONLY_SITE ? ALL_SITES.filter(s => s.includes(ONLY_SITE)) : ALL_SITES
if (SITES.length === 0) { console.error(`--site ${ONLY_SITE} 不在預設清單 ${ALL_SITES.join(' / ')}`); process.exit(2) }

const candidates = (stage) => [
  `/copilot/search?stage=${encodeURIComponent(stage)}`,
  `/copilot/search?keyword=${encodeURIComponent(stage)}`,
  `/copilot/query?stage=${encodeURIComponent(stage)}`,
  `/copilot/query?keyword=${encodeURIComponent(stage)}`,
  `/copilot/list?stage=${encodeURIComponent(stage)}`,
  `/api/copilot/search?stage=${encodeURIComponent(stage)}`,
  `/api/copilot/list?stage=${encodeURIComponent(stage)}`,
  `/api/v1/copilot/search?stage=${encodeURIComponent(stage)}`,
  `/search?type=copilot&keyword=${encodeURIComponent(stage)}`,
  '/copilot/get/1',
  '/robots.txt',
]

function headersOf(res) {
  const interesting = {}
  for (const [k, v] of res.headers) {
    if (/^(content-type|content-length|server|x-ratelimit|ratelimit|retry-after|access-control-allow-origin|location|cf-|x-powered-by)/i.test(k)) interesting[k] = v
  }
  return interesting
}

function safeJson(text) {
  try { return JSON.parse(text) } catch { return undefined }
}

/** 只做 GET；回傳 full text 供解析，輸出時會移除（避免 JSON 爆量）。 */
async function getOnce(url, timeoutMs, accept = 'application/json, text/html;q=0.8, */*;q=0.5') {
  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { method: 'GET', redirect: 'manual', signal: controller.signal, headers: { 'user-agent': UA, accept } })
    const buf = Buffer.from(await res.arrayBuffer())
    const text = buf.toString('utf8')
    return {
      url,
      ok: true,
      status: res.status,
      ms: Date.now() - started,
      headers: headersOf(res),
      bytes: buf.length,
      json_parseable: safeJson(text) !== undefined,
      body_preview: text.slice(0, 400).replace(/\s+/g, ' '),
      body_text: text.slice(0, 2_000_000),
    }
  } catch (e) {
    return { url, ok: false, status: null, ms: Date.now() - started, error: e?.name === 'AbortError' ? `timeout ${timeoutMs}ms` : String(e?.message ?? e) }
  } finally {
    clearTimeout(timer)
  }
}

/** 從 HTML/JS 找 API 路徑蛛絲馬跡（只是線索，仍然要實測）。 */
function extractHints(text) {
  const hits = new Set()
  for (const m of text.matchAll(/["'`](\/?(?:api\/|copilot\/|v\d+\/)[^"'`\s]{0,80})["'`]/g)) hits.add(m[1])
  for (const m of text.matchAll(/(?:baseURL|BASE_URL|apiBase|API_BASE)\s*[:=]\s*["'`]([^"'`]+)["'`]/g)) hits.add(`[base] ${m[1]}`)
  return [...hits].slice(0, 40)
}

const report = {
  tool: 'probe-copilot-search',
  generated_at: new Date().toISOString(),
  stage: STAGE,
  timeout_ms: TIMEOUT_MS,
  note: '只做 GET；200 不代表是「按關卡搜尋」端點，需人工判讀 body_preview / json_parseable。',
  sites: [],
}

for (const base of SITES) {
  const site = { base, root: null, hints: [], probes: [] }
  console.error(`# probing ${base}`)
  site.root = await getOnce(`${base}/`, TIMEOUT_MS, 'text/html, application/xhtml+xml, application/json;q=0.8, */*;q=0.5')
  if (site.root.ok && site.root.status === 200) {
    const html = site.root.body_text
    const scripts = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/g)].map(m => m[1]).slice(0, 3)
    for (const src of scripts) {
      const u = src.startsWith('http') ? src : `${base}${src.startsWith('/') ? '' : '/'}${src}`
      const js = await getOnce(u, TIMEOUT_MS, 'application/javascript, text/javascript, */*')
      site.hints.push({ script: u, status: js.status, bytes: js.bytes ?? null, api_hints: js.ok ? extractHints(js.body_text || '') : [] })
    }
  }
  for (const path of candidates(STAGE)) site.probes.push(await getOnce(`${base}${path}`, TIMEOUT_MS))
  report.sites.push(site)
}

function stripInternal(node) {
  if (Array.isArray(node)) { for (const item of node) stripInternal(item); return }
  if (node && typeof node === 'object') {
    delete node.body_text
    for (const v of Object.values(node)) stripInternal(v)
  }
}
stripInternal(report)

const json = JSON.stringify(report, null, 2)
if (OUT) {
  const { writeFileSync } = await import('node:fs')
  writeFileSync(OUT, json + '\n')
  console.error(`# wrote ${OUT}`)
}
console.log(json)
