/**
 * ark-box：倉庫（幹員/精英化/技能/潛能）匯入與查詢。P2 Phase A。
 *
 * 資料來源決策：帳號倉庫沒有已驗證的公開端點可安全取得（也不該由插件自己去抓），
 * 所以只接受使用者匯入的 JSON（貼上 json 或指定本機 path），寫進 ArkStore 的 SQLite kv。
 * 匯入是 tier=configure（只改本機資料，不碰遊戲）；查詢是 tier=query。
 * 沒有任何工具會往遊戲視窗送輸入。
 */
import type { Context } from '@deepseek-ai/cordis';
export declare const name = "ark-box";
export declare const inject: string[];
export declare function apply(ctx: Context): void;
