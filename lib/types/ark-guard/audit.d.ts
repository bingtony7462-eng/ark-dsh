export type ApprovalEvent = 'requested' | 'granted' | 'denied';
export interface ApprovalRecord {
    ts: string;
    event: ApprovalEvent;
    /** 動作（工具名，例如 maa_recruit_expedite）。 */
    action: string;
    tool: string;
    call_id: string;
    /** 誰批准。未設定 approver 時記 'unset'，不編造人名。 */
    approved_by: string;
    approval_source: string;
    /** 參數摘要（sha256 前 16 碼），避免把完整參數寫進稽核檔。 */
    args_digest: string;
    stage: string | null;
    reason?: string | null;
}
export declare class ApprovalAudit {
    readonly dir: string;
    constructor(dir: string);
    append(record: ApprovalRecord): void;
}
/** 啟動留痕：每次 boot 寫一行（armed 被偷開時可從這裡比對設定指紋）。 */
export interface StartupRecord {
    ts: string;
    event: 'guard_startup';
    boot_id: string;
    armed_requested: boolean;
    armed_effective: boolean;
    approver: string | null;
    approver_authorized: boolean;
    approver_whitelist: string[];
    config_fingerprint: string;
    config: Record<string, unknown>;
}
export declare class StartupTrace {
    readonly dir: string;
    constructor(dir: string);
    append(record: StartupRecord): void;
}
/** guard 設定（穩定序列化）的 sha256 指紋。 */
export declare function configFingerprint(config: unknown): string;
/** 逃生門稽核：guard 被停用時，啟動一次並對每一次被處理的呼叫留紀錄（誰、何時、為什麼）。 */
export interface BypassTriggerRecord {
    ts: string;
    boot_id: string;
    event: 'guard_bypass_triggered';
    actor: string;
    mode: 'read_only';
    reason: string;
}
export interface BypassCallRecord {
    ts: string;
    boot_id: string;
    event: 'guard_bypassed';
    actor: string;
    tool: string;
    call_id: string | null;
    args_digest: string;
    decision: 'allow' | 'deny';
    reason: string;
}
export declare class BypassTrace {
    readonly dir: string;
    constructor(dir: string);
    append(record: BypassTriggerRecord | BypassCallRecord): void;
}
/** 參數摘要：鍵排序後的正規化 JSON 再取 sha256 前 16 碼。 */
export declare function argsDigest(args: unknown): string;
export declare function stableJson(value: unknown): string;
