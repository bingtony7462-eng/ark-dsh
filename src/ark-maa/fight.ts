import { statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

export interface FightRequest {
  /** 省略＝打目前/上次那關（maa-cli 的 STAGE 是位置參數，leave empty）。 */
  stage?: string
  times: number
  medicine: number
  /** 選填：覆寫由 ark-core.server 推導的客戶端類型；必須與伺服器一致。 */
  clientType?: MaaClientType
  /** 選填：連戰次數（maa-cli --series；-1 停用切換、0 自動最大、1~6 指定）。未給時不帶參數，維持 0.1.x 行為。 */
  series?: number
  /** 選填：達到指定掉落數量即停（maa-cli -D <item_id>=<count>）。 */
  drops?: Record<string, number>
}

/** maa-cli 的 --client-type 可選值（maa-cli v0.7.8 `maa fight --help`）。 */
export const MAA_CLIENT_TYPES = ['Official', 'Bilibili', 'Txwy', 'YoStarEN', 'YoStarJP', 'YoStarKR'] as const
export type MaaClientType = typeof MAA_CLIENT_TYPES[number]

/** maa-cli ClientType::server_report()：Fight 掉落回報的 server 值；台服無對應（None）。 */
export function serverReport(clientType: MaaClientType): 'CN' | 'US' | 'JP' | 'KR' | null {
  switch (clientType) {
    case 'Official': case 'Bilibili': return 'CN'
    case 'YoStarEN': return 'US'
    case 'YoStarJP': return 'JP'
    case 'YoStarKR': return 'KR'
    default: return null
  }
}

/** 純程式碼：檢查連戰與掉落參數。 */
export function checkFightExtras(series: unknown, drops: unknown): { series?: number; drops?: Record<string, number> } {
  const out: { series?: number; drops?: Record<string, number> } = {}
  if (series !== undefined) {
    if (!Number.isSafeInteger(series) || (series as number) < -1 || (series as number) > 6) throw new Error('series 必須是 -1~6 的整數')
    out.series = series as number
  }
  if (drops !== undefined) {
    if (!drops || typeof drops !== 'object' || Array.isArray(drops)) throw new Error('drops 必須是 { 物品ID: 數量 } 物件')
    const entries = Object.entries(drops as Record<string, unknown>)
    if (entries.length > 20) throw new Error('drops 最多 20 項')
    const map: Record<string, number> = {}
    for (const [id, n] of entries) {
      if (!/^[A-Za-z0-9_]{1,32}$/.test(id)) throw new Error(`無效的物品 ID：${id}`)
      if (!Number.isSafeInteger(n) || (n as number) < 1 || (n as number) > 2147483647) throw new Error(`無效的掉落數量：${id}`)
      map[id] = n as number
    }
    if (entries.length) out.drops = map
  }
  return out
}

/** 每個伺服器允許的客戶端；第一個是預設值。unset 不推導。 */
const SERVER_CLIENTS: Record<string, readonly MaaClientType[]> = {
  cn: ['Official', 'Bilibili'],
  tw: ['Txwy'],
  jp: ['YoStarJP'],
  global: ['YoStarEN', 'YoStarKR'],
}

/**
 * 依伺服器決定 --client-type。maa-cli 只有在 fight 任務帶 client_type 時才載入
 * resource/global/<client>（例如 txwy）；不帶就用國服資源，台服繁中 OCR 永遠比對不上。
 * 推不出來或與伺服器矛盾時直接報錯，不用國服資源硬跑。
 */
export function resolveClientType(server: string, override?: string): MaaClientType {
  const allowed = SERVER_CLIENTS[server]
  if (!allowed) throw new Error(`未設定伺服器（目前 ${server}），無法決定 --client-type；請先用 ark_configure 設定 server`)
  if (override === undefined) return allowed[0]!
  if (!(MAA_CLIENT_TYPES as readonly string[]).includes(override)) throw new Error(`無效的 clientType：${override}`)
  if (!allowed.includes(override as MaaClientType)) throw new Error(`clientType ${override} 與伺服器 ${server} 不符（允許：${allowed.join(' / ')}）`)
  return override as MaaClientType
}

export function inspectProfile(dir: string | null, name: string) {
  const result = (path: string | null, error: string | null) => ({ name, path, error })
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(name) || name.endsWith('.'))
    return result(null, 'profile 必須是名稱，不可使用路徑或命令列選項')
  if (!dir || !isAbsolute(dir)) return result(null, 'maa dir config 未回傳有效的絕對路徑')
  for (const ext of ['toml', 'json', 'yaml']) {
    const path = join(dir, 'profiles', `${name}.${ext}`)
    try { if (statSync(path).isFile()) return result(path, null) }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return result(null, `無法檢查 profile：${path}`)
    }
  }
  return result(null, `找不到 profile ${name}；請用執行 dsh 的帳號執行 maa init -n ${name}，不要加 --force`)
}

/** Only constructs arguments. Never starts MAA, authorizes medicine, or selects a device. */
export function fightArgv(input: FightRequest, address: string, profile: string, clientType: MaaClientType): string[] {
  const stage = input.stage === undefined ? '' : String(input.stage).trim()
  if (stage && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(stage))
    throw new Error('無效的關卡代號')
  for (const [value, min] of [[input.times, 1], [input.medicine, 0]] as const)
    if (!Number.isSafeInteger(value) || value < min || value > 2147483647) throw new Error('無效的次數或理智藥數量')
  if (!address || /^-|[\s\0]/.test(address)) throw new Error('無效的 ADB 序號')
  if (!(MAA_CLIENT_TYPES as readonly string[]).includes(clientType)) throw new Error('無效的 --client-type')
  const extra = checkFightExtras(input.series, input.drops)
  const opt: string[] = []
  if (extra.series !== undefined) opt.push('--series', String(extra.series))
  for (const [id, n] of Object.entries(extra.drops ?? {})) opt.push('-D', `${id}=${n}`)
  return ['fight', ...(stage ? [stage] : []), '--times', String(input.times), '--medicine', String(input.medicine), '--stone', '0', ...opt, '--client-type', clientType, '-a', address, '-p', profile]
}
