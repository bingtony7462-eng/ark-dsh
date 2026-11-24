/**
 * copilot 失敗歸因：只讀既有資料（使用者貼上的 log／本機 log 檔／ArkStore box），
 * 做「可能性排序 + 依據」，**不重跑、不呼叫 MAA、不送輸入**。
 *
 * 兩種 log 來源：
 * 1. ark-dsh 自己的 JSONL（`<dataDir>/logs/*.jsonl` 或 guard 的 events）——這是本專案實際產生、格式已知的，
 *    以結構化事件（kind / data.code）判斷，可信度較高。
 * 2. MAA 原始 log 文字——本專案沒有實機 MAA log 實據，文字規則屬 best-effort，
 *    會在 notes 明說「文字規則未經真實 MAA log 驗證」。
 */
import type { BoxRoster } from '../ark-box/roster.ts';
export interface Hypothesis {
    cause: string;
    label: string;
    score: number;
    confidence: 'high' | 'medium' | 'low';
    evidence: string[];
}
export interface DiagnoseInput {
    logText: string;
    logSource: string;
    /** 作業 JSON（已解析）；null 代表沒提供。 */
    copilot: unknown | null;
    roster: BoxRoster | null;
}
export interface DiagnoseResult {
    hypotheses: Hypothesis[];
    notes: string[];
}
export declare function diagnoseCopilotFailure(input: DiagnoseInput): DiagnoseResult;
