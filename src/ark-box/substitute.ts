/**
 * `box_find_substitute` 的核心實作（可 import，不綁 dsh 工具層）。
 *
 * 工具層（src/ark-box/index.ts）只是薄殼；ark-planner 的 `ark_next_stage` 直接呼叫這個函式，
 * **不再用巢狀 ctx.tools.execute**（真實 dsh 的批次執行會擋，會變成 Tool batch execution failed）。
 *
 * 資料來源：企鵝物流 CN 統計（台服沒有統計 → 輸出固定標 server:'CN', proxy_for:'TW'）。
 */
import {
  DEFAULT_MIN_SAMPLES, PENGUIN_CACHE_TTL_MS, PENGUIN_URLS, TW_PROXY_NOTE,
  cachePath, computeFarmEfficiency, fetchPenguinJson, penguinCacheDir, readPenguinCacheEntry, resolveItem, writePenguinCache,
  type PenguinItem, type PenguinMatrixRow, type PenguinStage,
} from './penguin.ts'

export interface FindSubstituteOptions {
  item: string
  quantity?: number
  min_samples?: number
  limit?: number
  refresh?: boolean
  cache_ttl_ms?: number
}

export interface SubstituteResult {
  ok: boolean
  todo: boolean
  reason: string | null
  item?: { itemId: string; name: string; name_i18n: Record<string, string> | null }
  candidates?: { itemId: string; name: string; name_i18n: Record<string, string> | null }[]
  quantity?: number | null
  min_samples?: number
  results?: unknown[]
  low_confidence?: unknown[]
  excluded?: unknown[]
  data_source: { server: 'CN'; proxy_for: 'TW'; urls: Record<string, string>; fetched_at: string | null }
  note: string
  cache: { dir: string; ttl_ms: number; refresh: boolean; hits: number; misses: number }
}

export async function findSubstitute(dataDir: string, opts: FindSubstituteOptions): Promise<SubstituteResult> {
  const dataSource = { server: 'CN' as const, proxy_for: 'TW' as const, urls: { ...PENGUIN_URLS }, fetched_at: null as string | null }
  const base = { data_source: dataSource, note: TW_PROXY_NOTE }
  const query = String(opts.item ?? '').trim()
  const dir = penguinCacheDir(dataDir)
  const refresh = opts.refresh === true
  const ttl = Math.max(0, Math.min(7 * 24 * 3600 * 1000, Math.trunc(opts.cache_ttl_ms ?? PENGUIN_CACHE_TTL_MS)))
  let hits = 0
  let misses = 0
  const cache = () => ({ dir, ttl_ms: ttl, refresh, hits, misses })

  if (!query) return { ok: false, todo: false, reason: '請給 item（材料名稱或 itemId）', ...base, cache: cache() }

  const load = async <T>(key: 'items' | 'stages' | 'matrix', url: string): Promise<{ ok: true; data: T } | { ok: false; reason: string }> => {
    const file = cachePath(dir, key)
    if (!refresh) {
      const cached = readPenguinCacheEntry<T>(file, ttl)
      if (cached) {
        hits += 1
        if (!dataSource.fetched_at || cached.fetched_at > dataSource.fetched_at) dataSource.fetched_at = cached.fetched_at
        return { ok: true, data: cached.data }
      }
    }
    misses += 1
    const fetched = await fetchPenguinJson<T>(url)
    if (!fetched.ok) return { ok: false, reason: fetched.reason }
    try { writePenguinCache(file, url, fetched.data) } catch { /* 快取寫入失敗不影響本次結果 */ }
    if (!dataSource.fetched_at || fetched.fetched_at > dataSource.fetched_at) dataSource.fetched_at = fetched.fetched_at
    return { ok: true, data: fetched.data }
  }

  const items = await load<PenguinItem[]>('items', PENGUIN_URLS.items)
  if (!items.ok) return { ok: false, todo: true, reason: items.reason, ...base, cache: cache() }
  const stages = await load<PenguinStage[]>('stages', PENGUIN_URLS.stages)
  if (!stages.ok) return { ok: false, todo: true, reason: stages.reason, ...base, cache: cache() }
  const matrix = await load<{ matrix?: PenguinMatrixRow[] }>('matrix', PENGUIN_URLS.matrix)
  if (!matrix.ok) return { ok: false, todo: true, reason: matrix.reason, ...base, cache: cache() }

  const resolved = resolveItem(items.data, query)
  if ('error' in resolved) return { ok: false, todo: false, reason: resolved.error, ...base, cache: cache() }
  if ('candidates' in resolved) {
    return {
      ok: false,
      todo: false,
      reason: `「${query}」對到多個材料，請用 itemId 指定`,
      candidates: resolved.candidates.map(c => ({ itemId: c.itemId, name: c.name, name_i18n: c.name_i18n ?? null })),
      ...base,
      cache: cache(),
    }
  }

  const plan = computeFarmEfficiency({
    matrix: Array.isArray(matrix.data.matrix) ? matrix.data.matrix : [],
    stages: stages.data,
    itemId: resolved.item.itemId,
    minSamples: opts.min_samples,
    quantity: opts.quantity,
    limit: opts.limit,
  })
  return {
    ok: true,
    todo: false,
    reason: null,
    item: { itemId: resolved.item.itemId, name: resolved.item.name, name_i18n: resolved.item.name_i18n ?? null },
    quantity: opts.quantity ?? null,
    min_samples: opts.min_samples ?? DEFAULT_MIN_SAMPLES,
    results: plan.results,
    low_confidence: plan.low_confidence,
    excluded: plan.excluded,
    ...base,
    cache: cache(),
  }
}
