/**
 * ark-device 座標輸入（P3）：只有 adb 後端能用，`adb -s <serial> shell input tap|swipe`。
 *
 * ⚠️ 這是唯一會直接送座標輸入的模組，對應工具一律 tier=approval（武裝後還要人工批准）。
 * 座標/argv 形狀未在真機驗證；測試絕不真的 adb，注入 `DEVICE_INPUT_OVERRIDES.runner`。
 */
import { runCommand } from '../shared/command.ts'

export interface AdbCommandResult {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  error?: string
}

export type AdbRunner = (args: readonly string[]) => Promise<AdbCommandResult>

export const DEVICE_INPUT_OVERRIDES: { runner?: AdbRunner } = {}

export const COORD_MIN = 0
export const COORD_MAX = 100000

export function validCoord(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= COORD_MIN && v <= COORD_MAX
}

export function buildTapArgs(serial: string, x: number, y: number): string[] {
  return [...(serial ? ['-s', serial] : []), 'shell', 'input', 'tap', String(x), String(y)]
}

export function buildSwipeArgs(serial: string, x1: number, y1: number, x2: number, y2: number, durationMs: number): string[] {
  return [...(serial ? ['-s', serial] : []), 'shell', 'input', 'swipe', String(x1), String(y1), String(x2), String(y2), String(durationMs)]
}

/** 只走 adb：其他 runtime 一律明確拒絕（不回退、不硬跑）。 */
export function inputBackendError(runtime: string): string | null {
  if (runtime === 'adb') return null
  if (runtime === 'win32') return 'PC 端（win32）尚不支援座標輸入：maa-cli 穩定版沒有 AttachWindow，請改用 MuMu 12 + ADB（runtime: adb）'
  if (runtime === 'playcover') return 'PlayCover 後端不支援 adb 座標輸入；請把 runtime 設成 adb（或用 PlayCover 自己的輸入方式，本專案未實作）'
  return `尚未設定可用的運行方式（目前 runtime=${runtime}）；座標輸入只支援 adb`
}

export async function runAdbCommand(adbPath: string, args: readonly string[]): Promise<AdbCommandResult> {
  if (DEVICE_INPUT_OVERRIDES.runner) return DEVICE_INPUT_OVERRIDES.runner(args)
  const r = await runCommand(adbPath, args, { timeoutMs: 20_000 })
  return {
    ok: r.ok,
    code: r.code,
    stdout: r.stdout.toString('utf8'),
    stderr: r.stderr,
    timedOut: r.timedOut,
    ...(r.error ? { error: r.error } : {}),
  }
}
