/**
 * ark-auto 純程式碼部分：maa-cli 任務檔建構、自訂任務檔白名單校驗、maa-cli 摘要解析。
 * 不啟動任何程序。
 *
 * 參數依 MaaCore 整合文件（docs.maa.plus/en-us/protocol/integration.html）與 maa-cli v0.7.8 原始碼。
 * 原則：每個任務只允許白名單參數；可能花資源（碎石、加急、購買、抽卡）或上傳資料的參數一律固定為安全值。
 */
import { serverReport, checkFightExtras, MAA_CLIENT_TYPES, type MaaClientType } from '../ark-maa/fight.ts'

export interface SafetyPolicy {
  allowCreditPurchase: boolean
  allowRecruitExpedite: boolean
}

export interface FightSpec {
  stage: string
  times: number
  medicine: number
  series?: number
  drops?: Record<string, number>
}

export interface MaaTask { name?: string; type: string; params: Record<string, unknown> }
export interface TaskFile { client_type: MaaClientType; startup: boolean; closedown: boolean; tasks: MaaTask[] }

/** ark_auto_daily 可用的任務類型。Roguelike / Copilot / SingleStep / Reclamation 等不在此列。 */
export const DAILY_TASK_TYPES = ['StartUp', 'Fight', 'Recruit', 'Infrast', 'Mall', 'Award'] as const
export type DailyTaskType = typeof DAILY_TASK_TYPES[number]
/** 自訂任務檔額外允許 CloseDown。 */
export const CUSTOM_TASK_TYPES = [...DAILY_TASK_TYPES, 'CloseDown'] as const

const DEFAULT_FACILITIES = ['Mfg', 'Trade', 'Power', 'Control', 'Reception', 'Office', 'Dorm']
const FACILITIES = new Set(DEFAULT_FACILITIES)
/** 信用商店購買被授權時仍排除的商品（簡中與繁中名稱）。 */
const MALL_BLACKLIST = ['加急许可', '加急許可', '家具零件', '碳', '碳素', '碳素组', '碳素組']

export function checkStage(stage: unknown): string {
  if (typeof stage !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(stage)) throw new Error('無效的關卡代號')
  return stage
}

function checkInt(v: unknown, min: number, max: number, label: string): number {
  if (!Number.isSafeInteger(v) || (v as number) < min || (v as number) > max) throw new Error(`${label} 必須是 ${min}~${max} 的整數`)
  return v as number
}

function fightParams(f: FightSpec, clientType: MaaClientType): Record<string, unknown> {
  const extra = checkFightExtras(f.series, f.drops)
  const p: Record<string, unknown> = {
    stage: checkStage(f.stage),
    times: checkInt(f.times, 1, 999, 'times'),
    medicine: checkInt(f.medicine, 0, 999, 'medicine'),
    stone: 0,
    report_to_penguin: false,
    report_to_yituliu: false,
    client_type: clientType,
  }
  const server = serverReport(clientType)
  if (server) p.server = server
  if (extra.series !== undefined) p.series = extra.series
  if (extra.drops) p.drops = extra.drops
  return p
}

/** 依任務類型產生固定的安全參數。 */
export function buildTask(type: DailyTaskType, clientType: MaaClientType, policy: SafetyPolicy, fight?: FightSpec): MaaTask {
  switch (type) {
    case 'StartUp':
      return { type, params: { client_type: clientType, start_game_enabled: true } }
    case 'Fight':
      if (!fight) throw new Error('任務清單包含 Fight，但未提供 fight 參數（stage / times / medicine）')
      return { type, params: fightParams(fight, clientType) }
    case 'Recruit':
      return {
        type,
        params: {
          refresh: true,
          select: [4],
          confirm: [3, 4],
          times: 4,
          set_time: true,
          expedite: false,
          skip_robot: true,
          report_to_penguin: false,
          report_to_yituliu: false,
        },
      }
    case 'Infrast':
      return {
        type,
        params: {
          mode: 0,
          facility: [...DEFAULT_FACILITIES],
          drones: '_NotUse',
          threshold: 0.3,
          replenish: false,
          dorm_notstationed_enabled: false,
          dorm_trust_enabled: false,
        },
      }
    case 'Mall':
      return {
        type,
        params: {
          visit_friends: true,
          shopping: policy.allowCreditPurchase,
          buy_first: [],
          blacklist: [...MALL_BLACKLIST],
          force_shopping_if_credit_full: false,
          only_buy_discount: false,
          reserve_max_credit: false,
          credit_fight: false,
        },
      }
    case 'Award':
      return { type, params: { award: true, mail: true, recruit: false, orundum: false, mining: false, specialaccess: false } }
  }
}

