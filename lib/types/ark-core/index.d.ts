/**
 * ark-core：全域設定、狀態落地、模組登記、自動偵測與 ark_status / ark_configure。
 * P0 範圍：設定（含 SQLite 持久化覆寫）、SQLite/JSONL、run_id、ark_status（唯讀）、ark_configure（僅改設定）。
 * 任務狀態機、模式（follow/self/hybrid）、任務設定單屬 P1 之後，尚未實作。
 */
import { Service, type Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { type ToolDefinition } from '@deepseek-ai/dsh-tools';
import { ArkStore } from './store.ts';
import { type ArkToolTier } from '../shared/tool-helpers.ts';
export type Server = 'cn' | 'tw' | 'global' | 'jp' | 'unset';
export type Runtime = 'auto' | 'playcover' | 'adb' | 'win32' | 'unset';
export type ConcreteRuntime = 'playcover' | 'adb' | 'win32';
export interface ArkCoreConfig {
    server: Server;
    runtime: Runtime;
    account: string;
    timezone: string;
    dataDir: string;
}
export interface PersistedPrefs {
    server?: Server;
    runtime?: Runtime;
    account?: string;
    timezone?: string;
    windowTitles?: string[];
    processName?: string;
    adbSerial?: string;
    playcoverAddress?: string;
}
export interface ModuleInfo {
    stage: string;
    implemented: boolean;
    note?: string;
}
/**
 * 工具宣告：模組只能宣告「這個工具是我註冊的」（名稱 + 來源 + 權限層級 tier）。
 * tier 由宣告的模組在 registerArkTool 提供，ark-guard 依 tier 決定放行或門禁；
 * readOnly 之類的權限自報一律忽略並記錄（唯讀與否由 guard 決定）。
 */
export interface ToolDeclaration {
    name: string;
    source: string;
    tier?: ArkToolTier;
}
export interface DeclaredTool {
    name: string;
    source: string;
    tier?: ArkToolTier;
    declared_at: string;
}
/** 其他模組回報自身狀態給 ark_status 用的介面（由各服務實作）。 */
export interface StatusProvider {
    status(signal: AbortSignal): Promise<Record<string, unknown>>;
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        ark: ArkCore;
    }
}
/** 規格 v1.1 指定 macOS 路徑；Windows 用 %APPDATA%\\ark-dsh（使用者新增需求）。 */
export declare function defaultDataDir(platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv): string;
export declare const DEFAULT_DATA_DIR: string;
export declare class ArkCore extends Service {
    static Config: z<ArkCoreConfig>;
    readonly config: ArkCoreConfig;
    readonly store: ArkStore;
    readonly bootId: string;
    readonly modules: Map<string, ModuleInfo>;
    /** 工具宣告表：ark-guard 只認這張表（宣告放在 core，避免 guard 與工具插件的載入順序耦合）。 */
    readonly toolDeclarations: Map<string, DeclaredTool>;
    private readonly ignoredReadOnlyClaims;
    constructor(ctx: Context, config: ArkCoreConfig);
    newRunId(): string;
    getPrefs(): PersistedPrefs;
    savePrefs(patch: PersistedPrefs): PersistedPrefs;
    /** 整合 cordis.yml 設定與 SQLite 內透過 ark_configure 儲存的偏好（明確寫在 cordis.yml 的非預設值優先，否則用已儲存偏好）。 */
    effectiveSettings(): {
        server: Server;
        runtime: Runtime;
        account: string;
        timezone: string;
        prefs: PersistedPrefs;
        source: Record<string, 'config' | 'saved' | 'default'>;
    };
    registerModule(name: string, info: ModuleInfo): () => void;
    /** 宣告「這個工具是誰註冊的、屬於哪個 tier」。readOnly 之類的權限自報一律忽略並記錄。 */
    declareTools(decls: readonly ToolDeclaration[]): () => void;
    /** 有多少次模組自報 readOnly 被忽略（給 ark_status / guard 稽核看）。 */
    get readOnlyClaimsIgnored(): number;
    ignoredReadOnlyClaimsSnapshot(): {
        name: string;
        source: string;
        claim: unknown;
        at: string;
    }[];
    /**
     * 舊 API 的委派入口：等於 registerArkTool(ctx, { module, tier }, definition)（單一入口在 shared/tool-helpers.ts）。
     * 新代碼請直接用 shared 的 registerArkTool；這裡留著是為了讓 ctx.ark.registerArkTool 仍然可用。
     */
    registerArkTool(name: string, definition: ToolDefinition, meta: {
        module: string;
        tier: ArkToolTier;
    }): () => void;
}
/** ark_status（唯讀總覽）與 ark_configure（对话內免改檔設定，隨插即用）。 */
export declare const statusPlugin: {
    name: string;
    inject: readonly ["tools", "ark"];
    apply(ctx: Context): void;
};
export declare const name = "ark-core";
export declare const inject: string[];
export declare const Config: z<ArkCoreConfig>;
export declare function apply(ctx: Context, config: ArkCoreConfig): void;
export { registerArkTool, getArkToolDeclaration, listArkToolDeclarations, type ArkToolMeta, type ArkToolTier } from '../shared/tool-helpers.ts';
