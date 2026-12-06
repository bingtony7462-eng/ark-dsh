/**
 * ark-copilot-preflight 的純判定核心。
 *
 * 只吃「作業 JSON + box 資料」，回結構化判定；**不連網、不寫檔、不 spawn、不呼叫工具**。
 * 規則是固定的（caps 表 + 稀有度練度門檻 + 核心作業加嚴 + 替補豁免），
 * 任何資料異常都要留下 rule id，方便日後回歸與定位。
 */
/** 各稀有度 × 精英化階段的等級上限（hardcode 預設；可用 config caps 覆寫個別組合）。 */
export const DEFAULT_CAPS = {
    1: { 0: 30 },
    2: { 0: 30, 1: 30 },
    3: { 0: 40, 1: 55 },
    4: { 0: 45, 1: 60, 2: 70 },
    5: { 0: 50, 1: 70, 2: 80 },
    6: { 0: 50, 1: 80, 2: 90 },
};
/** 各稀有度「合法」的精英化階段集合；不在集合內是確定錯誤（MDATA），不是 unknown cap。 */
export const LEGAL_ELITES = {
    1: [0],
    2: [0, 1],
    3: [0, 1],
    4: [0, 1, 2],
    5: [0, 1, 2],
    6: [0, 1, 2],
};
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
function mergeCaps(overrides) {
    const caps = {};
    for (const [r, byElite] of Object.entries(DEFAULT_CAPS))
        caps[Number(r)] = { ...byElite };
    for (const o of overrides ?? []) {
        if (!isInt(o.rarity) || !isInt(o.elite) || !isInt(o.max_level))
            continue;
        (caps[o.rarity] ??= {})[o.elite] = o.max_level;
    }
    return caps;
}
function baseThresholdRule(rarity) {
    if (rarity >= 6)
        return 'R62';
    if (rarity === 5)
        return 'R52';
    if (rarity === 4)
        return 'R4A';
    return 'R3A';
}
function thresholdMessage(rarity, core) {
    if (rarity >= 6)
        return core ? '6★需精英二或等級 ≥70（核心作業加嚴）' : '6★需精英二或等級 ≥60';
    if (rarity === 5)
        return '5★需精英二或等級 ≥50';
    if (rarity === 4)
        return '4★需精英一且等級 ≥40';
    return '3★以下需精英一且等級 ≥30';
}
/** 稀有度門檻（回 true = 通過）。核心作業只加嚴 6★。 */
export function meetsThreshold(rarity, elite, level, core) {
    if (rarity >= 6)
        return elite >= 2 || level >= (core ? 70 : 60);
    if (rarity === 5)
        return elite >= 2 || level >= 50;
    if (rarity === 4)
        return elite >= 1 && level >= 40;
    return elite >= 1 && level >= 30;
}
function overrideFor(name, rarity, overrides) {
    if (!overrides)
        return null;
    if (Object.prototype.hasOwnProperty.call(overrides, name))
        return overrides[name];
    if (rarity !== null && Object.prototype.hasOwnProperty.call(overrides, String(rarity)))
        return overrides[String(rarity)];
    return null;
}
function empty(reason, todo = false) {
    return {
        ok: false, todo, reason, runnable: false, stage_name: null, core_job: false,
        opers_total: 0, key_count: 0, opers: [], reasons: [], skipped_unknown_cap: [],
        stats: { unknown_cap: 0, failed: 0 }, notes: [],
    };
}
export function evaluateCopilotPreflight(input) {
    const { doc, roster, minEliteOverrides } = input;
    if (!doc || typeof doc !== 'object' || Array.isArray(doc))
        return empty('作業 JSON 頂層必須是物件');
    const d = doc;
    if (!Array.isArray(d.opers))
        return empty('作業缺少 opers 陣列（沒有需要上場的幹員可判定）');
    const rawOpers = d.opers;
    if (rawOpers.length === 0)
        return empty('作業的 opers 是空的，無法判定');
    if (!roster || !Array.isArray(roster.operators) || roster.operators.length === 0) {
        return empty('ArkStore 內沒有 box 資料（請先用 box_import 匯入），無法判定可執行性', true);
    }
    const caps = mergeCaps(input.caps);
    const stage = typeof d.stage_name === 'string' ? d.stage_name : null;
    const core = rawOpers.length <= 3;
    // box：同名多筆視為 id 重複；own 只看 owned === true。
    const rosterByName = new Map();
    for (const op of roster.operators) {
        if (!op || typeof op.name !== 'string' || op.name.trim() === '')
            continue;
        const list = rosterByName.get(op.name) ?? [];
        list.push(op);
        rosterByName.set(op.name, list);
    }
    const opers = [];
    const reasons = [];
    const skipped = [];
    const notes = [];
    const seenDocNames = new Set();
    let keyCount = 0;
    let failed = 0;
    let unknownCap = 0;
    let nonKeySkipped = 0;
    const addReason = (rule, message, oper) => { reasons.push({ rule, message, ...(oper ? { oper } : {}) }); };
    for (const raw of rawOpers) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            failed += 1;
            addReason('MDATA', 'opers 內有一筆不是物件');
            continue;
        }
        const o = raw;
        const name = typeof o.name === 'string' ? o.name.trim() : '';
        if (!name) {
            failed += 1;
            addReason('MDATA', 'opers 內有一筆缺少 name');
            continue;
        }
        // key 判定：≤3 全部 key；≥4 只認 skill>0 或 skill_usage 有值。
        let key = false;
        let keySource = null;
        if (rawOpers.length <= 3) {
            key = true;
            keySource = 'opers<=3';
        }
        else if (typeof o.skill === 'number' && Number.isFinite(o.skill) && o.skill > 0) {
            key = true;
            keySource = 'skill>0';
        }
        else if (o.skill_usage !== undefined && o.skill_usage !== null && String(o.skill_usage).trim() !== '') {
            key = true;
            keySource = 'skill_usage';
        }
        if (key)
            keyCount += 1;
        const rosterHit = rosterByName.get(name) ?? [];
        const ownedHit = rosterHit.find(x => x.owned === true) ?? null;
        const owned = ownedHit !== null;
        const display = {
            name, owned, rarity: ownedHit?.rarity ?? rosterHit[0]?.rarity ?? null,
            elite: ownedHit?.elite ?? rosterHit[0]?.elite ?? null,
            level: ownedHit?.level ?? rosterHit[0]?.level ?? null,
            potential: ownedHit?.potential ?? rosterHit[0]?.potential ?? null,
            key, key_source: keySource, verdict: 'ok', rule: null, message: null,
        };
        const fail = (rule, message) => {
            display.verdict = 'failed';
            display.rule = rule;
            display.message = message;
            failed += 1;
            addReason(rule, message, name);
        };
        if (seenDocNames.has(name)) {
            fail('MDATA', '作業內幹員名稱重複（id 重複）');
            opers.push(display);
            continue;
        }
        seenDocNames.add(name);
        if (rosterHit.length > 1) {
            fail('MDATA', 'box 內同名幹員重複（id 重複），請重新匯入乾淨資料');
            opers.push(display);
            continue;
        }
        if (!owned) {
            if (rosterHit.length === 0)
                fail('MMECH', `機制/裝置單位（box 的 own 與 all 都沒有 ${name}）→ 台服 incompatible`);
            else
                fail('MMISS', `缺少幹員 ${name}（box 的 all 有、own 沒有）`);
            opers.push(display);
            continue;
        }
        const op = ownedHit;
        // 資料完整性（MZERO / MDATA）先於練度判定。
        if (typeof op.owned !== 'boolean') {
            fail('MDATA', `${name} 的 owned 不是布林值`);
            opers.push(display);
            continue;
        }
        if (op.potential !== null && op.potential !== undefined && (!isInt(op.potential) || op.potential < 0 || op.potential > 6)) {
            fail('MDATA', `${name} 的 potential 必須是 0~6（目前 ${String(op.potential)}）`);
            opers.push(display);
            continue;
        }
        if (op.level === 0) {
            fail('MZERO', `${name} 的 level 是 0（典型症狀：box 用 all_opers 匯入）`);
            opers.push(display);
            continue;
        }
        if (!isInt(op.level) || op.level < 1) {
            fail('MDATA', `${name} 的 level 必須是 ≥1 的整數（目前 ${String(op.level)}）`);
            opers.push(display);
            continue;
        }
        const rarityUnknown = !isInt(op.rarity) || op.rarity < 1 || op.rarity > 6;
        if (!isInt(op.rarity)) {
            fail('MDATA', `${name} 的 rarity 不是整數（目前 ${String(op.rarity)}）`);
            opers.push(display);
            continue;
        }
        if (!isInt(op.elite)) {
            fail('MDATA', `${name} 的 elite 不是整數（目前 ${String(op.elite)}）`);
            opers.push(display);
            continue;
        }
        // 未知稀有度 → unknown cap（列出來，不靜默跳過）。
        if (rarityUnknown) {
            unknownCap += 1;
            display.verdict = 'skipped';
            display.rule = 'UNKNOWN_CAP';
            if (key) {
                display.message = `無法判定 ${name} 的練度（caps 未涵蓋 rarity=${String(op.rarity)} elite=${op.elite}），請補 caps 或人工確認`;
                addReason('UNKNOWN_CAP', display.message, name);
            }
            else {
                display.message = `非關鍵角色，rarity=${String(op.rarity)} 的 caps 未涵蓋，略過檢查`;
                skipped.push({ name, rarity: op.rarity, elite: op.elite });
                nonKeySkipped += 1;
            }
            opers.push(display);
            continue;
        }
        // 合法 elite 集合：不在集合內是確定錯誤，不是 unknown cap。
        if (!LEGAL_ELITES[op.rarity].includes(op.elite)) {
            fail('MDATA', `${name} 的 ${op.rarity}★ 不可能有精英化 ${op.elite}（合法：${LEGAL_ELITES[op.rarity].join('/')}）`);
            opers.push(display);
            continue;
        }
        const cap = caps[op.rarity]?.[op.elite];
        if (cap === undefined) {
            unknownCap += 1;
            display.verdict = 'skipped';
            display.rule = 'UNKNOWN_CAP';
            if (key) {
                display.message = `無法判定 ${name} 的練度（caps 未涵蓋 ${op.rarity}★ E${op.elite}），請補 caps 或人工確認`;
                addReason('UNKNOWN_CAP', display.message, name);
            }
            else {
                display.message = `非關鍵角色，caps 未涵蓋 ${op.rarity}★ E${op.elite}，略過檢查`;
                skipped.push({ name, rarity: op.rarity, elite: op.elite });
                nonKeySkipped += 1;
            }
            opers.push(display);
            continue;
        }
        if (op.level === 0) {
            fail('MZERO', `${name} 的 level 是 0（典型症狀：box 用 all_opers 匯入）`);
            opers.push(display);
            continue;
        }
        if (op.level > cap) {
            fail('MDATA', `${name} 的等級 ${op.level} 超過 ${op.rarity}★ E${op.elite} 上限 ${cap}`);
            opers.push(display);
            continue;
        }
        if (!key) {
            display.verdict = 'ok';
            display.rule = 'SUBSTITUTE_EXISTS';
            display.message = '替補（非關鍵角色）只要求存在，不檢查練度';
            opers.push(display);
            continue;
        }
        const minElite = overrideFor(name, op.rarity, minEliteOverrides);
        if (minElite !== null && (!isInt(minElite) || minElite < 0 || minElite > 2)) {
            fail('MDATA', `${name} 的 minEliteOverrides 值不合法（需 0~2）`);
            opers.push(display);
            continue;
        }
        if (minElite !== null && op.elite < minElite) {
            fail('MIN_ELITE_OVERRIDE', `${name} 需精英化 ≥${minElite}（minEliteOverrides），目前 E${op.elite}`);
            opers.push(display);
            continue;
        }
        if (!meetsThreshold(op.rarity, op.elite, op.level, core)) {
            fail(baseThresholdRule(op.rarity), `${name}：${thresholdMessage(op.rarity, core)}；目前 ${op.rarity}★ E${op.elite} Lv${op.level}`);
            opers.push(display);
            continue;
        }
        display.verdict = 'ok';
        display.rule = null;
        display.message = null;
        opers.push(display);
    }
    if (keyCount === 0) {
        // ≥4 隻但沒有任何 skill 訊號：依規格仍全部算替補，但這樣沒有 key 可判定；
        // 不因此放行，也不編造門檻——直接標記需要人工確認。
        notes.push('作業 opers ≥4 且沒有任何 key 訊號（skill>0／skill_usage），全部視為替補；請人工確認是否為核心作業');
    }
    if (nonKeySkipped > 0)
        notes.push(`本次有 ${nonKeySkipped} 隻（非關鍵角色）因 caps 未定義而未判定，已列於 skipped_unknown_cap`);
    if (unknownCap > 0 && skipped.length === 0)
        notes.push(`本次有 ${unknownCap} 隻因 caps 未定義而未判定（關鍵角色，已判為不可執行）`);
    const keySkipped = opers.some(o => o.key && o.verdict === 'skipped');
    const runnable = failed === 0 && !keySkipped;
    const reason = runnable ? null : (keySkipped ? 'UNKNOWN_CAP：關鍵角色練度無法判定（caps 未涵蓋）' : '有幹員未通過判定，詳見 reasons');
    return {
        ok: true, todo: false, reason, runnable,
        stage_name: stage, core_job: core,
        opers_total: opers.length, key_count: opers.filter(o => o.key).length,
        opers, reasons, skipped_unknown_cap: skipped,
        stats: { unknown_cap: unknownCap, failed },
        notes,
    };
}
