export interface AdbCommandResult {
    ok: boolean;
    code: number | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
    error?: string;
}
export type AdbRunner = (args: readonly string[]) => Promise<AdbCommandResult>;
export declare const DEVICE_INPUT_OVERRIDES: {
    runner?: AdbRunner;
};
export declare const COORD_MIN = 0;
export declare const COORD_MAX = 100000;
export declare function validCoord(v: unknown): v is number;
export declare function buildTapArgs(serial: string, x: number, y: number): string[];
export declare function buildSwipeArgs(serial: string, x1: number, y1: number, x2: number, y2: number, durationMs: number): string[];
/** 只走 adb：其他 runtime 一律明確拒絕（不回退、不硬跑）。 */
export declare function inputBackendError(runtime: string): string | null;
export declare function runAdbCommand(adbPath: string, args: readonly string[]): Promise<AdbCommandResult>;
