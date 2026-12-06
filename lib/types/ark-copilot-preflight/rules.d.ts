/**
 * ark-copilot-preflight 的純判定核心。
 *
 * 只吃「作業 JSON + box 資料」，回結構化判定；**不連網、不寫檔、不 spawn、不呼叫工具**。
 * 規則是固定的（caps 表 + 稀有度練度門檻 + 核心作業加嚴 + 替補豁免），
 * 任何資料異常都要留下 rule id，方便日後回歸與定位。
 */
/** 各稀有度 × 精英化階段的等級上限（hardcode 預設；可用 config caps 覆寫個別組合）。 */
export declare const DEFAULT_CAPS: Readonly<Record<number, Readonly<Record<number, number>>>>;
/** 各稀有度「合法」的精英化階段集合；不在集合內是確定錯誤（MDATA），不是 unknown cap。 */
export declare const LEGAL_ELITES: Readonly<Record<number, readonly number[]>>;
export type KeySource = 'opers<=3' | 'skill>0' | 'skill_usage';
export type Verdict = 'ok' | 'failed' | 'skipped';
export type RuleId = 'MMECH' | 'MMISS' | 'MZERO' | 'MDATA' | 'R62' | 'R52' | 'R4A' | 'R3A' | 'SUBSTITUTE_EXISTS' | 'UNKNOWN_CAP' | 'MIN_ELITE_OVERRIDE';
export interface CapsOverride {
    rarity: number;
    elite: number;
    max_level: number;
}
export interface RosterOper {
    name: string;
    rarity: number | null;
    elite: number | null;
    level: number | null;
    potential: number | null;
    owned: boolean;
}
export interface RosterLike {
    operators: RosterOper[];
}
/** 原始 box 形狀：OperBox 的欄位是 `own`，box_import 之後是 `owned`；兩者都要吃。 */
export interface RawRoster {
    operators?: unknown;
}
export interface NormalizeOk {
    ok: true;
    operators: RosterOper[];
}
export interface NormalizeErr {
    ok: false;
    error: string;
}
/**
 * 把 box 資料正規化成 RosterOper：`own`／`owned` 都接受；兩者都缺 → 明確錯誤（不要讓它變成 MMISS）。
 * 這層是 preflight 的入口防線，OperBox 原始 JSON 可直接餵。
 */
export declare function normalizeRoster(input: unknown): NormalizeOk | NormalizeErr;
export interface PreflightOper {
    name: string;
    skill?: unknown;
    skill_usage?: unknown;
}
export interface PreflightDoc {
    stage_name?: unknown;
    opers?: unknown;
    [key: string]: unknown;
}
export interface PreflightInput {
    doc: unknown;
    /** 接受正規化後的 {operators:[...]} 或 OperBox 原始形狀（own/owned 皆可）。 */
    roster: unknown;
    /** 個別 rarity×elite 的上限覆寫（config）。 */
    caps?: readonly CapsOverride[];
    /** 額外的最低精英化要求：key 可用幹員名或 rarity（字串）指定。 */
    minEliteOverrides?: Record<string, number>;
}
export interface OperVerdict {
    name: string;
    owned: boolean;
    rarity: number | null;
    elite: number | null;
    level: number | null;
    potential: number | null;
    key: boolean;
    key_source: KeySource | null;
    verdict: Verdict;
    rule: RuleId | null;
    message: string | null;
}
export interface SkippedUnknownCap {
    name: string;
    rarity: number | null;
    elite: number | null;
}
export interface PreflightReason {
    rule: RuleId;
    message: string;
    oper?: string;
    elite?: number | null;
    level?: number | null;
}
export interface PreflightStats {
    unknown_cap: number;
    failed: number;
}
export interface PreflightResult {
    ok: boolean;
    todo: boolean;
    reason: string | null;
    runnable: boolean;
    stage_name: string | null;
    core_job: boolean;
    opers_total: number;
    key_count: number;
    opers: OperVerdict[];
    reasons: PreflightReason[];
    skipped_unknown_cap: SkippedUnknownCap[];
    stats: PreflightStats;
    notes: string[];
}
/** 稀有度門檻（回 true = 通過）。核心作業只加嚴 6★。 */
export declare function meetsThreshold(rarity: number, elite: number, level: number, core: boolean): boolean;
export declare function evaluateCopilotPreflight(input: PreflightInput): PreflightResult;
