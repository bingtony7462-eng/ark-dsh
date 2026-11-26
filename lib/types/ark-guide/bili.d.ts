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
export declare const BILI_API_BASE = "https://api.bilibili.com";
export declare const BILI_TIMEOUT_MS = 8000;
export declare const BILI_BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
export interface BiliFetchResponse {
    status: number;
    ok?: boolean;
    text(): Promise<string>;
}
export type BiliFetchLike = (url: string, init: {
    headers: Record<string, string>;
    signal: AbortSignal;
    redirect?: 'error' | 'manual';
}) => Promise<BiliFetchResponse>;
export declare const GUIDE_FETCH_OVERRIDES: {
    fetch?: BiliFetchLike;
};
export interface ParsedVideo {
    bvid?: string;
    aid?: number;
}
export declare function parseVideoInput(input: string): ParsedVideo | {
    error: string;
};
export declare function viewUrl(v: ParsedVideo): string;
export declare function replyUrl(aid: number): string;
export interface ExtractedCode {
    code: string;
    source: 'desc' | 'top_comment';
    author: string | null;
}
/** 從文字抽 prts:// 或 maa:// 作業碼；中文標點（，。；、）與括號要斷乾淨。 */
export declare function extractCodes(text: string, source: 'desc' | 'top_comment', author: string | null): ExtractedCode[];
export interface BiliFetchRecord {
    url: string;
    status: number | null;
    ok: boolean;
}
export interface BiliRiskControl {
    endpoint: 'view' | 'reply';
    status: number | null;
    code: number | null;
    message: string;
}
export interface BiliVideoMeta {
    bvid: string | null;
    aid: number | null;
    title: string | null;
    owner: string | null;
    pubdate: number | null;
}
export interface BiliResult {
    ok: boolean;
    todo: false;
    reason: string | null;
    video: BiliVideoMeta | null;
    codes: ExtractedCode[];
    fetches: BiliFetchRecord[];
    risk_control?: BiliRiskControl;
    hint: string | null;
}
export declare function fetchBiliGuides(input: string, opts?: {
    fetcher?: BiliFetchLike;
    timeoutMs?: number;
}): Promise<BiliResult>;
