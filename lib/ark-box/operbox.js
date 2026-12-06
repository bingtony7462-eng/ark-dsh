/**
 * 從 MAA asst.log 解析 OperBoxInfo，轉成 box_import 的資料形狀。
 *
 * 只讀 log 字串（測試可注入），不做 I/O；`guide_box_build` 負責跑 maa 與寫 store。
 * OperBoxInfo 常見形狀：{"what":"OperBoxInfo","details":{"done":true,"own_opers":[...],"all_opers":[...]}}
 * 或欄位直接在頂層；兩種都吃。
 */
/** 從一段文字裡取出 balanced JSON 物件；失敗回 null。 */
function balancedJsonAt(text, start) {
    if (text[start] !== '{')
        return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (inString) {
            if (escaped)
                escaped = false;
            else if (c === '\\')
                escaped = true;
            else if (c === '"')
                inString = false;
            continue;
        }
        if (c === '"') {
            inString = true;
            continue;
        }
        if (c === '{')
            depth += 1;
        else if (c === '}') {
            depth -= 1;
            if (depth === 0)
                return text.slice(start, i + 1);
        }
    }
    return null;
}
function asInfo(parsed) {
    const wrapper = parsed.details && typeof parsed.details === 'object' ? parsed.details : parsed;
    const own = Array.isArray(wrapper.own_opers) ? wrapper.own_opers : null;
    const all = Array.isArray(wrapper.all_opers) ? wrapper.all_opers : null;
    if (!own || !all)
        return null;
    return {
        done: wrapper.done !== false,
        own_opers: own.filter((o) => !!o && typeof o === 'object' && !Array.isArray(o)),
        all_opers: all,
    };
}
/** 取「時間最新」的一筆：asst.log 是 append-only，所以取檔案中最後一個可解析的 OperBoxInfo。 */
export function findLatestOperBoxInfo(logText) {
    const marker = /"what"\s*:\s*"OperBoxInfo"/g;
    let match;
    let latest = null;
    while ((match = marker.exec(logText)) !== null) {
        let start = logText.lastIndexOf('{', match.index);
        while (start >= 0) {
            const jsonText = balancedJsonAt(logText, start);
            if (jsonText) {
                try {
                    const parsed = JSON.parse(jsonText);
                    if (parsed.what === 'OperBoxInfo') {
                        const info = asInfo(parsed);
                        if (info)
                            latest = info;
                        break;
                    }
                }
                catch { /* 繼續往前找 */ }
            }
            start = logText.lastIndexOf('{', start - 1);
        }
    }
    return latest;
}
/** own_opers 帶練度；all_opers 只補 own=false 的名字（不覆蓋已有的 own 資料）。 */
export function operBoxToImport(info) {
    const out = [];
    const seen = new Set();
    for (const raw of info.own_opers) {
        const name = typeof raw.name === 'string' ? raw.name.trim() : '';
        if (!name || seen.has(name))
            continue;
        seen.add(name);
        const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
        out.push({
            name,
            rarity: n(raw.rarity),
            elite: n(raw.elite),
            level: n(raw.level),
            potential: n(raw.potential),
            owned: true,
        });
    }
    for (const raw of info.all_opers) {
        const name = typeof raw === 'string' ? raw.trim() : (raw && typeof raw === 'object' && typeof raw.name === 'string' ? String(raw.name).trim() : '');
        if (!name || seen.has(name))
            continue;
        seen.add(name);
        out.push({ name, rarity: null, elite: null, level: null, potential: null, owned: false });
    }
    return out;
}
export function operBoxSummary(info) {
    const ops = operBoxToImport(info);
    return { owned: ops.filter(o => o.owned).length, total: ops.length };
}
