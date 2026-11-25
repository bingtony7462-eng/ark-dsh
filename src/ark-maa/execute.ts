/**
 * ark-maa 執行命令組裝（P3）：只負責「組 argv 與跑它」，不判斷該不該跑（那由 ark-guard 決定）。
 *
 * maa-cli 0.7.8 實測（2026-11-25）：
 *   - `run` 只吃 <TASK> 位置參數，`maa run fight --stage …` 會 error: unexpected argument '--stage'。
 *   - 正確是 `maa fight <stage> --times N --medicine M --stone 0 -a <serial> -p <profile>`（上游 2eb0f55）。
 *   - `maa copilot <URI> [--formation] -a <serial> -p <profile>`；`--formation` 是布林開關（不吃值），
 *     `--support-unit-usage <0-3>` 只在 formation 時有效（預設 0，不用 support）。
 *
 * 測試絕不真的 spawn：注入 `MAA_EXEC_OVERRIDES.runner`。
 */
import { runCommand } from '../shared/command.ts'
import { fightArgv, inspectProfile, type FightRequest } from './fight.ts'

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

/** 與上游 fightArgv 相同的 stage 規則（不另立一套、避免兩邊矛盾）。 */
export const STAGE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

export interface FightParams {
  /** 省略＝打目前/上次那關（maa-cli 的 STAGE 是位置參數，leave empty to fight current/last stage）。 */
  stage?: string
  times?: number
  medicine?: number
  stone?: number
}

/** 執行前的裝置／profile 資訊（由工具層先取得）。 */
export interface FightPreflight {
  address: string
  profile: string
  profileDir: string | null
}

export type BuildResult = { ok: true; argv: string[] } | { ok: false; error: string; hint: string }

function intIn(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.floor(n)))
}

/**
 * 組 fight argv：
 * - 有 stage：`fight <stage> --times N --medicine M --stone 0 -a <serial> -p <profile>`（stage 走 upstream 白名單）
 * - 省略 stage：`fight --times N --medicine M --stone 0 -a <serial> -p <profile>`（不塞空字串，直接省略位置參數）
 */
export function buildFightArgs(p: FightParams, preflight: FightPreflight): BuildResult {
  const stone = intIn(p.stone, 0, 99, 0)
  if (stone > 0) {
    // 縱深防禦：即使 guard 被繞過（或工具被直接呼叫），這裡也不組出碎石命令。
    return { ok: false, error: 'stone_forbidden', hint: 'ark 紅線：碎石恆 0，沒有批准通道；guard 也會直接 deny' }
  }
  const prof = inspectProfile(preflight.profileDir, preflight.profile)
  if (prof.error) {
    return { ok: false, error: prof.error, hint: `用執行 dsh 的帳號執行：maa init -n ${prof.name}（不要加 --force）` }
  }
  const times = intIn(p.times, 1, 50, 1)
  const medicine = intIn(p.medicine, 0, 99, 0)
  const stage = String(p.stage ?? '').trim()
  if (!stage) {
    // 省略 stage：直接組沒有位置參數的 argv（不塞 '' / 'undefined'）。
    // 仍套用與 fightArgv 相同的 address 檢查（不重複 stage 校驗，因為根本沒給）。
    if (!preflight.address || /^-|[\s\0]/.test(preflight.address)) {
      return { ok: false, error: '無效的 ADB 序號', hint: 'address 由 device.fightAddress() 取得；請確認 adb serial 設定' }
    }
    return { ok: true, argv: ['fight', '--times', String(times), '--medicine', String(medicine), '--stone', '0', '-a', preflight.address, '-p', prof.name] }
  }
  try {
    const input: FightRequest = { stage, times, medicine }
    return { ok: true, argv: fightArgv(input, preflight.address, prof.name) }
  } catch (e) {
    const msg = (e as Error).message
    return { ok: false, error: msg, hint: '參數：{ stage: "1-7", times: 3, medicine: 0 }；省略 stage 則打目前/上次那關；碎石恆 0' }
  }
}

export interface CopilotParams {
  /** 作業 id（數字／maa://id）、或本機 JSON 路徑。 */
  uri: string
  formation?: boolean
  address: string
  profile: string
}

/** 組 copilot argv：`copilot <uri> [--formation] -a <serial> -p <profile>`。 */
export function buildCopilotArgs(p: CopilotParams): BuildResult {
  const uri = String(p.uri ?? '').trim()
  if (!uri) return { ok: false, error: 'copilot 需要 id 或 JSON／路徑', hint: '參數：{ copilot: "12345" } 或 { copilot: "<JSON 字串>" }' }
  const normalized = /^\d+$/.test(uri) ? `maa://${uri}` : uri
  const isMaaUri = /^maa:\/\/\d+s?$/.test(normalized)
  const isJsonPath = /\.json$/i.test(normalized)
  if (!isMaaUri && !isJsonPath) {
    return { ok: false, error: `copilot 格式不合法：${uri}`, hint: '接受數字 id、maa://<id>、或本機 .json 路徑' }
  }
  const argv = ['copilot', normalized]
  if (p.formation) argv.push('--formation')
  argv.push('-a', p.address, '-p', p.profile)
  return { ok: true, argv }
}

/** maa-cli startup 的 CLIENT_TYPE 值（0.7.8 --help 實測；大小寫固定，跟 profile 的 config= 不同）。 */
export const CLIENT_TYPES = ['Official', 'Bilibili', 'Txwy', 'YoStarEN', 'YoStarJP', 'YoStarKR'] as const
export type MaaClientType = (typeof CLIENT_TYPES)[number]

/** ark-core server → MAA CLIENT_TYPE。推不出來就回錯誤，不亂猜。 */
export function clientTypeForServer(server: string, override?: string): { client_type: MaaClientType } | { error: string } {
  const wanted = (override ?? '').trim()
  if (wanted) {
    const hit = CLIENT_TYPES.find(c => c.toLowerCase() === wanted.toLowerCase())
    if (!hit) return { error: `clientType 覆寫值不合法：${wanted}；可用：${CLIENT_TYPES.join(' / ')}` }
    return { client_type: hit }
  }
  const map: Record<string, MaaClientType> = { cn: 'Official', tw: 'Txwy', jp: 'YoStarJP', global: 'YoStarEN' }
  const hit = map[server]
  if (!hit) return { error: `無法從 server=${server || '(unset)'} 推導 MAA CLIENT_TYPE；請用 ark_configure 設定 server（cn/tw/jp/global），或在 ark-maa config 設 clientType（${CLIENT_TYPES.join(' / ')}）` }
  return { client_type: hit }
}

/** 組 startup argv：`startup <CLIENT_TYPE> -a <serial> -p <profile>`。 */
export function buildStartupArgs(clientType: MaaClientType, address: string, profile: string): BuildResult {
  const hit = CLIENT_TYPES.find(c => c === clientType)
  if (!hit) return { ok: false, error: `不支援的 CLIENT_TYPE：${String(clientType)}`, hint: `可用：${CLIENT_TYPES.join(' / ')}` }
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
