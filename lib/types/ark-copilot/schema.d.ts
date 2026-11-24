/**
 * MAA Copilot JSON 校驗（只驗「協議上會讓 MAA 直接失敗」的欄位，不靜默修資料）。
 *
 * 協議依據：MAA Copilot Schema 文件 https://docs.maa.plus/en-us/protocol/copilot-schema.html
 * （本檔沿用 D:\ark-dsh v1 的 copilot/schema.js；v1 已把該文件列為協議參考，這裡只做 TS 化與補 doc.title 檢查。）
 *
 * 注意：action type / direction / skill_usage 的清單取自該協議文件；
 * 若 MAA 之後新增值，本檔會把它們判成 error——遇到時請以實際 MAA 版本為準再更新此表。
 */
export declare const COPILOT_ACTION_TYPES: readonly ["Deploy", "Skill", "Retreat", "SpeedUp", "BulletTime", "SkillDaemon"];
export declare const COPILOT_DIRECTIONS: readonly ["Right", "Left", "Up", "Down", "None"];
export declare const SKILL_USAGE_VALUES: readonly [0, 1, 2, 3];
/** 格子座標合理上限：明日方舟地圖遠小於這個值；超過幾乎一定是誤填像素座標。 */
export declare const MAX_GRID = 30;
export interface CopilotValidation {
    ok: boolean;
    errors: string[];
    warnings: string[];
}
/** 同時回傳寬鬆的 copilot 物件（供 dry-run 使用；不修改原始資料）。 */
export interface CopilotDocument {
    stage_name?: unknown;
    doc?: unknown;
    opers?: unknown;
    actions?: unknown;
    groups?: unknown;
    [key: string]: unknown;
}
export declare function validateCopilot(input: unknown): CopilotValidation;
