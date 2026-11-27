/**
 * 企鵝物流（penguin-stats.io）材料掉落統計：算「每理智產出」找最佳刷取關卡。
 *
 * 已實測（2026-11-24，scripts/probe-penguin-stats.mjs）：
 *   - GET /items                     → 200，155 筆
 *   - GET /stages?server=CN          → 200，1640 關（含 apCost/code）
 *   - GET /result/matrix?server=CN   → 200，matrix 8102 筆（stageId/itemId/times/quantity/stdDev）
 *   - server=TW → 400（"Server must be one of [CN US JP KR]"）→ 台服沒有統計
 *
 * 所以：用 CN 當參考值，輸出一定標「台服無資料，此為 CN 參考」。
 * 只做 GET、不送任何使用者資料；回應 1MB+，一律走本地快取（TTL 12h，可 refresh 強制重抓）。
 * 測試不得打真網路：注入 `PENGUIN_OVERRIDES.fetch`。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const PENGUIN_BASE = 'https://penguin-stats.io/PenguinStats/api/v2'
export const PENGUIN_TIMEOUT_MS = 8000
export const DEFAULT_MIN_SAMPLES = 300
export const PENGUIN_CACHE_TTL_MS = 12 * 3600 * 1000
export const TW_PROXY_NOTE = '台服沒有企鵝物流統計；本結果是以 CN 資料推算的參考值，換池/版本落差可能不準'

export const PENGUIN_URLS = {
  items: `${PENGUIN_BASE}/items`,
  stages: `${PENGUIN_BASE}/stages?server=CN`,
  matrix: `${PENGUIN_BASE}/result/matrix?server=CN&show_closed_zones=false`,
}

export interface FetchLikeResponse { ok: boolean; status: number; text(): Promise<string> }
export type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<FetchLikeResponse>
export const PENGUIN_OVERRIDES: { fetch?: FetchLike } = {}

export interface PenguinItem {
  itemId: string
  name: string
  name_i18n?: Record<string, string>
  /**
   * 企鵝物流的 alias 實際形狀是按語言分組的物件（例：`{ zh: ["狗粮", …], ja: [...] }`），
   * 但也可能遇到舊的字串陣列或單一字串，所以保留 unknown 並用 aliasTexts() 正規化。
   */
  alias?: unknown
  existence?: unknown
}

/** 把 alias 的各種可能形狀（string[] / string / {lang: string[]} / null / {}）正規化成字串清單。 */
export function aliasTexts(item: PenguinItem): string[] {
  const out: string[] = []
  const push = (v: unknown): void => {
    if (typeof v === 'string') { if (v) out.push(v); return }
    if (Array.isArray(v)) { for (const x of v) if (typeof x === 'string' && x) out.push(x); return }
    if (v && typeof v === 'object') {
      for (const x of Object.values(v as Record<string, unknown>)) push(x)
    }
  }
  push(item.alias)
  return out
}

export interface PenguinStage {
  stageId: string
  zoneId?: string
  stageType?: string
  code: string
  code_i18n?: Record<string, string>
  apCost: number
  existence?: unknown
}

export interface PenguinMatrixRow {
  stageId: string
  itemId: string
  times: number
  quantity: number
  stdDev?: number
}

export interface StageYieldResult {
  stage_id: string
  code: string
  ap_cost: number
  times: number
  quantity: number
  per_sanity_yield: number
  std_dev: number | null
  sample_insufficient: boolean
  sanity_for_quantity: number | null
}

export interface FarmPlan {
  results: StageYieldResult[]
  low_confidence: StageYieldResult[]
  excluded: { stage_id: string; code: string | null; reason: string }[]
}

interface CacheFile<T> { meta: { fetched_at: string; url: string }; data: T }

export function penguinCacheDir(dataDir: string): string { return join(dataDir, 'box', 'penguin') }

export function cachePath(dir: string, key: 'items' | 'stages' | 'matrix'): string { return join(dir, `${key}.json`) }

export function readPenguinCacheEntry<T>(file: string, ttlMs: number, now = Date.now()): { data: T; fetched_at: string } | null {
  if (ttlMs <= 0) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<CacheFile<T>>
    if (!parsed?.meta || typeof parsed.meta.fetched_at !== 'string') return null
    const fetched = Date.parse(parsed.meta.fetched_at)
    if (!Number.isFinite(fetched) || now - fetched > ttlMs) return null
    return { data: parsed.data as T, fetched_at: parsed.meta.fetched_at }
  } catch { return null }
}

export function readPenguinCache<T>(file: string, ttlMs: number, now = Date.now()): T | null {
  return readPenguinCacheEntry<T>(file, ttlMs, now)?.data ?? null
}

export function writePenguinCache<T>(file: string, url: string, data: T): void {
  mkdirSync(dirname(file), { recursive: true })
  const payload: CacheFile<T> = { meta: { fetched_at: new Date().toISOString(), url }, data }
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(payload))
  renameSync(tmp, file)
}

export type FetchJsonResult<T> = { ok: true; data: T; fetched_at: string } | { ok: false; reason: string }

