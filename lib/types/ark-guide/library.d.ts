/** 本地作業庫檔案格式。 */
export declare const GUIDE_FORMAT = "ark-guide/1";
export interface GuideEntry {
    id: string;
    stage: string;
    title: string | null;
    operators: string[];
    tags: string[];
    author: string | null;
    url: string | null;
    source: string | null;
    note: string | null;
}
export interface GuideFileError {
    file: string;
    error: string;
}
export interface GuideLoad {
    entries: GuideEntry[];
    files: number;
    errors: GuideFileError[];
}
export interface GuideQuery {
    stage?: string;
    operator?: string;
    tag?: string;
    keyword?: string;
    limit?: number;
}
export declare const GUIDE_HOW_TO_IMPORT: string[];
/** 解析單一檔案；回傳錯誤時整檔不採用（避免半套資料）。 */
export declare function parseGuideJson(file: string, text: string): {
    entries: GuideEntry[];
    error: string | null;
};
/** 讀取整個本地作業庫目錄（不存在就回空，不拋錯）。 */
export declare function loadGuides(dir: string): GuideLoad;
/** 按關卡 / 幹員 / 標籤 / 關鍵字檢索；全部條件都要滿足（AND）。 */
export declare function searchGuides(entries: readonly GuideEntry[], q: GuideQuery): GuideEntry[];
