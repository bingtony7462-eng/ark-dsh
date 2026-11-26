/**
 * L3：B 站影片簡介＋置頂評論 → 抽出作業碼候選（給 maa_copilot 用）。
 *
 * 實測事實（2026-11-26，見 docs/bilibili-l3-probe.md）：
 *   - `GET api.bilibili.com/x/web-interface/view` **不要自訂 User-Agent**（Node fetch 預設）：
 *     預設 UA → 200 / code:0；改 Chrome UA → 412。
 *   - `GET api.bilibili.com/x/v2/reply/main` **要帶瀏覽器 UA**：預設 UA → code:-352；Chrome UA → code:0。
 *   - 置頂在 `data.top_replies[].content.message`（member.top=true）；UP 主置頂另有 `data.upper.top`。
 *   - 樣本 BV1Ac411U7d4 的 desc / 置頂都含 `maa://31061`；maa-cli 0.7.8 起建議 `prts://`，兩種都抓。
 *
 * 安全：只允許 api.bilibili.com；從輸入解析 BV/av 後自己組 URL（不接受任意 host）；不帶 cookie、不送使用者資料。
 * 測試不得真連網：注入 `GUIDE_FETCH_OVERRIDES.fetch`。
 */
export const BILI_API_BASE = 'https://api.bilibili.com'
export const BILI_TIMEOUT_MS = 8000
export const BILI_BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'
const ALLOWED_VIDEO_HOSTS = new Set(['bilibili.com', 'www.bilibili.com', 'm.bilibili.com'])
const RISK_CODES = new Set([-352, 12002])

export interface BiliFetchResponse { status: number; ok?: boolean; text(): Promise<string> }
export type BiliFetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal; redirect?: 'error' | 'manual' }) => Promise<BiliFetchResponse>
export const GUIDE_FETCH_OVERRIDES: { fetch?: BiliFetchLike } = {}

export interface ParsedVideo { bvid?: string; aid?: number }

export function parseVideoInput(input: string): ParsedVideo | { error: string } {
  const raw = String(input ?? '').trim()
  if (!raw) return { error: '請給 BV 號、av 號或 bilibili.com 影片連結' }
  if (/^BV[0-9A-Za-z]{10}$/.test(raw)) return { bvid: raw }
  if (/^av(\d+)$/i.test(raw)) return { aid: Number(raw.slice(2)) }
  if (/^\d+$/.test(raw)) return { aid: Number(raw) }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    let url: URL
    try { url = new URL(raw) } catch { return { error: `無法解析連結：${raw}` } }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return { error: `只接受 http(s) 的 bilibili 影片連結，收到 ${url.protocol}` }
    if (!ALLOWED_VIDEO_HOSTS.has(url.hostname.toLowerCase())) return { error: `不接受這個主機：${url.hostname}；只接受 bilibili.com 的影片連結，或直接給 BV／av 號` }
    const mBv = /\/video\/(BV[0-9A-Za-z]{10})/.exec(url.pathname)
    if (mBv) return { bvid: mBv[1]! }
    const mAv = /\/video\/av(\d+)/i.exec(url.pathname)
    if (mAv) return { aid: Number(mAv[1]) }
    const qBv = url.searchParams.get('bvid')
    if (qBv && /^BV[0-9A-Za-z]{10}$/.test(qBv)) return { bvid: qBv }
    const qAid = url.searchParams.get('aid')
    if (qAid && /^\d+$/.test(qAid)) return { aid: Number(qAid) }
    return { error: '連結裡找不到 BV 號或 av 號（支援 /video/BV…、/video/av…）' }
  }
  return { error: `無法辨識的輸入：${raw}；請給 BV 號、av 號或 bilibili.com/video/… 連結` }
}

export function viewUrl(v: ParsedVideo): string {
  return v.bvid ? `${BILI_API_BASE}/x/web-interface/view?bvid=${encodeURIComponent(v.bvid)}` : `${BILI_API_BASE}/x/web-interface/view?aid=${v.aid}`
}

export function replyUrl(aid: number): string {
  return `${BILI_API_BASE}/x/v2/reply/main?type=1&oid=${aid}&mode=3`
}

