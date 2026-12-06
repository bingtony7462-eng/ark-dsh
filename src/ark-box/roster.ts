/**
 * ark-box 純邏輯：倉庫資料的格式定義、正規化與查詢。
 *
 * 資料來源決策：幹員/精英化/技能/潛能屬於帳號資料，沒有已驗證的公開端點可安全取得；
 * 因此只接受「使用者自己匯出或貼上的 JSON」，寫進 ArkStore 的 kv（SQLite），
 * 不做任何網路請求、不臆造遊戲 API。格式見 BOX_HOW_TO_IMPORT。
 */
export const BOX_FORMAT = 'ark-box/1'

export interface BoxSkill { name: string | null; level: number | null; mastery: number | null }

export interface BoxOperator {
  name: string
  rarity: number | null
  elite: number | null
  level: number | null
  potential: number | null
  skills: BoxSkill[]
  owned: boolean
  note: string | null
}

export interface BoxRoster {
  format: string
  source: string | null
  updated_at: string
  operators: BoxOperator[]
}

export interface BoxQuery {
  name?: string
  rarity?: number
  elite?: number
  skill?: string
  potential?: number
  limit?: number
}

export const BOX_HOW_TO_IMPORT: string[] = [
  '用 box_import 貼上 JSON：{"operators":[{"name":"阿米婭","rarity":5,"elite":2,"level":80,"potential":1,"skills":[{"name":"預兆","level":10,"mastery":3}]}]}',
  `或指定本機檔案：box_import { path: "D:\\\\box.json" }（內容格式同上，format 可寫 "${BOX_FORMAT}"）`,
  '不需要的欄位可以省略；rarity 只收 1~6、elite 0~2、potential 0~6',
  '本工具不做網路請求、也不從遊戲讀取資料；資料要你自己匯入',
]

const integerInRange = (v: unknown, min: number, max: number): number | null | 'invalid' => {
  if (v === undefined || v === null) return null
  const n = typeof v === 'string' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) return 'invalid'
  return n
}

function normalizeSkills(raw: unknown): { skills: BoxSkill[]; error: string | null } {
  if (raw === undefined || raw === null) return { skills: [], error: null }
  if (!Array.isArray(raw)) return { skills: [], error: 'skills 必須是陣列' }
  const skills: BoxSkill[] = []
  for (const item of raw) {
    if (typeof item === 'string') { skills.push({ name: item, level: null, mastery: null }); continue }
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { skills: [], error: 'skills 的每一項必須是字串或物件' }
    const o = item as Record<string, unknown>
    const level = integerInRange(o.level, 1, 10)
    const mastery = integerInRange(o.mastery, 0, 3)
    if (level === 'invalid') return { skills: [], error: 'skills[].level 必須是 1~10 的整數' }
    if (mastery === 'invalid') return { skills: [], error: 'skills[].mastery 必須是 0~3 的整數' }
    skills.push({ name: typeof o.name === 'string' ? o.name : null, level, mastery })
  }
  return { skills, error: null }
}

/** 正規化使用者輸入（陣列或 { format, source, operators }）；有任何錯誤就整批拒絕，不寫半套。 */
export function normalizeRoster(input: unknown, source: string | null): { roster: BoxRoster | null; errors: string[] } {
  let list: unknown
  let declaredSource: string | null = null
  if (Array.isArray(input)) list = input
  else if (input && typeof input === 'object') {
    const o = input as Record<string, unknown>
    if (typeof o.format === 'string' && o.format !== BOX_FORMAT) return { roster: null, errors: [`format 必須是 "${BOX_FORMAT}"（收到 ${o.format}）`] }
    declaredSource = typeof o.source === 'string' && o.source.trim() !== '' ? o.source.trim() : null
    if (!Array.isArray(o.operators)) return { roster: null, errors: ['必須是陣列，或 {"operators":[...]}'] }
    list = o.operators
  } else return { roster: null, errors: ['必須是陣列，或 {"operators":[...]}'] }

  const operators: BoxOperator[] = []
  const errors: string[] = []
  for (const [i, raw] of (list as unknown[]).entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { errors.push(`operators[${i}] 必須是物件`); continue }
    const o = raw as Record<string, unknown>
    const name = typeof o.name === 'string' ? o.name.trim() : ''
    if (!name) { errors.push(`operators[${i}] 缺少 name`); continue }
    const rarity = integerInRange(o.rarity, 1, 6)
    const elite = integerInRange(o.elite, 0, 2)
    const level = integerInRange(o.level, 1, 90)
    const potential = integerInRange(o.potential, 0, 6)
    if (rarity === 'invalid') { errors.push(`operators[${i}] (${name}) rarity 必須是 1~6 的整數`); continue }
    if (elite === 'invalid') { errors.push(`operators[${i}] (${name}) elite 必須是 0~2 的整數`); continue }
    if (level === 'invalid') { errors.push(`operators[${i}] (${name}) level 必須是 1~90 的整數`); continue }
    if (potential === 'invalid') { errors.push(`operators[${i}] (${name}) potential 必須是 0~6 的整數`); continue }
    const skills = normalizeSkills(o.skills)
    if (skills.error) { errors.push(`operators[${i}] (${name}) ${skills.error}`); continue }
    operators.push({
      name,
      rarity, elite, level, potential,
      skills: skills.skills,
      owned: o.owned === undefined ? (o.own === undefined ? true : o.own !== false) : o.owned !== false,
      note: typeof o.note === 'string' && o.note.trim() !== '' ? o.note.trim() : null,
    })
    if (errors.length >= 10) break
  }
  if (errors.length) return { roster: null, errors }
  if (!operators.length) return { roster: null, errors: ['operators 是空的，沒有可匯入的資料'] }
  return { roster: { format: BOX_FORMAT, source: source ?? declaredSource, updated_at: new Date().toISOString(), operators }, errors: [] }
}

const has = (hay: string | null | undefined, needle: string) => (hay ?? '').toLowerCase().includes(needle.toLowerCase())

/** 按名稱 / 稀有度 / 精英化 / 技能 / 潛能查詢（全部條件都要滿足）。 */
export function searchOperators(roster: BoxRoster, q: BoxQuery): BoxOperator[] {
  const limit = Math.max(1, Math.min(200, Math.trunc(q.limit ?? 50)))
  const name = q.name?.trim()
  const skill = q.skill?.trim()
  const out: BoxOperator[] = []
  for (const op of roster.operators) {
    if (name && !has(op.name, name)) continue
    if (q.rarity !== undefined && op.rarity !== q.rarity) continue
    if (q.elite !== undefined && op.elite !== q.elite) continue
    if (q.potential !== undefined && op.potential !== q.potential) continue
    if (skill && !op.skills.some(s => has(s.name, skill))) continue
    out.push(op)
    if (out.length >= limit) break
  }
  return out
}
