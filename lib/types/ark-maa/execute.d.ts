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
    /**
     * maa-cli 的 --client-type（Official/Txwy/…）。不帶的話 MaaCore 會用預設（國服）資源，
     * 台服畫面全部認不出來——2026-11-26 實測：不帶時卡在 Fight@GoLastBattle（簡繁 OCR 不符）。
     */
    clientType?: MaaClientType;
}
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
 * - 有 stage：`fight <stage> --times N --medicine M --stone 0 -a <serial> -p <profile>`（stage 走 upstream 白名單）
 * - 省略 stage：`fight --times N --medicine M --stone 0 -a <serial> -p <profile>`（不塞空字串，直接省略位置參數）
 */
export declare function buildFightArgs(p: FightParams, preflight: FightPreflight): BuildResult;
export interface CopilotParams {
    /** 作業 id（數字／prts://id／maa://id（舊））、或本機 JSON 路徑。 */
    uri: string;
    formation?: boolean;
    address: string;
    profile: string;
    /** 同 fight：不帶 MaaCore 會用國服資源，台服畫面認不出來。 */
    clientType?: MaaClientType;
}
/**
 * 組 copilot argv：`copilot <uri> [--formation] [--client-type T] -a <serial> -p <profile>`。
 *
 * maa-cli 0.7.8 已把 `maa://` 標成 deprecated（訊息：use prts://<id> or prts://s<id>）：
 *   - 純數字 → `prts://<id>`
 *   - `prts://<id>`、`prts://s<id>`（作業集）→ 原樣
 *   - `maa://<id>`、`maa://<id>s`（舊格式）→ 透傳並標 `deprecated_format: true`
 *   - 本機 `.json` 路徑 → 原樣
 *   - 其他 scheme（例如 https://）→ 明確拒絕，不硬塞給 maa-cli
 */
export declare function buildCopilotArgs(p: CopilotParams): BuildResult;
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
