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
/** 與上游 fightArgv 相同的 stage 規則（不另立一套、避免兩邊矛盾）。 */
export declare const STAGE_RE: RegExp;
export interface FightParams {
    /** 省略＝打目前/上次那關（maa-cli 的 STAGE 是位置參數，leave empty to fight current/last stage）。 */
    stage?: string;
    times?: number;
    medicine?: number;
    stone?: number;
    /** 連戰次數（maa fight --series，-1～10；-1 關閉切換、0 自動最大）。 */
    series?: number;
    /** 刷到指定掉落就停（maa fight -D，格式 `itemId=數量`，多筆用逗號分隔）。 */
    drops?: string;
    /** 只解析 argv、不連遊戲（maa fight --dry-run）。 */
    dryRun?: boolean;
    /**
     * maa-cli 的 --client-type（Official/Txwy/…）。不帶的話 MaaCore 會用預設（國服）資源，
     * 台服畫面全部認不出來——2026-11-26 實測：不帶時卡在 Fight@GoLastBattle（簡繁 OCR 不符）。
     */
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
} | {
    ok: false;
    error: string;
    hint: string;
};
/**
 * 組 fight argv：
 * - 有 stage：`fight <stage> --times N --medicine M --stone 0 -a <serial> -p <profile>`（stage 走 upstream 白名單）
 * - 省略 stage：`fight --times N --medicine M --stone 0 -a <serial> -p <profile>`（不塞空字串，直接省略位置參數）
 */
export declare function buildFightArgs(p: FightParams, preflight: FightPreflight): BuildResult;
/** maa-cli startup 的 CLIENT_TYPE 值（0.7.8 --help 實測；大小寫固定，跟 profile 的 config= 不同）。 */
export declare const CLIENT_TYPES: readonly ["Official", "Bilibili", "Txwy", "YoStarEN", "YoStarJP", "YoStarKR"];
export type MaaClientType = (typeof CLIENT_TYPES)[number];
/** ark-core server → MAA CLIENT_TYPE。推不出來就回錯誤，不亂猜。 */
export declare function clientTypeForServer(server: string, override?: string): {
    client_type: MaaClientType;
} | {
    error: string;
};
/** 組 startup argv：`startup <CLIENT_TYPE> -a <serial> -p <profile>`。 */
export declare function buildStartupArgs(clientType: MaaClientType, address: string, profile: string): BuildResult;
/** 跑 maa（或測試注入的 runner）。回合很長，給 15 分鐘上限；逾時會如實回報。 */
export declare function runMaaCommand(binary: string, argv: readonly string[], timeoutMs?: number): Promise<MaaCommandResult>;
