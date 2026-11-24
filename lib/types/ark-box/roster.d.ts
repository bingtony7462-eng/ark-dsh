/**
 * ark-box 純邏輯：倉庫資料的格式定義、正規化與查詢。
 *
 * 資料來源決策：幹員/精英化/技能/潛能屬於帳號資料，沒有已驗證的公開端點可安全取得；
 * 因此只接受「使用者自己匯出或貼上的 JSON」，寫進 ArkStore 的 kv（SQLite），
 * 不做任何網路請求、不臆造遊戲 API。格式見 BOX_HOW_TO_IMPORT。
 */
export declare const BOX_FORMAT = "ark-box/1";
export interface BoxSkill {
    name: string | null;
    level: number | null;
    mastery: number | null;
}
export interface BoxOperator {
    name: string;
    rarity: number | null;
    elite: number | null;
    level: number | null;
    potential: number | null;
    skills: BoxSkill[];
    owned: boolean;
    note: string | null;
}
export interface BoxRoster {
    format: string;
    source: string | null;
    updated_at: string;
    operators: BoxOperator[];
}
export interface BoxQuery {
    name?: string;
    rarity?: number;
    elite?: number;
    skill?: string;
    potential?: number;
    limit?: number;
}
export declare const BOX_HOW_TO_IMPORT: string[];
/** 正規化使用者輸入（陣列或 { format, source, operators }）；有任何錯誤就整批拒絕，不寫半套。 */
export declare function normalizeRoster(input: unknown, source: string | null): {
    roster: BoxRoster | null;
    errors: string[];
};
/** 按名稱 / 稀有度 / 精英化 / 技能 / 潛能查詢（全部條件都要滿足）。 */
export declare function searchOperators(roster: BoxRoster, q: BoxQuery): BoxOperator[];
