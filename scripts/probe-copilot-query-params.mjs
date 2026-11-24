#!/usr/bin/env node
/**
 * 第二段探測：驗證 `GET /copilot/query` 到底吃哪些參數（stage/level/keyword/page/limit），
 * 以及結果是否真的按關卡過濾。只做 GET、可重複執行、輸出 JSON。
 *
 * 用法：node scripts/probe-copilot-query-params.mjs [--base https://prts.maa.plus] [--stage 1-7]
 */
const argv = process.argv.slice(2)
const argOf = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
const BASE = argOf('--base', 'https://prts.maa.plus').replace(/\/$/, '')
const STAGE = argOf('--stage', '1-7')
const UA = 'ark-dsh-probe/0.1 (+https://github.com/bingtony7462-eng/ark-dsh; minimal GET probe)'

const cases = [
  { name: 'no params', path: '/copilot/query' },
  { name: 'page=1&limit=5', path: '/copilot/query?page=1&limit=5' },
  { name: `stage=${STAGE}`, path: `/copilot/query?stage=${encodeURIComponent(STAGE)}` },
  { name: `level=${STAGE}`, path: `/copilot/query?level=${encodeURIComponent(STAGE)}` },
  { name: `keyword=${STAGE}`, path: `/copilot/query?keyword=${encodeURIComponent(STAGE)}` },
  { name: `query=${STAGE}`, path: `/copilot/query?query=${encodeURIComponent(STAGE)}` },
  { name: 'stage=NOT-A-STAGE-999', path: '/copilot/query?stage=NOT-A-STAGE-999' },
  { name: 'page=2&limit=5', path: '/copilot/query?page=2&limit=5' },
  { name: 'limit=500', path: '/copilot/query?limit=500' },
]

const out = { tool: 'probe-copilot-query-params', generated_at: new Date().toISOString(), base: BASE, stage: STAGE, cases: [] }

for (const c of cases) {
  const url = BASE + c.path
  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  const entry = { name: c.name, url }
  try {
    const res = await fetch(url, { method: 'GET', signal: controller.signal, headers: { 'user-agent': UA, accept: 'application/json' } })
    const text = await res.text()
    entry.status = res.status
    entry.ms = Date.now() - started
    entry.bytes = Buffer.byteLength(text)
    entry.rate_limit_headers = Object.fromEntries([...res.headers].filter(([k]) => /ratelimit|retry-after/i.test(k)))
    let json
    try { json = JSON.parse(text) } catch { json = null }
    entry.json = !!json
    if (json) {
      const data = json.data ?? {}
      entry.status_code = json.status_code
      entry.total = data.total ?? null
      entry.page = data.page ?? null
      entry.has_next = data.has_next ?? null
      entry.items = Array.isArray(data.data) ? data.data.length : null
      const first = Array.isArray(data.data) ? data.data[0] : null
      if (first) {
        entry.first = { id: first.id, views: first.views, upload_time: first.upload_time, uploader: first.uploader }
        if (typeof first.content === 'string') {
          try {
            const doc = JSON.parse(first.content)
            entry.first.doc = { stage_name: doc.stage_name ?? null, title: doc.doc?.title ?? null, actions: Array.isArray(doc.actions) ? doc.actions.length : null }
          } catch { entry.first.doc_parse_error = true }
        }
      }
    } else {
      entry.body_preview = text.slice(0, 200).replace(/\s+/g, ' ')
    }
  } catch (e) {
    entry.error = e?.name === 'AbortError' ? 'timeout 8000ms' : String(e?.message ?? e)
  } finally { clearTimeout(timer) }
  out.cases.push(entry)
  console.error(`# ${c.name}: status=${entry.status ?? entry.error} total=${entry.total ?? '-'} first=${JSON.stringify(entry.first?.doc ?? null)}`)
}

console.log(JSON.stringify(out, null, 2))
