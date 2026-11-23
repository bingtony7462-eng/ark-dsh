/**
 * 畫面靜止判定（取圖基準門檻）。
 *
 * 來源：阿米婭 2026-11-22 實測 —— 連續兩張截圖的 luma 平均值與 luma 標準差差異都 ≤ 0.1，
 * 且 PNG 檔案大小差異 < 0.5%，才視為「畫面沒有變化」，可以據此判斷遊戲卡住（不重複截圖）。
 * 這組數字是實測值，不是憑感覺抓的；要改必須附新的實測紀錄。
 */
import type { ScreenshotCheck } from '../shared/png.ts';
/** 兩張圖 luma 平均值允許的最大差異（來源：阿米婭 2026-11-22 實測）。 */
export declare const STILLNESS_LUMA_DELTA_MAX = 0.1;
/** 兩張圖 luma 標準差允許的最大差異（來源：阿米婭 2026-11-22 實測）。 */
export declare const STILLNESS_STDDEV_DELTA_MAX = 0.1;
/** 兩張圖 PNG 檔案大小允許的相對差異（0.5%，嚴格小於才算靜止）。 */
export declare const STILLNESS_BYTES_DELTA_RATIO_MAX = 0.005;
export interface ScreenStats {
    mean_luma: number;
    luma_stddev: number;
    bytes: number;
}
export interface StillnessResult {
    still: boolean;
    luma_delta: number;
    stddev_delta: number;
    bytes_delta_ratio: number;
    /** 不放行的第一個理由（still=true 時為 null）。 */
    reason: string | null;
}
/** 從 checkPng 的結果 + 檔案大小組出比較用的統計值。 */
export declare function statsOf(check: Pick<ScreenshotCheck, 'mean_luma' | 'luma_stddev'>, bytes: number): ScreenStats | null;
/** 兩張連續截圖是否「靜止」（全部條件都要成立才算）。 */
export declare function isScreenStill(a: ScreenStats, b: ScreenStats): StillnessResult;
