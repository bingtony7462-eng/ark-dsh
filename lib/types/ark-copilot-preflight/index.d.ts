/**
 * ark-copilot-preflight：copilot 作業「可執行性」預檢（tier=query，只讀不算、不執行 MAA）。
 *
 * 把線下驗過的判定正式化：作業 JSON（prts://／純數字／JSON 字串／本機 .json）+ ArkStore 的 box，
 * 逐隻幹員回 verdict/rule，最後給 runnable。**不 spawn、不寫檔、不呼叫工具層**；
 * 作業抓取沿用 ark-maa 的 prts 路徑，box 讀 ArkStore 的 `ark.box.roster`。
 */
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { type CapsOverride } from './rules.ts';
export interface PreflightConfig {
    /** 個別 rarity×elite 的等級上限覆寫（預設 caps 見 DEFAULT_CAPS）。 */
    caps: CapsOverride[];
}
export declare const name = "ark-copilot-preflight";
export declare const inject: string[];
export declare function apply(ctx: Context, config?: PreflightConfig): void;
export declare const Config: z<PreflightConfig>;
declare const _default: {
    name: string;
    inject: string[];
    apply: typeof apply;
    Config: z<PreflightConfig>;
};
export default _default;
export { DEFAULT_CAPS, LEGAL_ELITES, evaluateCopilotPreflight } from './rules.ts';
export type { PreflightResult } from './rules.ts';
