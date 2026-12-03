/**
 * ark-guard：安全紅線的唯一執行點。
 *
 * - 紅線 1：approval 層工具由 tools/pre-execute 回 ask；絕對禁止的用 ctx.tools.guard()（單調否決，後續監聽器無法放行）。
 * - 紅線 2：ark-guard 未載入時，執行類插件（ark-auto）因 inject 不到 arkGuard 而不會載入，只剩查詢工具。
 * - 紅線 3：碎石永遠 0；不提供任何碎石批准管道（包括遠端）。
 * - 紅線 4：理智藥受「單次任務上限」與「每日上限」雙重限制，帳本寫在 SQLite；信用商店購買、公招加急預設禁止，只能由人在 cordis.yml 開啟。
 * - 紅線 7：ark_/maa_/device_ 前綴但未在宣告表登記的工具一律拒絕；device_tap / device_swipe 本版不開放。
 * - 紅線 10：熔斷狀態持久化；熔斷後所有 action 工具被拒，只有經人工批准（ask）的 ark_guard_reset 能解除，不會自行恢復。
 *
 * 「武裝」（armed）只能由人在 cordis.yml 設定，沒有任何工具可以改變它。
 */
import { Service, type Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { type PreToolDecision } from '@deepseek-ai/dsh-tools';
export interface ArkGuardConfig {
    armed: boolean;
    medicinePerTaskLimit: number;
    medicineDailyLimit: number;
    allowCreditPurchase: boolean;
    allowRecruitExpedite: boolean;
    dayResetHour: number;
}
export interface BreakerState {
    tripped: boolean;
    reason: string | null;
    at: string | null;
    run_id: string | null;
    evidence: Record<string, unknown> | null;
}
export interface MedicineLedger {
    day: string;
    used: number;
    entries: {
        run_id: string;
        amount: number;
        at: string;
        tool: string;
    }[];
}
export interface AuthorizeRequest {
    run_id: string;
    tool: string;
    module: string;
    dry_run: boolean;
    medicine: number;
    stone?: unknown;
}
export declare class GuardDenied extends Error {
    readonly code: string;
    constructor(code: string, message: string);
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        arkGuard: ArkGuard;
    }
}
/** device_tap / device_swipe：紅線 9 只處理突發彈窗；v1.1 一律不開放。 */
export declare const BLOCKED_TOOLS: Set<string>;
/** 以遊戲換日時間（預設 04:00）計算帳本日期。時區無效時拋錯（呼叫端 fail-closed）。 */
export declare function ledgerDay(now: Date, timeZone: string, resetHour: number): string;
export declare class ArkGuard extends Service {
    static inject: string[];
    static Config: z<ArkGuardConfig>;
    readonly config: ArkGuardConfig;
    private readonly dryRunModules;
    constructor(ctx: Context, config: ArkGuardConfig);
    get ledgerWritable(): boolean;
    breaker(): BreakerState;
    /** 讓某模組在 dryRun 時不需武裝也能產生計畫（不 spawn、不碰遊戲）。回傳撤銷函式。 */
    allowUnarmedDryRun(module: string): () => void;
    /** action 層工具的門禁原因；undefined 表示放行。供 ctx.tools.guard() 與執行前複查共用。 */
    actionDenial(module: string): string | undefined;
    private day;
    ledger(): MedicineLedger;
    /** 執行前複查（纵深防禦）：碎石、理智藥上限、熔斷、武裝。違反時拋 GuardDenied。 */
    authorize(req: AuthorizeRequest): void;
    /** 實際執行前預留理智藥（保守：預留即視為已用，無法驗證實際用量）。 */
    reserveMedicine(runId: string, tool: string, amount: number): MedicineLedger;
    /** 熔斷：持久化並稽核。不會自行恢復。 */
    trip(runId: string, reason: string, evidence: Record<string, unknown>): BreakerState;
    resetBreaker(runId: string, note: string): BreakerState;
    audit(runId: string, kind: string, data: Record<string, unknown>): void;
    status(): Record<string, unknown>;
}
/** pre-execute：approval 層工具改為 ask；其他層不改變決策。 */
export declare function approvalGate(name: string, next: () => Promise<PreToolDecision>): Promise<PreToolDecision>;
export declare const hooksPlugin: {
    name: string;
    inject: readonly ["tools", "arkGuard"];
    apply(ctx: Context): void;
};
export declare const toolsPlugin: {
    name: string;
    inject: readonly ["tools", "arkGuard", "ark"];
    apply(ctx: Context): void;
};
export declare const name = "ark-guard";
export declare const inject: string[];
export declare const Config: z<ArkGuardConfig>;
export declare function apply(ctx: Context, config: ArkGuardConfig): void;
