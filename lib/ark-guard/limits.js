/**
 * ark-guard 資源上限（純邏輯）：碎石恆 0、理智藥每日上限、工具分類、關卡名稱抽取。
 * 這裡不做遊戲操作、不呼叫外部程序；帳本檔案讀寫集中在 MedicineLedger。
 *
 * 紅線（v1.1）：任何模式（follow / self / hybrid）都不得自動碎石；理智藥上限由設定給定，
 * 超過即拒。判斷一律「先抓參數、抓不到就放行」的反面——本層是硬擋，不是提醒：
 * 有偵測到 stone > 0 就直接 deny，不看呼叫方是否自律。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
/** 紅線：碎石恆 0。任何模式、任何批准都不得花碎石。 */
export const STONE_ALLOWANCE = 0;
/** 理智藥預設每日上限：0 = 未授權不得使用（fail-closed，需在設定裡明確打開）。 */
export const DEFAULT_MEDICINE_DAILY_LIMIT = 0;
/**
 * 批准的「人」只能是主人本人：本機主人的 humanId = local-human（channel 成員 humanId）。
 * 白名單寫死在程式裡；任何 agent 的 id、任何其他字串都視為未授權（armed 不成立）。
 */
export const APPROVER_WHITELIST = ['local-human'];
const STONE_KEY = /^(stone|stone_count|originite|originite_prime|originium|碎石)$/i;
const MEDICINE_KEY = /^(medicine|medicine_count|medicine_used|sanity_medicine|理智藥|理智药)$/i;
const STAGE_KEY = /^(stage|stage_id|level|level_id|map|map_id|關卡|关卡)$/i;
const EXPEDITE_KEY = /^(expedite|urgent|recruit_expedite|加急)$/i;
const TAG_KEY = /^(tag|tags|tag_name|標籤|标签)$/i;
const HIGH_STAR_TAG = /^(高星|高級|高级|6|5|6星|5星|six_star|five_star|senior)$/i;
/**
 * ark 領域前綴：宣告表以外，只有這個前綴會被 guard 視為「ark 領域」治理。
 * 非前綴且未宣告的工具一律不歸 guard 管（dsh 的 read/write/pwsh、Bot 訊息工具照常）。
 */
