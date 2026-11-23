/**
 * 畫面靜止判定（取圖基準門檻）。
 *
 * 來源：阿米婭 2026-11-22 實測 —— 連續兩張截圖的 luma 平均值與 luma 標準差差異都 ≤ 0.1，
 * 且 PNG 檔案大小差異 < 0.5%，才視為「畫面沒有變化」，可以據此判斷遊戲卡住（不重複截圖）。
 * 這組數字是實測值，不是憑感覺抓的；要改必須附新的實測紀錄。
 */
import type { ScreenshotCheck } from '../shared/png.ts'

/** 兩張圖 luma 平均值允許的最大差異（來源：阿米婭 2026-11-22 實測）。 */
export const STILLNESS_LUMA_DELTA_MAX = 0.1
/** 兩張圖 luma 標準差允許的最大差異（來源：阿米婭 2026-11-22 實測）。 */
export const STILLNESS_STDDEV_DELTA_MAX = 0.1
/** 兩張圖 PNG 檔案大小允許的相對差異（0.5%，嚴格小於才算靜止）。 */
export const STILLNESS_BYTES_DELTA_RATIO_MAX = 0.005

export interface ScreenStats {
  mean_luma: number
  luma_stddev: number
  bytes: number
}

export interface StillnessResult {
  still: boolean
  luma_delta: number
  stddev_delta: number
  bytes_delta_ratio: number
  /** 不放行的第一個理由（still=true 時為 null）。 */
  reason: string | null
}

/** 從 checkPng 的結果 + 檔案大小組出比較用的統計值。 */
export function statsOf(check: Pick<ScreenshotCheck, 'mean_luma' | 'luma_stddev'>, bytes: number): ScreenStats | null {
  if (check.mean_luma === null || check.luma_stddev === null) return null
  return { mean_luma: check.mean_luma, luma_stddev: check.luma_stddev, bytes }
}

/** 兩張連續截圖是否「靜止」（全部條件都要成立才算）。 */
export function isScreenStill(a: ScreenStats, b: ScreenStats): StillnessResult {
  const lumaDelta = Math.abs(a.mean_luma - b.mean_luma)
  const stddevDelta = Math.abs(a.luma_stddev - b.luma_stddev)
  // 差 < 0.5% 以「前一張」為基準；浮點誤差用 1e-12 吃掉，避免 0.5% 被算成 0.4999…%。
  const base = Math.max(a.bytes, 1)
  const bytesRatio = Math.abs(a.bytes - b.bytes) / base
  let reason: string | null = null
  if (lumaDelta > STILLNESS_LUMA_DELTA_MAX + 1e-9) reason = `luma 平均差 ${round(lumaDelta)} > ${STILLNESS_LUMA_DELTA_MAX}`
  else if (stddevDelta > STILLNESS_STDDEV_DELTA_MAX + 1e-9) reason = `luma 標準差差 ${round(stddevDelta)} > ${STILLNESS_STDDEV_DELTA_MAX}`
  else if (bytesRatio >= STILLNESS_BYTES_DELTA_RATIO_MAX - 1e-12) reason = `檔案大小差 ${round(bytesRatio * 100)}% ≥ ${STILLNESS_BYTES_DELTA_RATIO_MAX * 100}%`
  return { still: reason === null, luma_delta: round(lumaDelta), stddev_delta: round(stddevDelta), bytes_delta_ratio: round(bytesRatio), reason }
}

function round(n: number): number { return Math.round(n * 10000) / 10000 }
