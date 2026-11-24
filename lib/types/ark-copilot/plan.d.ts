/**
 * copilot dry-run：把一份作業攤平成「會做哪些動作、需要哪些幹員、預估費用」。
 * 只做計算與比對，**不呼叫 MAA、不送輸入、不開遊戲**。
 *
 * 幹員比對用 ArkStore 裡的 box 資料（box_import 匯入）；沒有 box 就明說跳過比對，
 * 不做「應該可以吧」的猜測。
 */
import type { BoxRoster } from '../ark-box/roster.ts';
export interface PlanAction {
    index: number;
    type: string;
    name: string | null;
    location: [number, number] | null;
    direction: string | null;
    cost: number | null;
    note: string | null;
}
export interface PlanOperator {
    name: string;
    skill: number | null;
    skill_usage: number | null;
    requirements: Record<string, number> | null;
    listed_in_opers: boolean;
}
export interface DryRunConflict {
    at: number | null;
    message: string;
}
export interface BoxComparison {
    checked: boolean;
    note: string;
    missing: string[];
    underleveled: {
        name: string;
        reasons: string[];
        have: Record<string, number | null>;
    }[];
}
export interface DryRunResult {
    ok: boolean;
    todo: boolean;
    stage: string | null;
    title: string | null;
    errors: string[];
    warnings: string[];
    plan: {
        actions_total: number;
        by_type: Record<string, number>;
        timeline: PlanAction[];
        operators: PlanOperator[];
        cost: {
            total: number;
            declared_deploys: number;
            unknown_deploys: number;
            note: string;
        };
    } | null;
    conflicts: DryRunConflict[];
    box: BoxComparison;
    notes: string[];
}
/** 攤平 + 衝突檢查；回傳值只包含計算結果，不代表已執行。 */
export declare function dryRunCopilot(input: unknown, roster: BoxRoster | null): DryRunResult;
