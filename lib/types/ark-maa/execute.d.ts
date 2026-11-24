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
/** 關卡代號白名單（避免任意字串被當參數傳進 maa）。 */
export declare const STAGE_RE: RegExp;
export interface FightParams {
    stage: string;
    times?: number;
    medicine?: number;
    stone?: number;
}
export type BuildResult = {
    ok: true;
    argv: string[];
} | {
    ok: false;
    error: string;
    hint: string;
};
/** `maa run fight --stage … --times … --medicine … --stone 0`（碎石永遠送 0，>0 直接拒絕）。 */
export declare function buildFightArgs(p: FightParams): BuildResult;
export interface CopilotParams {
    /** 作業 id（數字／maa://id）、或本機 JSON 路徑。 */
    uri: string;
    formation?: boolean;
}
export declare function buildCopilotArgs(p: CopilotParams): BuildResult;
/** 跑 maa（或測試注入的 runner）。回合很長，給 15 分鐘上限；逾時會如實回報。 */
export declare function runMaaCommand(binary: string, argv: readonly string[]): Promise<MaaCommandResult>;
