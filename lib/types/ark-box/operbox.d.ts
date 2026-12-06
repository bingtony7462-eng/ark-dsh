/**
 * 從 MAA asst.log 解析 OperBoxInfo，轉成 box_import 的資料形狀。
 *
 * 只讀 log 字串（測試可注入），不做 I/O；`guide_box_build` 負責跑 maa 與寫 store。
 * OperBoxInfo 常見形狀：{"what":"OperBoxInfo","details":{"done":true,"own_opers":[...],"all_opers":[...]}}
 * 或欄位直接在頂層；兩種都吃。
 */
export interface OperBoxInfo {
    done: boolean;
    own_opers: Record<string, unknown>[];
    all_opers: Array<string | Record<string, unknown>>;
}
export interface BoxBuildOperator {
    name: string;
    rarity: number | null;
    elite: number | null;
    level: number | null;
    potential: number | null;
    owned: boolean;
}
/** 取「時間最新」的一筆：asst.log 是 append-only，所以取檔案中最後一個可解析的 OperBoxInfo。 */
export declare function findLatestOperBoxInfo(logText: string): OperBoxInfo | null;
/** own_opers 帶練度；all_opers 只補 own=false 的名字（不覆蓋已有的 own 資料）。 */
export declare function operBoxToImport(info: OperBoxInfo): BoxBuildOperator[];
export declare function operBoxSummary(info: OperBoxInfo): {
    owned: number;
    total: number;
};
