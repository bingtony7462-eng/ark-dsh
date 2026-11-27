import type { Context } from '@deepseek-ai/cordis';
export declare const STAGES_KV = "ark.planner.stages";
export interface StageRecord {
    stage: string;
    cleared: boolean;
    autodeploy: boolean;
    sanity_cost: number | null;
    note: string | null;
    recorded_at: string;
}
export interface StageSuggestion {
    stage: string;
    source: 'material' | 'records';
    cleared: boolean;
    autodeploy: boolean;
    sanity_cost: number | null;
    note: string | null;
    recorded_at: string;
    per_sanity_yield?: number;
    runs_with_budget?: number;
    why: string;
}
export declare function loadRecords(ctx: Context): StageRecord[];
export declare function upsertRecord(records: StageRecord[], patch: {
    stage: string;
    cleared?: boolean;
    autodeploy?: boolean;
    sanity_cost?: number | null;
    note?: string | null;
}): {
    records: StageRecord[];
    record: StageRecord;
    created: boolean;
};
export declare const name = "ark-planner";
export declare const inject: string[];
export declare function apply(ctx: Context): void;
