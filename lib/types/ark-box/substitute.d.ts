export interface FindSubstituteOptions {
    item: string;
    quantity?: number;
    min_samples?: number;
    limit?: number;
    refresh?: boolean;
    cache_ttl_ms?: number;
}
export interface SubstituteResult {
    ok: boolean;
    todo: boolean;
    reason: string | null;
    item?: {
        itemId: string;
        name: string;
        name_i18n: Record<string, string> | null;
    };
    candidates?: {
        itemId: string;
        name: string;
        name_i18n: Record<string, string> | null;
    }[];
    quantity?: number | null;
    min_samples?: number;
    results?: unknown[];
    low_confidence?: unknown[];
    excluded?: unknown[];
    data_source: {
        server: 'CN';
        proxy_for: 'TW';
        urls: Record<string, string>;
        fetched_at: string | null;
    };
    note: string;
    cache: {
        dir: string;
        ttl_ms: number;
        refresh: boolean;
        hits: number;
        misses: number;
    };
}
export declare function findSubstitute(dataDir: string, opts: FindSubstituteOptions): Promise<SubstituteResult>;
