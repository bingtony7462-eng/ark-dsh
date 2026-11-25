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
    stage: string;
    times?: number;
    medicine?: number;
    stone?: number;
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
} | {
    ok: false;
    error: string;
    hint: string;
};
/** 組 fight argv：`fight <stage> --times N --medicine M --stone 0 -a <serial> -p <profile>`。 */
export declare function buildFightArgs(p: FightParams, preflight: FightPreflight): BuildResult;
export interface CopilotParams {
    /** 作業 id（數字／maa://id）、或本機 JSON 路徑。 */
    uri: string;
    formation?: boolean;
    address: string;
    profile: string;
}
/** 組 copilot argv：`copilot <uri> [--formation] -a <serial> -p <profile>`。 */
export declare function buildCopilotArgs(p: CopilotParams): BuildResult;
/** 跑 maa（或測試注入的 runner）。回合很長，給 15 分鐘上限；逾時會如實回報。 */
export declare function runMaaCommand(binary: string, argv: readonly string[]): Promise<MaaCommandResult>;