export interface ExtractedCode { code: string; source: 'desc' | 'top_comment'; author: string | null }

/** 從文字抽 prts:// 或 maa:// 作業碼；中文標點（，。；、）與括號要斷乾淨。 */
export function extractCodes(text: string, source: 'desc' | 'top_comment', author: string | null): ExtractedCode[] {
  if (!text) return []
  const out: ExtractedCode[] = []
  for (const m of text.matchAll(/(?:prts|maa):\/\/[^\s，。；、）)]+/g)) {
    const code = m[0].replace(/[.,;:!?'"」』】》>]+$/u, '')
    if (code) out.push({ code, source, author })
  }
  return out
}

export interface BiliFetchRecord { url: string; status: number | null; ok: boolean }

export interface BiliRiskControl { endpoint: 'view' | 'reply'; status: number | null; code: number | null; message: string }

export interface BiliVideoMeta { bvid: string | null; aid: number | null; title: string | null; owner: string | null; pubdate: number | null }

export interface BiliResult {
  ok: boolean
  todo: false
  reason: string | null
  video: BiliVideoMeta | null
  codes: ExtractedCode[]
  fetches: BiliFetchRecord[]
  risk_control?: BiliRiskControl
  hint: string | null
}

interface JsonGet {
  status: number
  json: any | null
  error: string | null
}

async function getJson(url: string, opts: { headers: Record<string, string>; fetcher: BiliFetchLike; timeoutMs: number }): Promise<JsonGet> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs)
  try {
    const res = await opts.fetcher(url, { headers: opts.headers, signal: controller.signal, redirect: 'error' })
    const text = await res.text()
    let json: any = null
    try { json = JSON.parse(text) } catch { json = null }
    return { status: res.status, json, error: json === null ? '回應不是 JSON' : null }
  } catch (e) {
    return { status: 0, json: null, error: (e as Error)?.name === 'AbortError' ? `逾時（${opts.timeoutMs}ms）` : `連線失敗：${(e as Error).message}` }
  } finally {
    clearTimeout(timer)
  }
}

function riskOf(endpoint: 'view' | 'reply', got: JsonGet): BiliRiskControl | null {
  if (got.status === 412) return { endpoint, status: 412, code: null, message: 'HTTP 412（B 站風控）' }
  const code = typeof got.json?.code === 'number' ? got.json.code : null
  if (code !== null && RISK_CODES.has(code)) return { endpoint, status: got.status, code, message: `B 站風控 code ${code}（${got.json?.message ?? ''}）` }
  return null
}

