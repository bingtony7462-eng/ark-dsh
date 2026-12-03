import { type MaaClientType } from './fight.ts';
export interface MaaCommandResult {
    ok: boolean;
    code: number | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
    error?: string;
}
export type CommandRunner = (argv: readonly string[]) => Promise<MaaCommandResult>;
export declare const MAA_EXEC_OVERRIDES: {
    runner?: CommandRunner;
};
/** 統一用上游的 CLIENT_TYPE 清單（不在本地另立一套）。 */
export declare const CLIENT_TYPES: readonly ["Official", "Bilibili", "Txwy", "YoStarEN", "YoStarJP", "YoStarKR"];
export type { MaaClientType };
export interface FightParams {
    /** 省略＝打目前/上次那關（maa-cli 的 STAGE 是位置參數，leave empty to fight current/last stage）。 */
    stage?: string;
    times?: number;
    medicine?: number;
    stone?: number;
    /** 連戰次數（maa-cli --series；上游規則 -1~6）。 */
    series?: number;
    /** 刷到指定掉落即停（我們的字串格式 `itemId=數量`，多筆逗號分隔）。 */
    drops?: string;
    /** 只解析 argv、不連遊戲（maa fight --dry-run）。 */
    dryRun?: boolean;
    /** 已由 resolveClientType 推導好的 --client-type。 */
    clientType?: MaaClientType;
}
/** -D 的格式：itemId=數量（例 30012=100）。多筆用逗號分隔，逐筆驗證避免注入。 */
export declare function normalizeDrops(drops: string | undefined): string[];
/** 執行前的裝置／profile 資訊（由工具層先取得）。 */
export interface FightPreflight {
    address: string;
    profile: string;
    profileDir: string | null;
}
export type BuildResult = {
    ok: true;
    argv: string[];
    deprecated_format?: boolean;
} | {
    ok: false;
    error: string;
    hint: string;
};
/**
 * 組 fight argv：
 * - 有 stage：交給上游 `fightArgv`（含 series / drops / client-type），本層只補 `--dry-run`。
 * - 省略 stage：直接組沒有位置參數的 argv（不塞空字串）。
 */
export declare function buildFightArgs(p: FightParams, preflight: FightPreflight): BuildResult;
/** ark-core server → MAA CLIENT_TYPE（用上游 resolveClientType，推不出或矛盾就回錯誤）。 */
export declare function clientTypeForServer(server: string, override?: string): {
    client_type: MaaClientType;
} | {
    error: string;
};
/** 組 startup argv：`startup <CLIENT_TYPE> -a <serial> -p <profile>`。 */
export declare function buildStartupArgs(clientType: MaaClientType, address: string, profile: string): BuildResult;
/** 跑 maa（或測試注入的 runner）。回合很長，給 15 分鐘上限；逾時會如實回報。 */
export declare function runMaaCommand(binary: string, argv: readonly string[], timeoutMs?: number): Promise<MaaCommandResult>;