export function buildDailyTaskFile(types: readonly string[], clientType: MaaClientType, policy: SafetyPolicy, fight?: FightSpec): TaskFile {
  if (!(MAA_CLIENT_TYPES as readonly string[]).includes(clientType)) throw new Error('無效的 client_type')
  if (!Array.isArray(types) || types.length === 0 || types.length > 10) throw new Error('任務清單必須有 1~10 項')
  const seen = new Set<string>()
  const tasks: MaaTask[] = []
  for (const t of types) {
    if (!(DAILY_TASK_TYPES as readonly string[]).includes(t)) throw new Error(`不支援的日常任務：${t}（允許：${DAILY_TASK_TYPES.join(', ')}）`)
    if (seen.has(t)) throw new Error(`任務重複：${t}`)
    seen.add(t)
    tasks.push(buildTask(t as DailyTaskType, clientType, policy, fight))
  }
  if (fight && !seen.has('Fight')) throw new Error('提供了 fight 參數，但任務清單沒有 Fight')
  return { client_type: clientType, startup: seen.has('StartUp'), closedown: false, tasks }
}

export function fileMedicine(file: TaskFile): number {
  let n = 0
  for (const t of file.tasks) if (t.type === 'Fight') n += (t.params.medicine as number | undefined) ?? 0
  return n
}

// ---------------------------------------------------------------- 自訂任務檔校驗

type Check = (v: unknown, key: string) => unknown
const bool: Check = (v, k) => { if (typeof v !== 'boolean') throw new Error(`${k} 必須是布林值`); return v }
const str = (max: number): Check => (v, k) => { if (typeof v !== 'string' || v.length > max || /[\0\n\r]/.test(v)) throw new Error(`${k} 必須是字串`); return v }
const int = (min: number, max: number): Check => (v, k) => checkInt(v, min, max, k)
const num = (min: number, max: number): Check => (v, k) => { if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`${k} 必須介於 ${min}~${max}`); return v }
const intList = (min: number, max: number, maxLen: number): Check => (v, k) => {
  if (!Array.isArray(v) || v.length > maxLen) throw new Error(`${k} 必須是陣列`)
  return v.map((x, i) => checkInt(x, min, max, `${k}[${i}]`))
}
const strList = (maxLen: number): Check => (v, k) => {
  if (!Array.isArray(v) || v.length > maxLen) throw new Error(`${k} 必須是字串陣列`)
  return v.map((x, i) => str(32)(x, `${k}[${i}]`))
}
const only = (expected: unknown): Check => (v, k) => { if (v !== expected) throw new Error(`${k} 只允許 ${JSON.stringify(expected)}`); return v }

