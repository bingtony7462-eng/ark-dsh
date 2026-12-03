/**
 * ark-auto 純程式碼部分：maa-cli 任務檔建構、自訂任務檔白名單校驗、maa-cli 摘要解析。
 * 不啟動任何程序。
 *
 * 參數依 MaaCore 整合文件（docs.maa.plus/en-us/protocol/integration.html）與 maa-cli v0.7.8 原始碼。
 * 原則：每個任務只允許白名單參數；可能花資源（碎石、加急、購買、抽卡）或上傳資料的參數一律固定為安全值。
 */
import { type MaaClientType } from '../ark-maa/fight.ts';
export interface SafetyPolicy {
    allowCreditPurchase: boolean;
    allowRecruitExpedite: boolean;
}
export interface FightSpec {
    stage: string;
    times: number;
    medicine: number;
    series?: number;
    drops?: Record<string, number>;
}
export interface MaaTask {
    name?: string;
    type: string;
    params: Record<string, unknown>;
}
export interface TaskFile {
    client_type: MaaClientType;
    startup: boolean;
    closedown: boolean;
    tasks: MaaTask[];
}
/** ark_auto_daily 可用的任務類型。Roguelike / Copilot / SingleStep / Reclamation 等不在此列。 */
export declare const DAILY_TASK_TYPES: readonly ["StartUp", "Fight", "Recruit", "Infrast", "Mall", "Award"];
export type DailyTaskType = typeof DAILY_TASK_TYPES[number];
/** 自訂任務檔額外允許 CloseDown。 */
export declare const CUSTOM_TASK_TYPES: readonly ["StartUp", "Fight", "Recruit", "Infrast", "Mall", "Award", "CloseDown"];
export declare function checkStage(stage: unknown): string;
/** 依任務類型產生固定的安全參數。 */
export declare function buildTask(type: DailyTaskType, clientType: MaaClientType, policy: SafetyPolicy, fight?: FightSpec): MaaTask;
export declare function buildDailyTaskFile(types: readonly string[], clientType: MaaClientType, policy: SafetyPolicy, fight?: FightSpec): TaskFile;
export declare function fileMedicine(file: TaskFile): number;
/**
 * 校驗自訂任務檔（只當資料），回傳正規化後的任務檔。
 * 拒絕：未知頂層鍵、未知任務類型、未知參數、variants / strategy 等條件分支、會花資源或上傳資料的值。
 */
export declare function validateCustomTaskFile(doc: unknown, clientType: MaaClientType, policy: SafetyPolicy): TaskFile;
export type TaskStatus = 'Completed' | 'Stopped' | 'Error' | 'Unfinished' | 'Unstarted';
export interface SummaryTask {
    name: string;
    status: TaskStatus;
    duration_s: number | null;
    detail: string[];
}
export interface FightDetail {
    stage: string;
    times: number | null;
    medicine_used: number;
    expiring_used: number;
    stone_used: number;
    drops_seen: boolean;
}
export interface Summary {
    found: boolean;
    tasks: SummaryTask[];
    fights: FightDetail[];
    raw: string[];
}
/**
 * 解析 maa-cli 結束時印在 stdout 的 Summary（run/callback/summary.rs）。
 * 找不到 Summary 標題時 found=false（結果不明）。
 */
export declare function parseSummary(stdout: string): Summary;
