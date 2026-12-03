/**
 * ark-auto（v1.1）：MAA 日常一條龍。所有遊戲操作都交給 maa-cli 子程序，不使用 device_tap / device_swipe。
 *
 * - 執行類工具 tier=action：由 ark-guard 的 ctx.tools.guard() 門禁（武裝、熔斷、帳本），執行前再以 arkGuard.authorize() 複查碎石與理智藥。
 * - 同一時間只跑一個任務；逾時或中止時終止整棵程序樹；不靜默重試。
 * - dryRun：只產生 argv 與任務檔，不 spawn 任何程序（測試以注入的 CommandRunner 驗證）。
 * - 結果真實性：MAA 結束不等於通關；只把 maa-cli Summary 中看到的內容當證據，其餘一律「unknown」。
 *   結果不明、逾時、非零結束、任務錯誤、資源異常 → 熔斷（停止 → 截圖 → 回報 → 等人工）。
 */
import { Service, type Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { type MaaClientType } from '../ark-maa/index.ts';
import { type CommandRunner } from '../shared/runner.ts';
import { type FightSpec, type TaskFile } from './tasks.ts';
export interface ArkAutoConfig {
    enabled: boolean;
    binary: string;
    profile: string;
    clientType: '' | MaaClientType;
    maxRuntimeMs: number;
    dryRun: boolean;
    dailyTasks: string[];
}
export type RunKind = 'daily' | 'fight' | 'copilot' | 'startup' | 'task';
declare module '@deepseek-ai/cordis' {
    interface Context {
        arkAuto: ArkAuto;
    }
}
interface Target {
    binary: string;
    address: string;
    profile: string;
    dry: boolean;
}
interface Plan {
    argv: string[];
    medicine: number;
    stone?: unknown;
    task_file: string | null;
    task: TaskFile | null;
    fight: FightSpec | null;
    battle: boolean;
    extra?: Record<string, unknown>;
    /** 實際 spawn 前最後一次核對（例如作業雜湊）。 */
    verify?: () => void;
}
export declare class ArkAuto extends Service {
    static inject: string[];
    /** 測試用：注入 CommandRunner（dryRun 驗證不 spawn；紅線測試模擬 maa-cli）。 */
    static runnerOverride: CommandRunner | null;
    static Config: z<ArkAutoConfig>;
    readonly config: ArkAutoConfig;
    private inflight;
    private last;
    constructor(ctx: Context, config: ArkAutoConfig);
    private get guard();
    clientType(): MaaClientType;
    private policy;
    private taskDir;
    /** maa run 會替路徑補副檔名，所以檔名本身不可有點號；回傳不含副檔名的絕對路徑。 */
    private writeTaskFile;
    private dryTarget;
    private realTarget;
    planDaily(target: Target, args: {
        tasks?: unknown;
        fight?: unknown;
    }): Plan;
    private fightSpec;
    planFight(target: Target, args: Record<string, unknown>): Plan;
    planStartup(target: Target): Plan;
    planCopilot(target: Target, args: Record<string, unknown>): Plan;
    planCustom(target: Target, args: Record<string, unknown>): Plan;
    status(): Record<string, unknown>;
    launch(tool: string, kind: RunKind, need: 'fight' | 'run' | 'startup', callSignal: AbortSignal, background: boolean, build: (t: Target) => Plan): Promise<Record<string, unknown>>;
    private notice;
    private execute;
    private evaluate;
    stop(): Promise<Record<string, unknown>>;
}
export declare const toolsPlugin: {
    name: string;
    inject: readonly ["tools", "arkAuto", "arkGuard"];
    apply(ctx: Context): void;
};
export declare const name = "ark-auto";
export declare const inject: string[];
export declare const Config: z<ArkAutoConfig>;
export declare function apply(ctx: Context, config: ArkAutoConfig): void;
export {};
