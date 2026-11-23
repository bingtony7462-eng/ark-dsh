export type GuardEventType = 'breaker_tripped' | 'limit_blocked' | 'approval_requested' | 'approval_resolved' | 'guard_armed' | 'guard_arm_rejected' | 'guard_bypass';
export interface GuardEvent {
    id: string;
    ts: string;
    type: GuardEventType;
    /** 規則代碼，例如 stone_forbidden / medicine_limit / circuit_open。 */
    code: string;
    severity: 'warn' | 'critical';
    title: string;
    /** 可直接轉述給使用者的一句話。 */
    message: string;
    requires_human: boolean;
    stage: string | null;
    step: string | null;
    missing: string[];
    detail: Record<string, unknown>;
}
export interface Notifier {
    deliver(event: GuardEvent): void | Promise<void>;
}
/** 預設落地：<dir>/notifications-YYYY-MM-DD.jsonl，一行一個事件。 */
export declare class JsonlNotifier implements Notifier {
    readonly dir: string;
    constructor(dir: string);
    deliver(event: GuardEvent): void;
}
/** 測試 / 記憶體內用：留下所有事件，不碰磁碟。 */
export declare class CollectingNotifier implements Notifier {
    readonly events: GuardEvent[];
    deliver(event: GuardEvent): void;
}
/** 一次送給多個 notifier（例如 JSONL + 未來的渠道）。單一失敗不影響其他。 */
export declare class FanoutNotifier implements Notifier {
    readonly targets: Notifier[];
    constructor(targets: Notifier[]);
    deliver(event: GuardEvent): Promise<void>;
}
export declare function makeEvent(input: {
    type: GuardEventType;
    code: string;
    severity: 'warn' | 'critical';
    title: string;
    message: string;
    requires_human: boolean;
    stage?: string | null;
    step?: string | null;
    missing?: string[];
    detail?: Record<string, unknown>;
    now?: Date;
}): GuardEvent;