export async function fetchPenguinJson<T>(url: string, opts: { fetcher?: FetchLike; timeoutMs?: number } = {}): Promise<FetchJsonResult<T>> {
  const fetcher: FetchLike = opts.fetcher ?? PENGUIN_OVERRIDES.fetch ?? ((u, init) => fetch(u, init))
  const timeoutMs = Math.max(1000, Math.min(30_000, Math.trunc(opts.timeoutMs ?? PENGUIN_TIMEOUT_MS)))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': 'ark-dsh-penguin/0.1' }, signal: controller.signal })
    if (!res.ok || res.status !== 200) return { ok: false, reason: `企鵝物流回應 HTTP ${res.status}（${url}）` }
    const text = await res.text()
    try {
      return { ok: true, data: JSON.parse(text) as T, fetched_at: new Date().toISOString() }
    } catch {
      return { ok: false, reason: `企鵝物流回應不是 JSON（${url}，${Buffer.byteLength(text)} bytes）` }
    }
  } catch (e) {
    const aborted = (e as Error)?.name === 'AbortError'
    return { ok: false, reason: aborted ? `企鵝物流請求逾時（${timeoutMs}ms）：${url}` : `企鵝物流連線失敗：${(e as Error).message}` }
  } finally {
    clearTimeout(timer)
  }
}

/** 材料解析：itemId 精確 → 名稱精確 → 名稱/別名/i18n 包含。多筆就回候選，不猜。 */
export function resolveItem(items: readonly PenguinItem[], query: string): { item: PenguinItem } | { candidates: PenguinItem[] } | { error: string } {
  const q = query.trim()
  if (!q) return { error: '請給材料名稱或 itemId' }
  const byId = items.find(i => i.itemId.toLowerCase() === q.toLowerCase())
  if (byId) return { item: byId }
  const byName = items.find(i => i.name.toLowerCase() === q.toLowerCase())
  if (byName) return { item: byName }
  const lower = q.toLowerCase()
  const matches = items.filter(i => {
    const texts = [i.name, ...Object.values(i.name_i18n ?? {}), ...aliasTexts(i)]
    return texts.some(t => typeof t === 'string' && t.toLowerCase().includes(lower))
  })
  if (matches.length === 1) return { item: matches[0]! }
  if (matches.length === 0) return { error: `找不到材料「${q}」（可用名稱或 itemId；企鵝物流的資料以 CN 為主）` }
  return { candidates: matches.slice(0, 20) }
}

/**
 * 每理智產出 = (quantity / times) / apCost
 * 只納入 apCost > 0 且 times > 0 的關卡；同一關多筆 row 會先彙總（times/quantity 相加，stdDev 取最大值）。
 * times < minSamples 的一律標「樣本不足」並放到 low_confidence，不參與主排名，避免 3 筆樣本衝第一。
 */
export function computeFarmEfficiency(args: {
  matrix: readonly PenguinMatrixRow[]
  stages: readonly PenguinStage[]
  itemId: string
  minSamples?: number
  quantity?: number
  limit?: number
}): FarmPlan {
  const minSamples = Math.max(1, Math.trunc(args.minSamples ?? DEFAULT_MIN_SAMPLES))
  const limit = Math.max(1, Math.min(50, Math.trunc(args.limit ?? 10)))
  const stageById = new Map(args.stages.map(s => [s.stageId, s]))
  const agg = new Map<string, { times: number; quantity: number; stdDev: number }>()
  for (const row of args.matrix) {
    if (row.itemId !== args.itemId) continue
    const cur = agg.get(row.stageId) ?? { times: 0, quantity: 0, stdDev: 0 }
    cur.times += Number(row.times) || 0
    cur.quantity += Number(row.quantity) || 0
    cur.stdDev = Math.max(cur.stdDev, Number(row.stdDev) || 0)
    agg.set(row.stageId, cur)
  }

  const excluded: FarmPlan['excluded'] = []
  const all: StageYieldResult[] = []
  for (const [stageId, value] of agg) {
    const stage = stageById.get(stageId)
    const code = stage?.code ?? null
    if (!stage) { excluded.push({ stage_id: stageId, code, reason: 'stages 清單裡沒有這個關卡（可能是活動已關閉或資料不同步）' }); continue }
    if (!(stage.apCost > 0)) { excluded.push({ stage_id: stageId, code, reason: `apCost=${stage.apCost}，無法換算每理智產出` }); continue }
    if (!(value.times > 0)) { excluded.push({ stage_id: stageId, code, reason: 'times=0，沒有有效樣本' }); continue }
    const perSanity = (value.quantity / value.times) / stage.apCost
    all.push({
      stage_id: stageId,
      code: stage.code,
      ap_cost: stage.apCost,
      times: value.times,
      quantity: value.quantity,
      per_sanity_yield: Math.round(perSanity * 1e6) / 1e6,
      std_dev: value.stdDev || null,
      sample_insufficient: value.times < minSamples,
      sanity_for_quantity: args.quantity && args.quantity > 0 && perSanity > 0 ? Math.ceil(args.quantity / perSanity) : null,
    })
  }

  const byYield = (a: StageYieldResult, b: StageYieldResult) => b.per_sanity_yield - a.per_sanity_yield || b.times - a.times
  const reliable = all.filter(r => !r.sample_insufficient).sort(byYield)
  const low = all.filter(r => r.sample_insufficient).sort(byYield)
  return { results: reliable.slice(0, limit), low_confidence: low.slice(0, limit), excluded }
}