/** 每個任務允許的參數；不在表內的鍵一律拒絕。值為 null 表示「強制值，若出現必須相同」。 */
function schemaFor(type: string, policy: SafetyPolicy): { allowed: Record<string, Check>; forced: Record<string, unknown> } {
  switch (type) {
    case 'StartUp':
      return { allowed: { enable: bool, start_game_enabled: bool, client_type: str(16) }, forced: {} }
    case 'CloseDown':
      return { allowed: { enable: bool, client_type: str(16) }, forced: {} }
    case 'Fight':
      return {
        allowed: {
          enable: bool, stage: (v) => checkStage(v), times: int(1, 999), medicine: int(0, 999), medicine_expire_days: only(0),
          stone: only(0), series: int(-1, 6), drops: (v) => checkFightExtras(undefined, v).drops ?? {},
          report_to_penguin: only(false), report_to_yituliu: only(false), client_type: str(16), server: str(4),
        },
        forced: { stone: 0, report_to_penguin: false, report_to_yituliu: false },
      }
    case 'Recruit':
      return {
        allowed: {
          enable: bool, refresh: bool, select: intList(1, 6, 6), confirm: intList(1, 6, 6), first_tags: strList(3),
          extra_tags_mode: int(0, 2), times: int(0, 4), set_time: bool,
          expedite: policy.allowRecruitExpedite ? bool : only(false),
          expedite_times: policy.allowRecruitExpedite ? int(0, 4) : only(0),
          skip_robot: bool, recruitment_time: (v, k) => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${k} 必須是物件`); return v },
          report_to_penguin: only(false), report_to_yituliu: only(false), server: str(4),
        },
        forced: { expedite: policy.allowRecruitExpedite ? undefined : false, report_to_penguin: false, report_to_yituliu: false },
      }
    case 'Infrast':
      return {
        allowed: {
          enable: bool, mode: only(0),
          facility: (v, k) => { const l = strList(8)(v, k) as string[]; for (const f of l) if (!FACILITIES.has(f)) throw new Error(`未知設施：${f}`); return l },
          drones: str(32), threshold: num(0, 1), replenish: only(false),
          dorm_notstationed_enabled: bool, dorm_trust_enabled: bool,
          reception_message_board: bool, reception_clue_exchange: bool, reception_send_clue: bool, continue_training: bool,
        },
        forced: { replenish: false },
      }
    case 'Mall':
      return {
        allowed: {
          enable: bool, visit_friends: bool,
          shopping: policy.allowCreditPurchase ? bool : only(false),
          buy_first: strList(32), blacklist: strList(64),
          force_shopping_if_credit_full: policy.allowCreditPurchase ? bool : only(false),
          only_buy_discount: bool, reserve_max_credit: bool, credit_fight: only(false),
        },
        // MaaCore 的 shopping 預設為 true，因此必須明確寫入
        forced: { shopping: policy.allowCreditPurchase ? undefined : false, credit_fight: false },
      }
    case 'Award':
      return {
        allowed: { enable: bool, award: bool, mail: bool, recruit: only(false), orundum: bool, mining: bool, specialaccess: bool },
        // recruit = 每日免費單抽（抽卡），紅線 4 預設禁止
        forced: { recruit: false },
      }
    default:
      throw new Error(`不允許的任務類型：${type}（允許：${CUSTOM_TASK_TYPES.join(', ')}；Roguelike / Copilot / SingleStep / Reclamation 等不開放）`)
  }
}

/**
 * 校驗自訂任務檔（只當資料），回傳正規化後的任務檔。
 * 拒絕：未知頂層鍵、未知任務類型、未知參數、variants / strategy 等條件分支、會花資源或上傳資料的值。
 */
export function validateCustomTaskFile(doc: unknown, clientType: MaaClientType, policy: SafetyPolicy): TaskFile {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('任務檔頂層必須是物件')
  const d = doc as Record<string, unknown>
  for (const k of Object.keys(d)) if (!['client_type', 'startup', 'closedown', 'tasks'].includes(k)) throw new Error(`任務檔不允許頂層鍵：${k}`)
  if (d.client_type !== undefined && (typeof d.client_type !== 'string' || d.client_type.toLowerCase() !== clientType.toLowerCase()))
    throw new Error(`任務檔 client_type ${String(d.client_type)} 與伺服器推導的 ${clientType} 不符`)
  for (const k of ['startup', 'closedown'] as const) if (d[k] !== undefined && typeof d[k] !== 'boolean') throw new Error(`${k} 必須是布林值`)
  if (!Array.isArray(d.tasks) || d.tasks.length === 0 || d.tasks.length > 20) throw new Error('tasks 必須是 1~20 項的陣列')
  const tasks: MaaTask[] = d.tasks.map((raw, i) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`tasks[${i}] 必須是物件`)
    const t = raw as Record<string, unknown>
    for (const k of Object.keys(t)) if (!['name', 'type', 'params'].includes(k)) throw new Error(`tasks[${i}] 不允許鍵：${k}（variants / strategy 等條件分支不開放）`)
    if (typeof t.type !== 'string') throw new Error(`tasks[${i}].type 必須是字串`)
    const { allowed, forced } = schemaFor(t.type, policy)
    const params = t.params ?? {}
    if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error(`tasks[${i}].params 必須是物件`)
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(params as Record<string, unknown>)) {
      const check = allowed[k]
      if (!check) throw new Error(`tasks[${i}] (${t.type}) 不允許參數：${k}`)
      out[k] = check(v, `tasks[${i}].params.${k}`)
    }
    for (const [k, v] of Object.entries(forced)) if (v !== undefined) out[k] = v
    if (t.type === 'Fight') {
      if (out.stage === undefined) throw new Error(`tasks[${i}] Fight 必須指定 stage`)
      if (out.times === undefined) throw new Error(`tasks[${i}] Fight 必須指定 times（MaaCore 預設為無限次）`)
      if (out.medicine === undefined) out.medicine = 0
      out.client_type = clientType
      const server = serverReport(clientType)
      if (server) out.server = server
      else delete out.server
    }
    if (t.type === 'StartUp' || t.type === 'CloseDown') out.client_type = clientType
    const task: MaaTask = { type: t.type, params: out }
    if (t.name !== undefined) task.name = str(64)(t.name, `tasks[${i}].name`) as string
    return task
  })
  return { client_type: clientType, startup: d.startup === true || tasks.some(t => t.type === 'StartUp'), closedown: d.closedown === true, tasks }
}

// ---------------------------------------------------------------- maa-cli 摘要解析

export type TaskStatus = 'Completed' | 'Stopped' | 'Error' | 'Unfinished' | 'Unstarted'
export interface SummaryTask { name: string; status: TaskStatus; duration_s: number | null; detail: string[] }
export interface FightDetail { stage: string; times: number | null; medicine_used: number; expiring_used: number; stone_used: number; drops_seen: boolean }
export interface Summary { found: boolean; tasks: SummaryTask[]; fights: FightDetail[]; raw: string[] }

const SEP = '-'.repeat(40)
const HEAD_RE = /^\[(.+?)\](?:\s*(\d{2}:\d{2}:\d{2})?\s*-\s*(\d{2}:\d{2}:\d{2})?(?:\s+\(([0-9hms ]+)\))?)?\s+(Completed|Stopped|Error|Unfinished|Unstarted)\s*$/

/** maa-cli FormattedDuration：「1h 2m 3s」「5m」「7s」。 */
function parseDuration(s: string | undefined): number | null {
  if (!s) return null
  let n = 0
  for (const m of s.matchAll(/(\d+)([hms])/g)) n += Number(m[1]) * (m[2] === 'h' ? 3600 : m[2] === 'm' ? 60 : 1)
  return n
}
const FIGHT_RE = /^Fight\s+(\S+)(?:\s+(\d+)\s+times)?(?:,\s*used\s+(\d+)\s+medicine)?(?:\s*\((\d+)\s+expiring\))?(?:,\s*used\s+(\d+)\s+stone)?/

/**
 * 解析 maa-cli 結束時印在 stdout 的 Summary（run/callback/summary.rs）。
 * 找不到 Summary 標題時 found=false（結果不明）。
 */
export function parseSummary(stdout: string): Summary {
  // 去除 ANSI 顏色碼
  const lines = stdout.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)
  let start = -1
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i]!.trim() === 'Summary') { start = i; break }
  if (start < 0) return { found: false, tasks: [], fights: [], raw: [] }
  const raw = lines.slice(start).filter(l => l.trim() !== '')
  const tasks: SummaryTask[] = []
  const fights: FightDetail[] = []
  let cur: SummaryTask | null = null
  for (const line0 of raw.slice(1)) {
    const line = line0.trim()
    if (line === SEP || /^-{10,}$/.test(line)) { cur = null; continue }
    const h = HEAD_RE.exec(line)
    if (h) {
      cur = { name: h[1]!, status: h[5] as TaskStatus, duration_s: parseDuration(h[4]), detail: [] }
      tasks.push(cur)
      continue
    }
    if (cur) {
      cur.detail.push(line)
      const f = FIGHT_RE.exec(line)
      if (f) {
        fights.push({
          stage: f[1]!,
          times: f[2] ? Number(f[2]) : null,
          medicine_used: f[3] ? Number(f[3]) : 0,
          expiring_used: f[4] ? Number(f[4]) : 0,
          stone_used: f[5] ? Number(f[5]) : 0,
          drops_seen: /drops:/.test(line),
        })
      } else if (/^total drops:/.test(line) && fights.length) {
        fights[fights.length - 1]!.drops_seen = true
      }
    }
  }
  return { found: true, tasks, fights, raw: raw.slice(0, 200) }
}
