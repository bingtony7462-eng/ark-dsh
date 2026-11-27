export declare const PENGUIN_BASE = "https://penguin-stats.io/PenguinStats/api/v2";
export declare const PENGUIN_TIMEOUT_MS = 8000;
export declare const DEFAULT_MIN_SAMPLES = 300;
export declare const PENGUIN_CACHE_TTL_MS: number;
export declare const TW_PROXY_NOTE = "\u53F0\u670D\u6C92\u6709\u4F01\u9D5D\u7269\u6D41\u7D71\u8A08\uFF1B\u672C\u7D50\u679C\u662F\u4EE5 CN \u8CC7\u6599\u63A8\u7B97\u7684\u53C3\u8003\u503C\uFF0C\u63DB\u6C60/\u7248\u672C\u843D\u5DEE\u53EF\u80FD\u4E0D\u6E96";
export declare const PENGUIN_URLS: {
    items: string;
    stages: string;
    matrix: string;
};
export interface FetchLikeResponse {
    ok: boolean;
    status: number;
    text(): Promise<string>;
}
export type FetchLike = (url: string, init: {
    headers: Record<string, string>;
    signal: AbortSignal;
}) => Promise<FetchLikeResponse>;
export declare const PENGUIN_OVERRIDES: {
    fetch?: FetchLike;
};
export interface PenguinItem {
    itemId: string;
    name: string;
    name_i18n?: Record<string, string>;
    /**
     * 企鵝物流的 alias 實際形狀是按語言分組的物件（例：`{ zh: ["狗粮", …], ja: [...] }`），
     * 但也可能遇到舊的字串陣列或單一字串，所以保留 unknown 並用 aliasTexts() 正規化。
     */
    alias?: unknown;
    existence?: unknown;
}
/** 把 alias 的各種可能形狀（string[] / string / {lang: string[]} / null / {}）正規化成字串清單。 */
export declare function aliasTexts(item: PenguinItem): string[];
export interface PenguinStage {
    stageId: string;
    zoneId?: string;
    stageType?: string;
    code: string;
    code_i18n?: Record<string, string>;
    apCost: number;
    existence?: unknown;
}
export interface PenguinMatrixRow {
    stageId: string;
    itemId: string;
    times: number;
    quantity: number;
    stdDev?: number;
}
export interface StageYieldResult {
    stage_id: string;
    code: string;
    ap_cost: number;
    times: number;
    quantity: number;
    per_sanity_yield: number;
    std_dev: number | null;
    sample_insufficient: boolean;
    sanity_for_quantity: number | null;
}
export interface FarmPlan {
    results: StageYieldResult[];
    low_confidence: StageYieldResult[];
    excluded: {
        stage_id: string;
        code: string | null;
        reason: string;
    }[];
}
export declare function penguinCacheDir(dataDir: string): string;
export declare function cachePath(dir: string, key: 'items' | 'stages' | 'matrix'): string;
export declare function readPenguinCacheEntry<T>(file: string, ttlMs: number, now?: number): {
    data: T;
    fetched_at: string;
} | null;
export declare function readPenguinCache<T>(file: string, ttlMs: number, now?: number): T | null;
export declare function writePenguinCache<T>(file: string, url: string, data: T): void;
export type FetchJsonResult<T> = {
    ok: true;
    data: T;
    fetched_at: string;
} | {
    ok: false;
    reason: string;
};
export declare function fetchPenguinJson<T>(url: string, opts?: {
    fetcher?: FetchLike;
    timeoutMs?: number;
}): Promise<FetchJsonResult<T>>;
/** 材料解析：itemId 精確 → 名稱精確 → 名稱/別名/i18n 包含。多筆就回候選，不猜。 */
export declare function resolveItem(items: readonly PenguinItem[], query: string): {
    item: PenguinItem;
} | {
    candidates: PenguinItem[];
} | {
    error: string;
};
/**
 * 每理智產出 = (quantity / times) / apCost
 * 只納入 apCost > 0 且 times > 0 的關卡；同一關多筆 row 會先彙總（times/quantity 相加，stdDev 取最大值）。
 * times < minSamples 的一律標「樣本不足」並放到 low_confidence，不參與主排名，避免 3 筆樣本衝第一。
 */
export declare function computeFarmEfficiency(args: {
    matrix: readonly PenguinMatrixRow[];
    stages: readonly PenguinStage[];
    itemId: string;
    minSamples?: number;
    quantity?: number;
    limit?: number;
}): FarmPlan;
