import { type MaaClientType } from './execute.ts';
export declare const COPILOT_GET_BASE = "https://prts.maa.plus/copilot/get";
export declare const COPILOT_TIMEOUT_MS = 8000;
export interface CopilotFetchResponse {
    status: number;
    text(): Promise<string>;
}
export type CopilotFetchLike = (url: string, init: {
    signal: AbortSignal;
    redirect?: 'error' | 'manual';
}) => Promise<CopilotFetchResponse>;
export declare const COPILOT_FETCH_OVERRIDES: {
    fetch?: CopilotFetchLike;
};
export interface CopilotRunRequest {
    /** prts://<id>、純數字 id、maa://<id>（舊）、本機 .json 絕對路徑、或 JSON 字串。 */
    input: string;
    /** ark-dsh 資料目錄（絕對路徑）：釘住的作業與任務檔都寫在這裡。 */
    dataDir: string;
    clientType: MaaClientType;
    address: string;
    profile: string;
    formation?: boolean;
    loopTimes?: number;
}
export interface CopilotRunPlan {
    ok: true;
    argv: string[];
    client_type: MaaClientType;
    sha256: string;
    stage_name: string;
    pinned_path: string;
    task_file: string;
    source: 'prts' | 'maa_deprecated' | 'file' | 'json';
    deprecated_format?: boolean;
    fetched?: {
        url: string;
        status: number;
    };
}
export type CopilotRunResult = CopilotRunPlan | {
    ok: false;
    error: string;
    hint: string;
};
export declare function sha256Hex(buf: Buffer): string;
/** 純程式碼：檢查作業格式，回傳關卡名。只接受一般作業（type=Copilot／未標 type）。 */
export declare function parseCopilotJson(buf: Buffer): {
    stage_name: string;
};
/** 執行前再核對一次釘住的副本（避免預覽後被換掉）。 */
export declare function verifyPinnedCopilot(pinnedPath: string, expected: string): void;
/**
 * 準備一次 copilot 執行：解析輸入 → 驗結構 → 釘成本地副本 → 寫 maa run 任務檔 → 回 argv。
 * 不啟動 MAA。資料目錄下會產生 copilot/<sha256>.json 與 maa-tasks/<…>.json。
 */
export declare function prepareCopilotRun(req: CopilotRunRequest, opts?: {
    fetcher?: CopilotFetchLike;
    timeoutMs?: number;
}): Promise<CopilotRunResult>;
