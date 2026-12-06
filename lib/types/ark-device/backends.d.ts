export interface BackendProbe {
    backend: 'playcover' | 'adb' | 'win32';
    tested: boolean;
    connected: boolean | null;
    address: string | null;
    detail: Record<string, unknown>;
    error: string | null;
}
export interface Capture {
    png: Buffer | null;
    error: string | null;
    method: string;
}
export interface DeviceBackend {
    readonly kind: 'playcover' | 'adb' | 'win32';
    probe(signal: AbortSignal): Promise<BackendProbe>;
    screenshot(signal: AbortSignal): Promise<Capture>;
}
export interface AdbConfig {
    adbPath: string;
    serial: string;
    /** adbPath 無法啟動（例如不在 PATH）時依序嘗試的實際存在路徑；只有使用預設 'adb' 時才會提供。 */
    fallbackPaths?: readonly string[];
}
export declare class AdbBackend implements DeviceBackend {
    readonly kind: "adb";
    private cfg;
    /** 實際能啟動的 adb 路徑（探測後確定）。 */
    private resolved;
    constructor(cfg: AdbConfig);
    private serialArgs;
    /** 找出可啟動的 adb：先用設定值，只有「無法啟動」（不是 adb 本身回報錯誤）時才換下一個候選。 */
    private devices;
    /** 目前實際使用的 adb 路徑（探測找到候選後即為該候選）。 */
    get adbPath(): string;
    /** 給其他使用 adb 的地方（例如 device_tap / device_swipe）：必要時先探測一次，回傳能啟動的 adb；都不能啟動則回設定值。 */
    resolveAdbPath(signal: AbortSignal): Promise<string>;
    probe(signal: AbortSignal): Promise<BackendProbe>;
    screenshot(signal: AbortSignal): Promise<Capture>;
}
export interface PlayCoverConfig {
    address: string;
    appNames: string[];
}
export interface MacWindow {
    id: number;
    owner: string;
    title: string;
    onScreen: boolean;
    layer: number;
    bounds: {
        X: number;
        Y: number;
        Width: number;
        Height: number;
    };
}
export declare function parseMaaToolsPort(title: string): string | null;
export declare function tcpProbe(address: string, timeoutMs?: number): Promise<boolean>;
export declare class PlayCoverBackend implements DeviceBackend {
    readonly kind: "playcover";
    private cfg;
    constructor(cfg: PlayCoverConfig);
    findWindow(signal: AbortSignal): Promise<{
        window: MacWindow | null;
        error: string | null;
        titlesReadable: boolean;
    }>;
    probe(signal: AbortSignal): Promise<BackendProbe>;
    screenshot(signal: AbortSignal): Promise<Capture>;
}
