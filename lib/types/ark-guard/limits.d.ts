/** 紅線：碎石恆 0。任何模式、任何批准都不得花碎石。 */
export declare const STONE_ALLOWANCE = 0;
/** 理智藥預設每日上限：0 = 未授權不得使用（fail-closed，需在設定裡明確打開）。 */
export declare const DEFAULT_MEDICINE_DAILY_LIMIT = 0;
/**
 * 批准的「人」只能是主人本人：本機主人的 humanId = local-human（channel 成員 humanId）。
 * 白名單寫死在程式裡；任何 agent 的 id、任何其他字串都視為未授權（armed 不成立）。
 */
export declare const APPROVER_WHITELIST: readonly string[];
/**
 * ark 領域前綴：宣告表以外，只有這個前綴會被 guard 視為「ark 領域」治理。
 * 非前綴且未宣告的工具一律不歸 guard 管（dsh 的 read/write/pwsh、Bot 訊息工具照常）。
 */
export declare const ARK_TOOL_PREFIX: RegExp;
/** 預設敏感操作（需外部批准）：公招加急、高星標籤。可由設定 sensitiveTools 追加。 */
export declare const DEFAULT_SENSITIVE_TOOLS: readonly string[];
/** 紅線 9：直接座標輸入工具，只處理突發彈窗、不用於戰鬥。 */
export declare const DEVICE_INPUT_TOOLS: readonly string[];
/** 紅線 9：絕不允許加入 autoApproveTools 自動放行的工具（寫死在程式裡，設定檔無法覆寫）。 */
export declare const NEVER_AUTO_APPROVE_TOOLS: readonly string[];
/** 同步執行期間視為「戰鬥中」的工具（背景任務另經 arkGuard.beginBattle 登記）。 */
export declare const BATTLE_TOOLS: readonly string[];
export interface SpendRequest {
    stone: number;
    medicine: number;
    stone_paths: string[];
    medicine_paths: string[];
}
export declare function isSensitiveTool(name: string, extra?: readonly string[]): boolean;
/** 從參數抓「要花多少碎石／理智藥」。支援物件鍵、布林 true、字串數字與 argv 陣列。 */
export declare function detectSpend(args: unknown): SpendRequest;
/** 參數層的敏感訊號：公招加急開關、高星標籤名稱。 */
export declare function detectSensitiveArgs(args: unknown): string | null;
/** 關卡名稱：參數裡有 stage/level/map 就用它，否則用工具名（同一工具連續失敗）。 */
export declare function stageOf(tool: string, args: unknown): string;
export interface MedicineLedgerState {
    version: 1;
    medicine: Record<string, number>;
}
/** 以指定時區算出「今天是哪一天」（YYYY-MM-DD）。設定時間錯誤時退回 UTC，不猜當地時區。 */
export declare function dayKey(now: Date, timeZone: string): string;
/**
 * 理智藥帳本：每日用量寫回 dataDir（預設 <dataDir>/guard/medicine-ledger.json），
 * 重啟後仍以當日累計為準。寫入失敗會拋錯——記不到帳就不准用，不做「靜默放行」。
 */
export declare class MedicineLedger {
    readonly file: string;
    private state;
    constructor(file: string);
    private read;
    used(day: string): number;
    remaining(day: string, limit: number): number;
    /** 記一筆當日用量並立刻落盤。 */
    commit(day: string, count: number): number;
    snapshot(): Record<string, number>;
}
