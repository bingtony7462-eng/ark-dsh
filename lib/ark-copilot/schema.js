/**
 * MAA Copilot JSON 校驗（只驗「協議上會讓 MAA 直接失敗」的欄位，不靜默修資料）。
 *
 * 協議依據：MAA Copilot Schema 文件 https://docs.maa.plus/en-us/protocol/copilot-schema.html
 * （本檔沿用 D:\ark-dsh v1 的 copilot/schema.js；v1 已把該文件列為協議參考，這裡只做 TS 化與補 doc.title 檢查。）
 *
 * 注意：action type / direction / skill_usage 的清單取自該協議文件；
 * 若 MAA 之後新增值，本檔會把它們判成 error——遇到時請以實際 MAA 版本為準再更新此表。
 */
export const COPILOT_ACTION_TYPES = ['Deploy', 'Skill', 'Retreat', 'SpeedUp', 'BulletTime', 'SkillDaemon'];
export const COPILOT_DIRECTIONS = ['Right', 'Left', 'Up', 'Down', 'None'];
export const SKILL_USAGE_VALUES = [0, 1, 2, 3];
/** 格子座標合理上限：明日方舟地圖遠小於這個值；超過幾乎一定是誤填像素座標。 */
export const MAX_GRID = 30;
export function validateCopilot(input) {
    const errors = [];
    const warnings = [];
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return { ok: false, errors: ['copilot 必須是物件'], warnings };
    }
    const doc = input;
    if (typeof doc.stage_name !== 'string' || doc.stage_name.trim() === '') {
        errors.push('stage_name 必填且必須是非空字串');
    }
    else if (doc.stage_name.length > 64) {
        errors.push('stage_name 過長（>64）');
    }
    if (doc.doc !== undefined) {
        if (typeof doc.doc !== 'object' || doc.doc === null || Array.isArray(doc.doc))
            errors.push('doc 必須是物件');
        else {
            const title = doc.doc.title;
            if (typeof title !== 'string' || title.trim() === '')
                warnings.push('doc.title 是空的（作業站上會沒有標題；不影響執行）');
        }
    }
    else {
        warnings.push('缺少 doc（作業站上沒有標題／說明；不影響執行）');
    }
    if (doc.opers !== undefined) {
        if (!Array.isArray(doc.opers))
            errors.push('opers 必須是陣列');
        else {
            doc.opers.forEach((oper, i) => {
                if (!oper || typeof oper !== 'object' || Array.isArray(oper)) {
                    errors.push(`opers[${i}] 不是物件`);
                    return;
                }
                const o = oper;
                if (typeof o.name !== 'string' || o.name.trim() === '')
                    errors.push(`opers[${i}].name 必填`);
                if (o.skill !== undefined && ![1, 2, 3].includes(Number(o.skill)))
                    errors.push(`opers[${i}].skill 必須是 1/2/3`);
                if (o.skill_usage !== undefined && !SKILL_USAGE_VALUES.includes(Number(o.skill_usage))) {
                    errors.push(`opers[${i}].skill_usage 必須是 0/1/2/3`);
                }
                if (o.requirements !== undefined) {
                    if (typeof o.requirements !== 'object' || o.requirements === null || Array.isArray(o.requirements)) {
                        errors.push(`opers[${i}].requirements 必須是物件`);
                    }
                    else {
                        for (const key of ['elite', 'level', 'potential', 'module']) {
                            const v = o.requirements[key];
                            if (v !== undefined && (!Number.isInteger(Number(v)) || Number(v) < 0)) {
                                errors.push(`opers[${i}].requirements.${key} 必須是非負整數`);
                            }
                        }
                    }
                }
            });
        }
    }
    if (!Array.isArray(doc.actions))
        errors.push('actions 必填且必須是陣列');
    else if (doc.actions.length === 0)
        errors.push('actions 不能是空陣列（MAA 會直接判定作業無效）');
    else {
        doc.actions.forEach((action, i) => {
            const at = `actions[${i}]`;
            if (!action || typeof action !== 'object' || Array.isArray(action)) {
                errors.push(`${at} 不是物件`);
                return;
            }
            const a = action;
            if (!COPILOT_ACTION_TYPES.includes(String(a.type))) {
                errors.push(`${at}.type「${String(a.type)}」不合法（可用 ${COPILOT_ACTION_TYPES.join('/')}）`);
                return;
            }
            if (a.type !== 'SpeedUp' && a.type !== 'BulletTime' && a.type !== 'SkillDaemon') {
                // SkillDaemon 是全域開關（協議上不需要幹員名）；v1 把它一起要求 name，這裡修正並保留註記。
                if (typeof a.name !== 'string' || a.name.trim() === '')
                    errors.push(`${at}.name 必填（${String(a.type)} 需要幹員名）`);
            }
            if (a.type === 'Deploy') {
                if (!Array.isArray(a.location) || a.location.length !== 2) {
                    errors.push(`${at}.location 必須是 [x, y] 兩個整數的格子座標`);
                }
                else {
                    const [x, y] = a.location;
                    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) {
                        errors.push(`${at}.location 必須是兩個非負整數`);
                    }
                    else if (x > MAX_GRID || y > MAX_GRID) {
                        errors.push(`${at}.location [${x},${y}] 看起來是像素座標；Copilot 協議要的是地圖格子座標（0..${MAX_GRID}）`);
                    }
                }
                if (a.direction !== undefined && !COPILOT_DIRECTIONS.includes(String(a.direction))) {
                    errors.push(`${at}.direction「${String(a.direction)}」不合法（可用 ${COPILOT_DIRECTIONS.join('/')}；注意大小寫）`);
                }
            }
            for (const key of ['cost', 'kills', 'cost_changes', 'pre_delay', 'post_delay', 'timeout']) {
                if (a[key] !== undefined) {
                    const n = Number(a[key]);
                    if (!Number.isFinite(n) || n < 0)
                        errors.push(`${at}.${key} 必須是 ≥0 的數字`);
                }
            }
            if (a.cost !== undefined && a.kills !== undefined)
                warnings.push(`${at} 同時有 cost 與 kills；MAA 通常只認其中一個條件`);
        });
    }
    if (doc.groups !== undefined) {
        if (!Array.isArray(doc.groups))
            errors.push('groups 必須是陣列');
        else
            doc.groups.forEach((g, i) => { if (!Array.isArray(g))
                errors.push(`groups[${i}] 必須是幹員名稱陣列`); });
    }
    return { ok: errors.length === 0, errors, warnings };
}
