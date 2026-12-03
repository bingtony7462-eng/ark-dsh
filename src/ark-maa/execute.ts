/**
 * ark-maa 執行命令組裝（P3 本地入口層）：只負責「組 argv 與跑它」，不判斷該不該跑（那由 ark-guard）。
 *
 * 與上游的關係：
 *   - 合併 v1.1 後，fight/client-type 的權威實作在上游 `fight.ts`（resolveClientType / fightArgv / checkFightExtras）。
 *   - 這裡只補上本地入口需要的「optional stage」與 `--dry-run`，其餘直接呼叫上游 fightArgv，避免兩套規則。
 *
 * 測試絕不真的 spawn：注入 `MAA_EXEC_OVERRIDES.runner`。
 */
import { runCommand } from '../shared/command.ts'
import { fightArgv, inspectProfile, resolveClientType, MAA_CLIENT_TYPES, type MaaClientType } from './fight.ts'

export interface MaaCommandResult {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  error?: string
}

export type CommandRunner = (argv: readonly string[]) => Promise<MaaCommandResult>

export const MAA_EXEC_OVERRIDES: { runner?: CommandRunner } = {}

/** 統一用上游的 CLIENT_TYPE 清單（不在本地另立一套）。 */
export const CLIENT_TYPES = MAA_CLIENT_TYPES
export type { MaaClientType }

export interface FightParams {
  /** 省略＝打目前/上次那關（maa-cli 的 STAGE 是位置參數，leave empty to fight current/last stage）。 */
  stage?: string
  times?: number
  medicine?: number
  stone?: number
  /** 連戰次數（maa-cli --series；上游規則 -1~6）。 */
  series?: number
  /** 刷到指定掉落即停（我們的字串格式 `itemId=數量`，多筆逗號分隔）。 */
  drops?: string
  /** 只解析 argv、不連遊戲（maa fight --dry-run）。 */
  dryRun?: boolean
  /** 已由 resolveClientType 推導好的 --client-type。 */
  clientType?: MaaClientType
}

/** -D 的格式：itemId=數量（例 30012=100）。多筆用逗號分隔，逐筆驗證避免注入。 */
export function normalizeDrops(drops: string | undefined): string[] {
  const raw = String(drops ?? '').trim()
  const out: string[] = []
  if (!raw) return out
  for (const part of raw.split(',')) {
    const item = part.trim()
    if (!item) continue
    if (!/^\d{1,8}=\d{1,6}$/.test(item)) throw new Error(`--drops 格式錯誤：${item}（要 itemId=數量，例如 30012=100）`)
    out.push(item)
  }
  return out
}

function insertBeforeAddr(argv: string[], extras: string[]): string[] {
  if (!extras.length) return argv
  const i = argv.indexOf('-a')
  return i < 0 ? [...argv, ...extras] : [...argv.slice(0, i), ...extras, ...argv.slice(i)]
}

function intIn(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.floor(n)))
}

/** 執行前的裝置／profile 資訊（由工具層先取得）。 */
export interface FightPreflight {
  address: string
  profile: string
  profileDir: string | null
}

export type BuildResult = { ok: true; argv: string[]; deprecated_format?: boolean } | { ok: false; error: string; hint: string }

/**
 * 組 fight argv：
 * - 有 stage：交給上游 `fightArgv`（含 series / drops / client-type），本層只補 `--dry-run`。
 * - 省略 stage：直接組沒有位置參數的 argv（不塞空字串）。
 */
