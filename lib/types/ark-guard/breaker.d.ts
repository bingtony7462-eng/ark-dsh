/**
 * ark-guard 熔斷（純邏輯）：同一關連續失敗、連續異常畫面、卡住逾時、重試超上限。
 * 一旦熔斷就鎖死，不會自動復位（復位只能由人重啟/改設定，不做遠端復位）。
 * 這裡只記狀態與門檻，訊息組裝在 transfer.ts，通知在 index.ts。
 */
export interface BreakerThresholds {
    /** 同一關連續失敗幾次就停手。 */
    maxConsecutiveFailures: number;
    /** 連續幾張異常畫面（全黑/單色/尺寸不對）就停手。 */
    maxConsecutiveAbnormalScreens: number;
    /** 多久沒有任何進展視為卡住（毫秒）。 */
    stallTimeoutMs: number;
    /** 同一關最多自動嘗試幾次（含首次；超過即不再重試）。 */
    maxAttemptsPerStage: number;
}
export declare const DEFAULT_THRESHOLDS: BreakerThresholds;
export type TripCode = 'stage_failure' | 'abnormal_screen' | 'stall' | 'retry_limit';
export interface TripRecord {
    code: TripCode;
    /** 停在哪一關／哪個工具。 */
    stage: string;
    /** 停在哪一步（人看得懂的一句話）。 */
    step: string;
    at: string;
    attempts: number | null;
    consecutive: number | null;
    limit: number | null;
    idle_ms: number | null;
    /** 最後一次異常畫面的原因（異常畫面熔斷才有）。 */
    last_reason: string | null;
}
export interface AttemptVerdict {
    allowed: boolean;
    trip: TripRecord | null;
}
export declare class CircuitBreaker {
    readonly thresholds: BreakerThresholds;
    private readonly attempts;
    private readonly lastOk;
    private open;
    private tripRecord;
    private consecutiveFailures;
    private lastFailureStage;
    private consecutiveAbnormalScreens;
    private lastScreenReason;
    private operation;
    private lastProgressAt;
    constructor(thresholds?: Partial<BreakerThresholds>);
    /** 人工復位（只給程式內部的 resetBreaker 用；沒有暴露成工具）。 */
    reset(): void;
    get isOpen(): boolean;
    get trip(): TripRecord | null;
    get activeStage(): string | null;
    get counters(): {
        consecutive_failures: number;
        consecutive_abnormal_screens: number;
    };
    /** 這一關還准不准再試一次（不同意就當場熔斷，不會讓呼叫方「再試一下」。） */
    canAttempt(stage: string, step?: string, now?: number): AttemptVerdict;
    /** 派發一次嘗試（呼叫真正跑之前記，避免「跑了才發現超限」）。 */
    startAttempt(stage: string): void;
    /** 一次嘗試的結果：成功清零，失敗累計並可能熔斷。 */
    recordResult(stage: string, ok: boolean, step?: string, now?: number): TripRecord | null;
    /** 每張截圖檢查結果：連續異常達門檻即熔斷。 */
    recordScreen(valid: boolean, reason: string | null, stage?: string, now?: number): TripRecord | null;
    beginOperation(stage: string, now?: number): void;
    progress(now?: number): void;
    endOperation(): void;
    /** 卡住判定：只有「有進行中的操作」且長時間沒有進展才算。 */
    checkStall(now?: number): TripRecord | null;
    /** 外部強制熔斷（ark-auto 的黑畫面/逾時/結果不明）。 */
    forceTrip(code: TripCode, stage: string, step: string, now?: number): TripRecord;
    private latch;
}
