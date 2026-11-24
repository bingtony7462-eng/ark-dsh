/**
 * ark-guide：L1 本地作業庫檢索（唯讀）。P2 Phase A。
 *
 * 資料來源決策：不連 MAA 作業站 / B 站 / prts（端點未經驗證，規格書要求先探測再寫正式邏輯），
 * 只讀使用者自己匯入的 `<dataDir>/guides/*.json`（格式見 library.ts 的 GUIDE_HOW_TO_IMPORT）。
 * 沒有檔案時回 { ok:false, todo:true, reason, how_to_import }，不假裝有資料。
 * 本模組只註冊 tier=query 的工具，不會往遊戲視窗送任何輸入。
 */
import type { Context } from '@deepseek-ai/cordis';
export declare const name = "ark-guide";
export declare const inject: string[];
export declare function apply(ctx: Context): void;