export const ARK_TOOL_PREFIX = /^(ark|maa|device)_/;
/** 預設敏感操作（需外部批准）：公招加急、高星標籤。可由設定 sensitiveTools 追加。 */
export const DEFAULT_SENSITIVE_TOOLS = [
    'maa_recruit_expedite',
    'maa_recruit_high_star',
    'maa_recruit_tag',
    'maa_recruit_tags',
];
/** 紅線 9：直接座標輸入工具，只處理突發彈窗、不用於戰鬥。 */
export const DEVICE_INPUT_TOOLS = ['device_tap', 'device_swipe'];
/** 紅線 9：絕不允許加入 autoApproveTools 自動放行的工具（寫死在程式裡，設定檔無法覆寫）。 */
export const NEVER_AUTO_APPROVE_TOOLS = [...DEVICE_INPUT_TOOLS];
/** 同步執行期間視為「戰鬥中」的工具（背景任務另經 arkGuard.beginBattle 登記）。 */
export const BATTLE_TOOLS = [
    'maa_fight',
    'maa_copilot',
    'ark_auto_fight',
    'ark_auto_copilot',
    'ark_auto_daily',
    'ark_auto_task',
];
export function isSensitiveTool(name, extra = []) {
    return DEFAULT_SENSITIVE_TOOLS.includes(name) || extra.includes(name);
}
const MAX_DEPTH = 8;
/** 從參數抓「要花多少碎石／理智藥」。支援物件鍵、布林 true、字串數字與 argv 陣列。 */
export function detectSpend(args) {
    const out = { stone: 0, medicine: 0, stone_paths: [], medicine_paths: [] };
    const walk = (v, path, depth) => {
        if (depth > MAX_DEPTH || v === null || typeof v !== 'object')
            return;
        if (Array.isArray(v)) {
            // argv 形狀（例如 maa fight 1-7 --stone 1）也一起看：字串陣列逐項掃。
            if (v.every(x => typeof x === 'string'))
                scanArgv(v, path, out);
            v.forEach((item, i) => walk(item, `${path}[${i}]`, depth + 1));
            return;
        }
        for (const [k, child] of Object.entries(v)) {
            const p = path ? `${path}.${k}` : k;
            const stone = STONE_KEY.test(k);
            const medicine = MEDICINE_KEY.test(k);
            if (stone || medicine) {
                const n = amountOf(child);
                if (n > 0) {
                    if (stone) {
                        out.stone += n;
                        out.stone_paths.push(p);
                    }
                    else {
                        out.medicine += n;
                        out.medicine_paths.push(p);
                    }
                }
            }
            walk(child, p, depth + 1);
        }
    };
    walk(args, '', 0);
    return out;
}
function scanArgv(argv, path, out) {
    for (let i = 0; i < argv.length; i++) {
        const flag = argv[i];
        const stone = /^--?stone$/i.test(flag);
        const medicine = /^--?medicine$/i.test(flag);
        if (!stone && !medicine)
            continue;
        const n = amountOf(argv[i + 1]);
        if (n <= 0)
            continue;
        if (stone) {
            out.stone += n;
            out.stone_paths.push(`${path}[${i}]`);
        }
        else {
            out.medicine += n;
            out.medicine_paths.push(`${path}[${i}]`);
        }
    }
}
/** 參數層的敏感訊號：公招加急開關、高星標籤名稱。 */
export function detectSensitiveArgs(args) {
    let hit = null;
    const walk = (v, path, depth) => {
        if (hit || depth > MAX_DEPTH || v === null || typeof v !== 'object')
            return;
        if (Array.isArray(v)) {
            v.forEach((item, i) => walk(item, `${path}[${i}]`, depth + 1));
            return;
        }
        for (const [k, child] of Object.entries(v)) {
            const p = path ? `${path}.${k}` : k;
            if (EXPEDITE_KEY.test(k) && amountOf(child) > 0)
                hit = `公招加急（${p}）`;
            else if (TAG_KEY.test(k) && typeof child === 'string' && HIGH_STAR_TAG.test(child))
                hit = `高星標籤（${p}=${child}）`;
            walk(child, p, depth + 1);
        }
    };
    walk(args, '', 0);
    return hit;
}
/** 關卡名稱：參數裡有 stage/level/map 就用它，否則用工具名（同一工具連續失敗）。 */
export function stageOf(tool, args) {
    if (args && typeof args === 'object' && !Array.isArray(args)) {
        for (const [k, v] of Object.entries(args)) {
            if (!STAGE_KEY.test(k))
                continue;
            if (typeof v === 'string' && v.trim())
                return v.trim();
            if (typeof v === 'number' && Number.isFinite(v))
                return String(v);
        }
    }
    return tool;
}
function amountOf(v) {
    if (typeof v === 'number' && Number.isFinite(v))
        return v > 0 ? v : 0;
    if (v === true)
        return 1;
    if (typeof v === 'string') {
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? n : 0;
    }
    return 0;
}
/** 以指定時區算出「今天是哪一天」（YYYY-MM-DD）。設定時間錯誤時退回 UTC，不猜當地時區。 */
export function dayKey(now, timeZone) {
    try {
        const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
        const pick = (t) => parts.find(p => p.type === t)?.value;
        const y = pick('year'), m = pick('month'), d = pick('day');
        if (y && m && d)
            return `${y}-${m}-${d}`;
    }
    catch { /* 時區無效 */ }
    return now.toISOString().slice(0, 10);
}
/**
 * 理智藥帳本：每日用量寫回 dataDir（預設 <dataDir>/guard/medicine-ledger.json），
 * 重啟後仍以當日累計為準。寫入失敗會拋錯——記不到帳就不准用，不做「靜默放行」。
 */
export class MedicineLedger {
    file;
    state;
    constructor(file) {
        this.file = file;
        this.state = this.read();
    }
    read() {
        try {
            const raw = JSON.parse(readFileSync(this.file, 'utf8'));
            const days = raw.medicine && typeof raw.medicine === 'object' ? raw.medicine : {};
            const clean = {};
            for (const [k, v] of Object.entries(days))
                if (typeof v === 'number' && Number.isFinite(v) && v > 0)
                    clean[k] = v;
            return { version: 1, medicine: clean };
        }
        catch {
            return { version: 1, medicine: {} };
        }
    }
    used(day) { return this.state.medicine[day] ?? 0; }
    remaining(day, limit) { return Math.max(0, limit - this.used(day)); }
    /** 記一筆當日用量並立刻落盤。 */
    commit(day, count) {
        if (!Number.isFinite(count) || count <= 0)
            return this.used(day);
        const next = this.used(day) + Math.floor(count);
        this.state.medicine[day] = next;
        mkdirSync(dirname(this.file), { recursive: true });
        writeFileSync(this.file, JSON.stringify(this.state, null, 2) + '\n');
        return next;
    }
    snapshot() { return { ...this.state.medicine }; }
}
