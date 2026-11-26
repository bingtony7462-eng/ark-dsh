const BASE = 'https://prts.maa.plus'
const UA = 'ark-dsh-probe/0.1 (minimal probe)'
const out = []

async function hit(method, path, body, accept = 'application/json') {
  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const res = await fetch(BASE + path, {
      method,
      signal: controller.signal,
      headers: { 'user-agent': UA, accept, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    out.push({ method, path, status: res.status, ms: Date.now() - started, bytes: Buffer.byteLength(text), ct: res.headers.get('content-type'), body: text.slice(0, 300) })
  } catch (e) {
    out.push({ method, path, error: e?.name === 'AbortError' ? 'timeout' : String(e?.message ?? e) })
  } finally { clearTimeout(timer) }
}

await hit('POST', '/copilot/query', { page: 1, limit: 2 })
await hit('POST', '/copilot/query', { page: 1, limit: 2, stage_name: '1-7' })
await hit('GET', '/copilot/get?copilot_id=1')
await hit('GET', '/copilot/search?keyword=1-7')
await hit('GET', '/copilot/list?page=1')
await hit('GET', '/copilot/get/1')
await hit('GET', '/copilot/query?page=1&limit=2&level_keyword=1-7')
console.log(JSON.stringify(out, null, 2))
