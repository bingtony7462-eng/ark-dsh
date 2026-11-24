/**
 * ark-guide 本地作業庫（L1）純邏輯：只讀取使用者匯入的 JSON 檔（預設 <dataDir>/guides/*.json），
 * 不連任何外部端點、不臆造 MAA 作業站 / B 站 / prts 的 API。
 *
 * 為什麼是本地檔：這些站點的真實端點尚未在本專案驗證（規格書要求先探測再用），
 * 而且作業內容是使用者自己的資產；先支援「使用者自己匯出 / 貼上的 JSON」是最誠實的起點。
 * 檔案格式見 GUIDE_HOW_TO_IMPORT。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 本地作業庫檔案格式。 */
export const GUIDE_FORMAT = 'ark-guide/1'

export interface GuideEntry {
  id: string
  stage: string
  title: string | null
  operators: string[]
  tags: string[]
  author: string | null
  url: string | null
  source: string | null
  note: string | null
}

export interface GuideFileError { file: string; error: string }

export interface GuideLoad {
  entries: GuideEntry[]
  files: number
  errors: GuideFileError[]
}

export interface GuideQuery {
  stage?: string
  operator?: string
  tag?: string
  keyword?: string
  limit?: number
}

export const GUIDE_HOW_TO_IMPORT: string[] = [
  `把作業 JSON 放到 <dataDir>/guides/（Windows 預設 %APPDATA%\\ark-dsh\\guides\\，macOS ~/Library/Application Support/ark-dsh/guides/）`,
  `格式：{"format":"${GUIDE_FORMAT}","entries":[{"stage":"1-7","title":"低配通關","operators":["阿米婭"],"tags":["低配","無六星"]}]}`,
  '也可以直接放陣列：[{"stage":"1-7", ...}, ...]；同一個檔案內可以放多筆，檔名不限（建議 *.json）',
  '本工具不做任何網路請求，也不會自動下載作業；資料要你自己匯入',
]

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
  if (typeof v === 'string' && v.trim() !== '') return [v]
  return []
}

function asText(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null
}

function normalizeEntry(raw: unknown, file: string, index: number): { entry: GuideEntry | null; error: string | null } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { entry: null, error: `${file}[${index}]：必須是物件` }
  const o = raw as Record<string, unknown>
  const stage = asText(o.stage)
  if (!stage) return { entry: null, error: `${file}[${index}]：缺少字串欄位 stage` }
  const operators = o.operators !== undefined ? asStringArray(o.operators) : asStringArray(o.operator)
  const tags = asStringArray(o.tags)
  return {
    entry: {
      id: asText(o.id) ?? `${file}#${index}`,
      stage,
      title: asText(o.title),
      operators,
      tags,
      author: asText(o.author),
      url: asText(o.url),
      source: asText(o.source) ?? file,
      note: asText(o.note),
    },
    error: null,
  }
}

/** 解析單一檔案；回傳錯誤時整檔不採用（避免半套資料）。 */
export function parseGuideJson(file: string, text: string): { entries: GuideEntry[]; error: string | null } {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch (e) { return { entries: [], error: `JSON 解析失敗：${(e as Error).message}` } }
  const normalized = normalizeGuideEntries(parsed, file)
  if (normalized.errors.length) return { entries: [], error: normalized.errors.join('；') }
  return { entries: normalized.entries, error: null }
}

/**
 * 正規化「貼上／檔案」的作業 JSON（陣列或 {format, entries}）。
 * 任何一筆壞掉就整批拒絕（errors 非空時 entries 一律為空），不半套。
 */
export function normalizeGuideEntries(input: unknown, fileLabel = '<import>'): { entries: GuideEntry[]; errors: string[] } {
  let list: unknown
  if (Array.isArray(input)) list = input
  else if (input && typeof input === 'object' && Array.isArray((input as { entries?: unknown }).entries)) {
    const format = (input as { format?: unknown }).format
    if (typeof format === 'string' && format !== GUIDE_FORMAT) return { entries: [], errors: [`format 必須是 "${GUIDE_FORMAT}"（收到 ${format}）`] }
    list = (input as { entries: unknown[] }).entries
  } else return { entries: [], errors: [`必須是陣列，或 {"format":"${GUIDE_FORMAT}","entries":[...]}`] }

  const entries: GuideEntry[] = []
  const errors: string[] = []
  for (const [i, raw] of (list as unknown[]).entries()) {
    const { entry, error } = normalizeEntry(raw, fileLabel, i)
    if (error) errors.push(error)
    else if (entry) entries.push(entry)
    if (errors.length >= 10) break
  }
  return errors.length ? { entries: [], errors } : { entries, errors: [] }
}

/** 讀取整個本地作業庫目錄（不存在就回空，不拋錯）。 */
export function loadGuides(dir: string): GuideLoad {
  let names: string[]
  try { names = readdirSync(dir).filter(n => n.toLowerCase().endsWith('.json')).sort() } catch { return { entries: [], files: 0, errors: [] } }
  const entries: GuideEntry[] = []
  const errors: GuideFileError[] = []
  for (const name of names) {
    let text: string
    try { text = readFileSync(join(dir, name), 'utf8') } catch (e) {
      errors.push({ file: name, error: `讀取失敗：${(e as Error).message}` })
      continue
    }
    const parsed = parseGuideJson(name, text)
    if (parsed.error) errors.push({ file: name, error: parsed.error })
    else entries.push(...parsed.entries)
  }
  return { entries, files: names.length, errors }
}

const includesText = (hay: string | null | undefined, needle: string) => (hay ?? '').toLowerCase().includes(needle.toLowerCase())

/** 按關卡 / 幹員 / 標籤 / 關鍵字檢索；全部條件都要滿足（AND）。 */
export function searchGuides(entries: readonly GuideEntry[], q: GuideQuery): GuideEntry[] {
  const limit = Math.max(1, Math.min(100, Math.trunc(q.limit ?? 20)))
  const stage = q.stage?.trim()
  const operator = q.operator?.trim()
  const tag = q.tag?.trim()
  const keyword = q.keyword?.trim()
  const out: GuideEntry[] = []
  for (const e of entries) {
    if (stage && !includesText(e.stage, stage)) continue
    if (operator && !e.operators.some(o => includesText(o, operator))) continue
    if (tag && !e.tags.some(t => includesText(t, tag))) continue
    if (keyword) {
      const hay = [e.stage, e.title, e.author, e.url, e.source, e.note, ...e.operators, ...e.tags].filter(Boolean).join(' ')
      if (!includesText(hay, keyword)) continue
    }
    out.push(e)
    if (out.length >= limit) break
  }
  return out
}
