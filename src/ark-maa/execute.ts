/**
 * ark-maa 執行命令組裝（P3）：只負責「組 argv 與跑它」，不判斷該不該跑（那由 ark-guard 決定）。
 *
 * ⚠️ maa-cli 的實際參數形狀**未經真機驗證**（本機沒有可用來跑關卡的環境；v1 也是同一組假設）。
 * 目前採用 v1 留下的假設：`maa run fight --stage <stage> --times N --medicine M --stone 0`、
 * `maa copilot <uri> --formation true|false --support-unit-usage auto`。
 * 正式以你本機 `maa-cli run fight --help` / `maa-cli copilot --help` 為準；不合就改這裡。
 *
 * 測試絕不真的 spawn：注入 `MAA_EXEC_OVERRIDES.runner`。
 */
import { runCommand } from '../shared/command.ts'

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

/** 關卡代號白名單（避免任意字串被當參數傳進 maa）。 */
export const STAGE_RE = /^[A-Za-z0-9][A-Za-z0-9\-_]{0,15}$/

export interface FightParams {
  stage: string
  times?: number
  medicine?: number
  stone?: number
}

export type BuildResult = { ok: true; argv: string[] } | { ok: false; error: string; hint: string }

function intIn(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.floor(n)))
}

/** `maa run fight --stage … --times … --medicine … --stone 0`（碎石永遠送 0，>0 直接拒絕）。 */
export function buildFightArgs(p: FightParams): BuildResult {
  const stage = String(p.stage ?? '').trim()
  if (!stage) return { ok: false, error: 'fight 需要 stage（例如 1-7）', hint: '參數：{ stage: "1-7", times: 3, medicine: 0 }' }
  if (!STAGE_RE.test(stage)) return { ok: false, error: `stage 格式不合法：${stage}`, hint: '只接受英數與 -_，例如 1-7 / CE-6 / H12-4' }
  const stone = intIn(p.stone, 0, 99, 0)
  if (stone > 0) {
    // 縱深防禦：即使 guard 被繞過（或工具被直接呼叫），這裡也不組出碎石命令。
    return { ok: false, error: 'stone_forbidden', hint: 'ark 紅線：碎石恆 0，沒有批准通道；guard 也會直接 deny' }
  }
  const times = intIn(p.times, 1, 50, 1)
  const medicine = intIn(p.medicine, 0, 99, 0)
  return {
    ok: true,
    argv: ['run', 'fight', '--stage', stage, '--times', String(times), '--medicine', String(medicine), '--stone', '0'],
  }
}

export interface CopilotParams {
  /** 作業 id（數字／maa://id）、或本機 JSON 路徑。 */
  uri: string
  formation?: boolean
}

export function buildCopilotArgs(p: CopilotParams): BuildResult {
  const uri = String(p.uri ?? '').trim()
  if (!uri) return { ok: false, error: 'copilot 需要 id 或 JSON／路徑', hint: '參數：{ copilot: "12345" } 或 { copilot: "<JSON 字串>" }' }
  const normalized = /^\d+$/.test(uri) ? `maa://${uri}` : uri
  if (!/^(maa:\/\/\d+|.+[\\/].+\.json|.+\.json)$/i.test(normalized)) {
    return { ok: false, error: `copilot 格式不合法：${uri}`, hint: '接受數字 id、maa://<id>、或本機 .json 路徑' }
  }
  return {
    ok: true,
    argv: ['copilot', normalized, '--formation', p.formation ? 'true' : 'false', '--support-unit-usage', 'auto'],
  }
}

/** 跑 maa（或測試注入的 runner）。回合很長，給 15 分鐘上限；逾時會如實回報。 */
export async function runMaaCommand(binary: string, argv: readonly string[]): Promise<MaaCommandResult> {
  if (MAA_EXEC_OVERRIDES.runner) return MAA_EXEC_OVERRIDES.runner(argv)
  const r = await runCommand(binary, argv, { timeoutMs: 15 * 60 * 1000 })
  return {
    ok: r.ok,
    code: r.code,
    stdout: r.stdout.toString('utf8'),
    stderr: r.stderr,
    timedOut: r.timedOut,
    ...(r.error ? { error: r.error } : {}),
  }
}
