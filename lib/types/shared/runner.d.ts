export interface RunOptions {
    timeoutMs: number;
    signal?: AbortSignal;
    env?: NodeJS.ProcessEnv;
    /** 子程序啟動後回報 pid（供 ark_auto_stop 與稽核使用）。 */
    onSpawn?: (pid: number) => void;
    /** 保留的 stdout / stderr 尾段字元數，預設 256 KiB / 64 KiB。 */
    stdoutTail?: number;
    stderrTail?: number;
}
export interface RunOutcome {
    code: number | null;
    /** 結束時的訊號（被終止時）。 */
    signal: string | null;
    timed_out: boolean;
    aborted: boolean;
    pid: number | null;
    stdout: string;
    stderr: string;
    /** spawn 失敗等錯誤；成功啟動時為 null。 */
    error: string | null;
    duration_ms: number;
    /** 是否送出過終止整棵程序樹的指令。 */
    killed_tree: boolean;
}
export type CommandRunner = (bin: string, argv: readonly string[], opts: RunOptions) => Promise<RunOutcome>;
/** 終止整棵程序樹；回傳是否已送出終止指令。 */
export declare function killTree(pid: number, platform?: NodeJS.Platform): boolean;
/**
 * 立即且同步地終止整棵程序樹（不等寬限期）。給插件卸載與 process 'exit' 使用：
 * 這兩個時機之後不會再有事件迴圈，不能依賴 killTree 的延遲 SIGKILL。
 */
export declare function killTreeNow(pid: number, platform?: NodeJS.Platform): boolean;
export declare const defaultRunner: CommandRunner;