export function buildFightArgs(p: FightParams, preflight: FightPreflight): BuildResult {
  const stone = intIn(p.stone, 0, 99, 0)
  if (stone > 0) return { ok: false, error: 'stone_forbidden', hint: 'ark 紅線：碎石恆 0，沒有批准通道；guard 也會直接 deny' }
  if (!p.clientType) return { ok: false, error: '缺少 client_type', hint: '由 ark-core.server 推導（cn→Official、tw→Txwy、jp→YoStarJP、global→YoStarEN）' }
  const prof = inspectProfile(preflight.profileDir, preflight.profile)
  if (prof.error) return { ok: false, error: prof.error, hint: `用執行 dsh 的帳號執行：maa init -n ${prof.name}（不要加 --force）` }
  const times = intIn(p.times, 1, 50, 1)
  const medicine = intIn(p.medicine, 0, 99, 0)
  let seriesVal: number | undefined
  if (p.series !== undefined && p.series !== null && String(p.series).trim() !== '') {
    const s = Number(p.series)
    if (!Number.isInteger(s) || s < -1 || s > 6) return { ok: false, error: 'series 必須是 -1~6 的整數', hint: '-1 關閉連戰切換、0 自動最大、1~6 指定次數' }
    seriesVal = s
  }
  let dropsList: string[]
  try {
    dropsList = normalizeDrops(p.drops)
  } catch (e) {
    return { ok: false, error: (e as Error).message, hint: 'drops 形如 "30012=100" 或 "30012=100,30011=50"' }
  }
  const extras: string[] = []
  if (seriesVal !== undefined) extras.push('--series', String(seriesVal))
  for (const d of dropsList) extras.push('-D', d)
  if (p.dryRun === true) extras.push('--dry-run')
  const stage = String(p.stage ?? '').trim()
  if (!stage) {
    if (!preflight.address || /^-|[\s\0]/.test(preflight.address)) {
      return { ok: false, error: '無效的 ADB 序號', hint: 'address 由 device.fightAddress() 取得；請確認 adb serial 設定' }
    }
    const argv = ['fight', '--times', String(times), '--medicine', String(medicine), '--stone', '0', '--client-type', p.clientType, ...extras, '-a', preflight.address, '-p', prof.name]
    return { ok: true, argv }
  }
  try {
    const base = fightArgv({ stage, times, medicine, clientType: p.clientType }, preflight.address, prof.name, p.clientType)
    return { ok: true, argv: insertBeforeAddr(base, extras) }
  } catch (e) {
    const msg = (e as Error).message
    return { ok: false, error: msg, hint: '參數：{ stage: "1-7", times: 3, medicine: 0 }；省略 stage 則打目前/上次那關；碎石恆 0' }
  }
}

/** ark-core server → MAA CLIENT_TYPE（用上游 resolveClientType，推不出或矛盾就回錯誤）。 */
export function clientTypeForServer(server: string, override?: string): { client_type: MaaClientType } | { error: string } {
  const wanted = (override ?? '').trim()
  try {
    if (wanted) {
      const hit = MAA_CLIENT_TYPES.find(c => c.toLowerCase() === wanted.toLowerCase())
      if (!hit) return { error: `clientType 覆寫值不合法：${wanted}；可用：${MAA_CLIENT_TYPES.join(' / ')}` }
      return { client_type: resolveClientType(server, hit) }
    }
    return { client_type: resolveClientType(server, undefined) }
  } catch (e) {
    return { error: (e as Error).message }
  }
}

/** 組 startup argv：`startup <CLIENT_TYPE> -a <serial> -p <profile>`。 */
export function buildStartupArgs(clientType: MaaClientType, address: string, profile: string): BuildResult {
  const hit = (MAA_CLIENT_TYPES as readonly string[]).includes(clientType) ? clientType : null
  if (!hit) return { ok: false, error: `不支援的 CLIENT_TYPE：${String(clientType)}`, hint: `可用：${MAA_CLIENT_TYPES.join(' / ')}` }
  if (!address || !profile) return { ok: false, error: 'startup 需要 address 與 profile', hint: 'address 由 device.fightAddress() 取得；profile 由 ark-maa config 指定' }
  return { ok: true, argv: ['startup', hit, '-a', address, '-p', profile] }
}

/** 跑 maa（或測試注入的 runner）。回合很長，給 15 分鐘上限；逾時會如實回報。 */
export async function runMaaCommand(binary: string, argv: readonly string[], timeoutMs = 15 * 60 * 1000): Promise<MaaCommandResult> {
  if (MAA_EXEC_OVERRIDES.runner) return MAA_EXEC_OVERRIDES.runner(argv)
  const r = await runCommand(binary, argv, { timeoutMs })
  return {
    ok: r.ok,
    code: r.code,
    stdout: r.stdout.toString('utf8'),
    stderr: r.stderr,
    timedOut: r.timedOut,
    ...(r.error ? { error: r.error } : {}),
  }
}
