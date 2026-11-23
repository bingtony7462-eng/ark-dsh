/**
 * ark-guard：P1 護欄。資源硬上限（碎石恆 0、理智藥每日上限）、熔斷、權限門禁、通知。
 *
 * 四件事在這裡被程式擋死，不靠呼叫方自律：
 * 1. 宣告式門禁（只鎖 ark 自己註冊的工具）：只認 ark-core 的宣告表（registerArkTool 寫入 name/source/tier）。
 *    域外工具（未宣告且非 ark 前綴）不歸 guard 管；ark 前綴但漏宣告 → fail-closed deny；
 *    tier=query/configure 免武裝直接放行；tier=action/approval 未武裝 deny、武裝後走門禁（approval 另外回 ask）。
 *    舊的硬編唯讀白名單只留作「沒有 tier 的宣告」的 legacy fallback，新工具一律靠 tier。
 * 2. 碎石：任何已宣告的非唯讀工具帶 stone > 0 一律 deny，沒有批准通道（紅線）。
 * 3. 理智藥：每日帳本落盤，超過上限直接 deny，且記不到帳就不放行。
 * 4. 權限門禁：敏感操作走 dsh 的 tools/pre-execute waterfall 回 'ask'；沒有 approval 服務時
 *    dsh 本身 fail-closed（P0 README 已證實），guard 只負責發出 ask 與留下批准記錄。
 *
 * 階段紀律：guard 預設「未武裝」（armed=false 或 approver 不在白名單），所有執行類工具一律 deny，
 * ark_status 的 capabilities 仍是 query_only。武裝要人在設定裡同時給 armed 與 approver=local-human。
 */
import { Service, type Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import type { PreToolDecision, ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools';
import { CircuitBreaker, type TripRecord } from './breaker.ts';
import { MedicineLedger } from './limits.ts';
import { type DeviceEvidence, type GuardSnapshot, type TransferSummary } from './transfer.ts';
import { ApprovalAudit, BypassTrace, StartupTrace } from './audit.ts';
import { type Notifier } from './notify.ts';
import type { ScreenshotCheck } from '../shared/png.ts';
import type { ToolDeclaration } from '../ark-core/index.ts';
export interface ArkGuardConfig {
    enabled: boolean;
    armed: boolean;
    approver: string;
    medicineDailyLimit: number;
    maxConsecutiveFailures: number;
    maxConsecutiveAbnormalScreens: number;
    maxAttemptsPerStage: number;
    stallTimeoutMs: number;
    watchdogIntervalMs: number;
    sensitiveTools: string[];
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        arkGuard: ArkGuard;
    }
}
/**
 * guard 內部的「免武裝」白名單（寫死在程式碼，不信任模組自報）。
 * 語意：這些工具只讀狀態、或只改本機設定，完全不碰遊戲畫面，因此不需要武裝即可呼叫。
 * 新工具要變成「永遠 allow」，只能改這裡並經人工審核。
 * 註：ark_configure 會寫本機 SQLite prefs（不送任何輸入給遊戲），每次呼叫都由 ark-core 落 JSONL 稽核。
 */
export declare const GATE_READ_ONLY_WHITELIST: readonly string[];
export declare class ArkGuard extends Service {
    static inject: string[];
    static Config: z<ArkGuardConfig>;
    readonly config: ArkGuardConfig;
    readonly breaker: CircuitBreaker;
    readonly ledger: MedicineLedger;
    readonly audit: ApprovalAudit;
    readonly startupAudit: StartupTrace;
    readonly bypassAudit: BypassTrace;
    readonly guardDir: string;
    /** 這份 guard 設定的 sha256 指紋；同時寫進啟動留痕與 ark_status。 */
    readonly configFingerprint: string;
    private notifier;
    private readonly pending;
    private readonly inflight;
    private device;
    /** 帳本寫入失敗 → 之後不准再用理智藥（記不到帳就不准用）。 */
    private ledgerBroken;
    constructor(ctx: Context, config: ArkGuardConfig);
    /** 武裝只認設定檔，而且 approver 必須是主人本人（白名單寫死）。 */
    get armed(): boolean;
    get approverAuthorized(): boolean;
    get capabilities(): 'guarded' | 'query_only';
    /** 給指紋與啟動留痕用的設定快照（行為相關欄位，排序後穩定）。 */
    private configSnapshot;
    /**
     * 啟動留痕：每次 boot 都寫一行（含設定指紋），armed 真的成立時再發一筆高優先通知。
     * 這樣 cordis.yml 若被人偷改成 armed=true，事後可以從 startup.jsonl 的指紋變化和通知對出來。
     */
    private writeStartupTrace;
    private notArmedReason;
    setNotifier(notifier: Notifier): void;
    /** P2 的裝置探測每跑一次就回報一次，熔斷訊息才有「缺視窗」的證據。 */
    observeDevice(evidence: DeviceEvidence | null): void;
    snapshot(): GuardSnapshot;
    private maaEvidence;
    private timezone;
    private keyOf;
    /** 對外 API：委派給 core 的宣告表（插件也可以在 apply 時直接呼叫 ctx.ark.declareTools）。 */
    declareTools(decls: readonly ToolDeclaration[]): () => void;
    /** 逃生門：設定 guard.enabled=false 或環境變數 ARK_GUARD_DISABLED=1（後者給「連設定都改不動」時用）。 */
    private bypassActor;
    private auditBypassCall;
    /** 逃生門觸發（初始化時一次）：留稽核 + 發高優先通知。 */
    private recordBypassTrigger;
    /** 逃生門降級：只放行唯讀白名單與域外工具；其餘 ark 領域工具照樣 deny。 */
    private evaluateReadOnly;
    evaluate(exec: ToolExecution): Promise<PreToolDecision>;
    /** tools/execute：呼叫真的派發了（代表批准通過、也代表這次嘗試開始）。 */
    noteDispatched(exec: ToolExecution): Promise<void>;
    /** tools/post-execute：被擋下的 ask 記 denied；真的跑完的記結果（可能熔斷）。 */
    noteResult(exec: ToolExecution, result: ToolExecutionResult): Promise<void>;
    recordScreen(check: Pick<ScreenshotCheck, 'valid' | 'reason'>, stage?: string): Promise<TripRecord | null>;
    beginOperation(stage: string): void;
    progress(): void;
    endOperation(): void;
    tick(now?: number): Promise<TripRecord | null>;
    /** 熔斷訊息（可直接轉述）：停在哪一步、缺什麼、要不要人介入。 */
    transfer(trip?: TripRecord | null): TransferSummary | null;
    private circuitMessage;
    private onTrip;
    private notify;
    private log;
    /** ark_status 用：一眼看完 guard 現況，不含任何操作。 */
    summary(): Record<string, unknown>;
}
export declare const gatePlugin: {
    name: string;
    inject: readonly ["tools", "ark", "arkGuard"];
    apply(ctx: Context): void;
};
export declare const name = "ark-guard";
export declare const inject: string[];
export declare const Config: z<ArkGuardConfig>;
export declare function apply(ctx: Context, config: ArkGuardConfig): void;
