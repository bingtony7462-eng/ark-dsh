import { type GuideEntry } from './library.ts';
export declare const COPILOT_BASE_URL = "https://prts.maa.plus";
export declare const REMOTE_TIMEOUT_MS = 8000;
export declare const DEFAULT_MAX_PAGES = 4;
export declare const DEFAULT_PAGE_SIZE = 50;
export interface FetchLikeResponse {
    ok: boolean;
    status: number;
    text(): Promise<string>;
}
export type FetchLike = (url: string, init: {
    headers: Record<string, string>;
    signal: AbortSignal;
}) => Promise<FetchLikeResponse>;
export declare const REMOTE_OVERRIDES: {
    fetch?: FetchLike;
};
export interface RemoteMatch {
    id: number;
    stage_name: string;
    title: string | null;
    uploader: string | null;
    views: number | null;
    upload_time: string | null;
    opers: string[];
    actions: number | null;
}
export interface RemoteSearchResult {
    ok: boolean;
    todo: boolean;
    reason: string | null;
    endpoint: string;
    stage: string;
    keyword: string | null;
    /** 站方支援的伺服器端關卡篩選（如 easy_13-19）；有給就不必掃多頁。 */
    level_keyword: string | null;
    matches: RemoteMatch[];
    scanned: {
        pages: number;
        items: number;
        stopped_by: 'limit' | 'pages' | 'no_more';
    };
    total_available: number | null;
    note: string | null;
    fetched_at: string;
}
export interface RemoteSearchOptions {
    stage?: string;
    keyword?: string;
    /** 直接透傳到 `/copilot/query?level_keyword=…`；站方會做伺服器端過濾。 */
    levelKeyword?: string;
    limit?: number;
    maxPages?: number;
    pageSize?: number;
    timeoutMs?: number;
    base?: string;
    fetcher?: FetchLike;
}
/** 掃描分頁並在客戶端過濾；任何失敗都回 ok:false/todo:true（不吞錯、不編資料）。 */
export declare function searchRemoteGuides(opts: RemoteSearchOptions): Promise<RemoteSearchResult>;
export interface RemoteCacheMeta {
    endpoint: string;
    stage: string;
    keyword: string | null;
    level_keyword: string | null;
    fetched_at: string;
    scanned: RemoteSearchResult['scanned'];
    total_available: number | null;
    matches: RemoteMatch[];
}
export interface RemoteCacheFile {
    format: string;
    entries: GuideEntry[];
    meta: RemoteCacheMeta;
}
export declare function cacheFileName(stage: string, keyword: string | null, levelKeyword?: string | null): string;
export declare function toGuideEntries(result: RemoteSearchResult): GuideEntry[];
export declare function writeRemoteCache(dir: string, fileName: string, result: RemoteSearchResult, entries: GuideEntry[]): string;
export declare function readRemoteCache(file: string, ttlMs: number, now?: number): {
    meta: RemoteCacheMeta;
    entries: GuideEntry[];
} | null;