export async function fetchBiliGuides(input: string, opts: { fetcher?: BiliFetchLike; timeoutMs?: number } = {}): Promise<BiliResult> {
  const fetcher = opts.fetcher ?? GUIDE_FETCH_OVERRIDES.fetch ?? ((url, init) => fetch(url, init))
  const timeoutMs = Math.max(1000, Math.min(30_000, Math.trunc(opts.timeoutMs ?? BILI_TIMEOUT_MS)))
  const base: BiliResult = { ok: false, todo: false, reason: null, video: null, codes: [], fetches: [], hint: null }
  const parsed = parseVideoInput(input)
  if ('error' in parsed) return { ...base, reason: parsed.error, hint: '輸入可以貼整條 bilibili.com/video/BV… 連結，或只給 BV 號／av 號' }

  const fetches: BiliFetchRecord[] = []
  // 1) 影片資訊：不自訂 UA（實測自訂 Chrome UA 會 412）
  const vu = viewUrl(parsed)
  const view = await getJson(vu, { headers: { accept: 'application/json' }, fetcher, timeoutMs })
  fetches.push({ url: vu, status: view.status || null, ok: view.status === 200 && view.json?.code === 0 })
  const viewRisk = riskOf('view', view)
  if (viewRisk) {
    return { ...base, fetches, risk_control: viewRisk, reason: 'B 站風控', hint: '先稍後重試；或直接把影片簡介文字貼給我看，我用文字抽作業碼' }
  }
  if (!view.json) return { ...base, fetches, reason: `影片資訊取得失敗：${view.error ?? '不是 JSON'}（HTTP ${view.status}）`, hint: '確認連結是公開影片；被刪除或需要登入的影片抓不到' }
  const code = view.json.code
  if (code !== 0) {
    const msg = String(view.json.message ?? '')
    if (RISK_CODES.has(code)) return { ...base, fetches, risk_control: { endpoint: 'view', status: view.status, code, message: msg || 'B 站風控' }, reason: 'B 站風控', hint: '稍後重試，或直接貼簡介文字' }
    return { ...base, fetches, reason: `影片資訊 code ${code}：${msg || '未知錯誤'}`, hint: '影片可能不存在或不是公開影片' }
  }
  const data = view.json.data ?? {}
  const video: BiliVideoMeta = {
    bvid: typeof data.bvid === 'string' ? data.bvid : (parsed.bvid ?? null),
    aid: typeof data.aid === 'number' ? data.aid : (parsed.aid ?? null),
    title: typeof data.title === 'string' ? data.title : null,
    owner: typeof data.owner?.name === 'string' ? data.owner.name : null,
    pubdate: typeof data.pubdate === 'number' ? data.pubdate : null,
  }
  const codes: ExtractedCode[] = []
  codes.push(...extractCodes(String(data.desc ?? ''), 'desc', null))

  // 2) 置頂評論：要帶瀏覽器 UA（實測預設 UA 會 -352）
  if (video.aid !== null) {
    const ru = replyUrl(video.aid)
    const reply = await getJson(ru, { headers: { accept: 'application/json', 'user-agent': BILI_BROWSER_UA }, fetcher, timeoutMs })
    fetches.push({ url: ru, status: reply.status || null, ok: reply.status === 200 && reply.json?.code === 0 })
    const replyRisk = riskOf('reply', reply)
    if (replyRisk) {
      return { ...base, video, codes, fetches, risk_control: replyRisk, reason: 'B 站風控（置頂評論）', hint: '簡介已抽到的碼在上方；可稍後重試評論，或直接貼置頂評論文字' }
    }
    if (!reply.json) {
      return { ...base, video, codes, fetches, reason: `置頂評論取得失敗：${reply.error ?? '不是 JSON'}（HTTP ${reply.status}）`, hint: codes.length ? '簡介已抽到作業碼；評論這次失敗' : '稍後重試，或直接貼簡介／置頂評論文字' }
    }
    if (reply.json.code !== 0) {
      const msg = String(reply.json.message ?? '')
      if (RISK_CODES.has(reply.json.code)) {
        return { ...base, video, codes, fetches, risk_control: { endpoint: 'reply', status: reply.status, code: reply.json.code, message: msg }, reason: 'B 站風控（置頂評論）', hint: codes.length ? '簡介已抽到作業碼；評論被風控' : '稍後重試，或直接貼置頂評論文字' }
      }
      return { ...base, video, codes, fetches, reason: `置頂評論 code ${reply.json.code}：${msg || '未知錯誤'}`, hint: codes.length ? '簡介已抽到作業碼；評論這次失敗' : '直接貼簡介／置頂評論文字也可以' }
    }
    const rdata = reply.json.data ?? {}
    const topReplies = Array.isArray(rdata.top_replies) ? rdata.top_replies : []
    for (const r of topReplies) {
      const message = String(r?.content?.message ?? '')
      const author = typeof r?.member?.uname === 'string' ? r.member.uname : null
      if (message) codes.push(...extractCodes(message, 'top_comment', author))
    }
    const upperTop = rdata.upper?.top
    const upperMessage = typeof upperTop?.content?.message === 'string' ? upperTop.content.message : ''
    if (upperMessage) codes.push(...extractCodes(upperMessage, 'top_comment', typeof upperTop?.member?.uname === 'string' ? upperTop.member.uname : 'UP'))
  }

  // 去重：同一個碼只留第一個來源（desc 優先，因為它最穩）
  const seen = new Set<string>()
  const unique = codes.filter(c => (seen.has(c.code) ? false : (seen.add(c.code), true)))
  return {
    ok: true,
    todo: false,
    reason: null,
    video,
    codes: unique,
    fetches,
    hint: unique.length ? null : '只掃了影片簡介與置頂評論；沒有找到 prts:// 或 maa:// 作業碼。可以試試貼完整簡介文字，或看影片內是否口述作業碼。',
  }
}
