/**
 * 熔斷訊息組裝：把 TripRecord + 現場證據變成「可以直接轉述給使用者」的一句話。
 * 三個必備元素：停在哪一步、缺什麼（缺視窗／缺裝置／缺 MAA／缺設定）、是否需要人介入。
 * 只依賴呼叫方給的證據與 guard 快取；沒有證據就明說「未探測」，不猜。
 */
import type { TripRecord } from './breaker.ts';
export type MissingKind = 'window' | 'device' | 'maa' | 'settings';
export interface DeviceEvidence {
    active_backend: string | null;
    connected: boolean | null;
    error: string | null;
}
export interface MaaEvidence {
    found: boolean;
    core_ready: boolean;
}
export interface GuardSnapshot {
    settings: {
        runtime: string;
        server: string;
    };
    device: DeviceEvidence | null;
    maa: MaaEvidence | null;
}
export interface Diagnosis {
    missing: MissingKind[];
    unprobed: MissingKind[];
    missing_labels: string[];
    unprobed_labels: string[];
}
export declare function diagnose(snapshot: GuardSnapshot): Diagnosis;
export interface TransferSummary {
    code: TripRecord['code'];
    stage: string;
    step: string;
    reason_text: string;
    missing: MissingKind[];
    unprobed: MissingKind[];
    missing_labels: string[];
    unprobed_labels: string[];
    requires_human: boolean;
    human_action: string;
    message: string;
}
export declare function describeTrip(trip: TripRecord): string;
/** 組成可轉述的一句話：停在哪、為什麼停、缺什麼、要不要人。 */
export declare function buildTransfer(trip: TripRecord, snapshot: GuardSnapshot): TransferSummary;
