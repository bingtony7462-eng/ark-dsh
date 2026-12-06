import { type MaaClientType } from './fight.ts';
export interface CopilotRequest {
    /** 已下載到本機的作業 JSON 絕對路徑。 */
    file: string;
    /** 預覽時記錄的 SHA-256（64 位十六進位）；不符就拒絕。 */
    sha256: string;
    /** 是否讓 MAA 自動編隊，預設 false（需先手動編好隊）。 */
    formation?: boolean;
    /** 單一作業重複次數，預設 1。 */
    loopTimes?: number;
    /** 選填：覆寫由 ark-core.server 推導的客戶端類型；必須與伺服器一致。 */
    clientType?: MaaClientType;
}
export interface CopilotPlan {
    argv: string[];
    client_type: MaaClientType;
    sha256: string;
    stage_name: string;
    pinned_path: string;
    task_file: string;
}
/** 純程式碼：檢查是否為支援的一般作業格式，回傳關卡名稱。 */
export declare function parseCopilotJson(buf: Buffer): {
    stage_name: string;
};
/** 執行前再核對一次固定副本（避免預覽後被替換）。 */
export declare function verifyPinnedCopilot(pinnedPath: string, expected: string): void;
/**
 * 固定作業副本並寫出 maa run 任務檔。只寫入 ark-dsh 資料目錄，不碰 MAA 設定目錄。
 * 自動模式一律不吃理智藥（use_sanity_potion=false），也不自動啟動或關閉遊戲。
 */
export declare function prepareCopilot(dataDir: string, req: CopilotRequest, clientType: MaaClientType, address: string, profile: string): CopilotPlan;
export declare const COPILOT_GET_BASE = "https://prts.maa.plus/copilot/get";
export declare const COPILOT_TIMEOUT_MS = 8000;
export interface CopilotFetchResponse {
    status: number;
    text(): Promise<string>;
}
export type CopilotFetchLike = (url: string, init: {
    signal: AbortSignal;
    redirect?: 'error';
}) => Promise<CopilotFetchResponse>;
export declare const COPILOT_FETCH_OVERRIDES: {
    fetch?: CopilotFetchLike;
};
export interface CopilotRunRequest {
    /** prts://<id>、純數字 id、舊 maa://<id>（標 deprecated）、JSON 字串、或本機 .json 絕對路徑。 */
    input: string;
    dataDir: string;
    clientType: MaaClientType;
    address: string;
    profile: string;
    formation?: boolean;
    loopTimes?: number;
}
export interface CopilotRunPlan extends CopilotPlan {
    source: 'prts' | 'maa_deprecated' | 'json' | 'file';
    deprecated_format?: boolean;
}
export type CopilotRunResult = ({
    ok: true;
} & CopilotRunPlan) | {
    ok: false;
    error: string;
    hint: string;
};
export declare function sha256Hex(buf: Buffer | string): string;
/**
 * 我們的 `maa_copilot` 入口：接受 prts://id、JSON 字串、本機 .json，
 * 解析→驗結構→SHA-256 釘住→寫 maa run 任務檔（client_type 寫在任務檔頂層）。
 * 不執行任何內容、不啟動 MAA。
 */
export type CopilotPreloaded = {
    buf: Buffer;
    source: 'prts' | 'maa_deprecated' | 'json' | 'file';
    deprecated_format?: boolean;
};
export declare function prepareCopilotRun(req: CopilotRunRequest, opts?: {
    fetcher?: CopilotFetchLike;
    timeoutMs?: number;
    preloaded?: CopilotPreloaded;
}): Promise<CopilotRunResult>;
export type CopilotDocResult = {
    ok: true;
    doc: Record<string, unknown>;
    buf: Buffer;
    stage_name: string;
    source: 'prts' | 'maa_deprecated' | 'json' | 'file';
    deprecated_format?: boolean;
} | {
    ok: false;
    error: string;
    hint: string;
};
/**
 * 唯讀版本的作業載入：沿用 maa_copilot 的 prts://／JSON／本機路徑解析與結構驗證，
 * 但**不釘檔、不寫任務檔、不執行**（給 copilot_preflight 這類純判定工具用）。
 */
export declare function loadCopilotDocument(input: string, opts?: {
    fetcher?: CopilotFetchLike;
    timeoutMs?: number;
}): Promise<CopilotDocResult>;
