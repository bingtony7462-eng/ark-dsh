/**
 * ark-guard 熔斷（純邏輯）：同一關連續失敗、連續異常畫面、卡住逾時、重試超上限。
 * 一旦熔斷就鎖死，不會自動復位（復位只能由人重啟/改設定，不做遠端復位）。
 * 這裡只記狀態與門檻，訊息組裝在 transfer.ts，通知在 index.ts。
 */
export const DEFAULT_THRESHOLDS = {
    maxConsecutiveFailures: 3,
    maxConsecutiveAbnormalScreens: 3,
    stallTimeoutMs: 10 * 60 * 1000,
    maxAttemptsPerStage: 5,
};
export class CircuitBreaker {
    thresholds;
    attempts = new Map();
    lastOk = new Map();
    open = false;
    tripRecord = null;
    consecutiveFailures = 0;
    lastFailureStage = null;
    consecutiveAbnormalScreens = 0;
    lastScreenReason = null;
    operation = null;
    lastProgressAt = 0;
    constructor(thresholds = {}) {
        this.thresholds = { ...DEFAULT_THRESHOLDS, ...thresholds };
    }
    /** 人工復位（只給程式內部的 resetBreaker 用；沒有暴露成工具）。 */
    reset() {
        this.open = false;
        this.tripRecord = null;
        this.consecutiveFailures = 0;
        this.lastFailureStage = null;
        this.consecutiveAbnormalScreens = 0;
        this.lastScreenReason = null;
        this.attempts.clear();
        this.lastOk.clear();
        this.operation = null;
    }
    get isOpen() { return this.open; }
    get trip() { return this.tripRecord; }
    get activeStage() { return this.operation?.stage ?? null; }
    get counters() {
        return { consecutive_failures: this.consecutiveFailures, consecutive_abnormal_screens: this.consecutiveAbnormalScreens };
    }
    /** 這一關還准不准再試一次（不同意就當場熔斷，不會讓呼叫方「再試一下」。） */
    canAttempt(stage, step = '重試前檢查', now = Date.now()) {
        if (this.open)
            return { allowed: false, trip: this.tripRecord };
        const used = this.attempts.get(stage) ?? 0;
        const lastFailed = this.lastOk.get(stage) === false;
        if (used >= this.thresholds.maxAttemptsPerStage && lastFailed) {
            return { allowed: false, trip: this.latch('retry_limit', stage, `第 ${used + 1} 次嘗試（${step}）`, {
                    attempts: used, limit: this.thresholds.maxAttemptsPerStage, consecutive: this.consecutiveFailures, idle_ms: null,
                }, now) };
        }
        return { allowed: true, trip: null };
    }
    /** 派發一次嘗試（呼叫真正跑之前記，避免「跑了才發現超限」）。 */
    startAttempt(stage) {
        this.attempts.set(stage, (this.attempts.get(stage) ?? 0) + 1);
    }
    /** 一次嘗試的結果：成功清零，失敗累計並可能熔斷。 */
    recordResult(stage, ok, step = '執行結果', now = Date.now()) {
        this.lastOk.set(stage, ok);
        this.lastProgressAt = now;
        if (ok) {
            this.consecutiveFailures = 0;
            this.lastFailureStage = stage;
            this.attempts.delete(stage);
            return null;
        }
        this.consecutiveFailures = stage === this.lastFailureStage ? this.consecutiveFailures + 1 : 1;
        this.lastFailureStage = stage;
        if (this.open)
            return this.tripRecord;
        if (this.consecutiveFailures >= this.thresholds.maxConsecutiveFailures) {
            return this.latch('stage_failure', stage, step, {
                attempts: this.attempts.get(stage) ?? null,
                limit: this.thresholds.maxConsecutiveFailures,
                consecutive: this.consecutiveFailures,
                idle_ms: null,
            }, now);
        }
        return null;
    }
    /** 每張截圖檢查結果：連續異常達門檻即熔斷。 */
    recordScreen(valid, reason, stage = this.activeStage ?? '未標記關卡', now = Date.now()) {
        this.lastProgressAt = now;
        if (valid) {
            this.consecutiveAbnormalScreens = 0;
            this.lastScreenReason = null;
            return null;
        }
        this.consecutiveAbnormalScreens += 1;
        this.lastScreenReason = reason;
        if (this.open)
            return this.tripRecord;
        if (this.consecutiveAbnormalScreens >= this.thresholds.maxConsecutiveAbnormalScreens) {
            return this.latch('abnormal_screen', stage, '截圖檢查', {
                attempts: null,
                limit: this.thresholds.maxConsecutiveAbnormalScreens,
                consecutive: this.consecutiveAbnormalScreens,
                idle_ms: null,
            }, now, reason);
        }
        return null;
    }
    beginOperation(stage, now = Date.now()) {
        this.operation = { stage, started_at: now };
        this.lastProgressAt = now;
    }
    progress(now = Date.now()) { this.lastProgressAt = now; }
    endOperation() { this.operation = null; }
    /** 卡住判定：只有「有進行中的操作」且長時間沒有進展才算。 */
    checkStall(now = Date.now()) {
        if (this.open)
            return this.tripRecord;
        if (!this.operation)
            return null;
        const idle = now - this.lastProgressAt;
        if (idle <= this.thresholds.stallTimeoutMs)
            return null;
        return this.latch('stall', this.operation.stage, '等待畫面變化', {
            attempts: null,
            limit: this.thresholds.stallTimeoutMs,
            consecutive: null,
            idle_ms: idle,
        }, now);
    }
    /** 外部強制熔斷（ark-auto 的黑畫面/逾時/結果不明）。 */
    forceTrip(code, stage, step, now = Date.now()) {
        return this.latch(code, stage, step, {
            attempts: this.attempts.get(stage) ?? null,
            limit: null,
            consecutive: this.consecutiveFailures,
            idle_ms: null,
        }, now);
    }
    latch(code, stage, step, numbers, now, lastReason = null) {
        this.open = true;
        this.tripRecord = {
            code, stage, step,
            at: new Date(now).toISOString(),
            attempts: numbers.attempts,
            limit: numbers.limit,
            consecutive: numbers.consecutive,
            idle_ms: numbers.idle_ms,
            last_reason: lastReason ?? (code === 'abnormal_screen' ? this.lastScreenReason : null),
        };
        return this.tripRecord;
    }
}
