/**
 * 長時間子程序執行器（MAA 任務用）：不經 shell、逾時與中止時終止整棵程序樹、只保留輸出尾段。
 * - POSIX：以新程序群組啟動，對整個群組送 SIGTERM，寬限後 SIGKILL。
 * - Windows：taskkill /PID <pid> /T /F。
 * 測試可注入自訂 CommandRunner，確保 dryRun 不 spawn 任何程序。
 */
import { spawn, spawnSync } from 'node:child_process'

export interface RunOptions {
  timeoutMs: number
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
  /** 子程序啟動後回報 pid（供 ark_auto_stop 與稽核使用）。 */
  onSpawn?: (pid: number) => void
  /** 保留的 stdout / stderr 尾段字元數，預設 256 KiB / 64 KiB。 */
  stdoutTail?: number
  stderrTail?: number
}

export interface RunOutcome {
  code: number | null
  /** 結束時的訊號（被終止時）。 */
  signal: string | null
  timed_out: boolean
  aborted: boolean
  pid: number | null
  stdout: string
  stderr: string
  /** spawn 失敗等錯誤；成功啟動時為 null。 */
  error: string | null
  duration_ms: number
  /** 是否送出過終止整棵程序樹的指令。 */
  killed_tree: boolean
}

export type CommandRunner = (bin: string, argv: readonly string[], opts: RunOptions) => Promise<RunOutcome>

function keepTail(prev: string, chunk: string, max: number): string {
  const next = prev + chunk
  return next.length > max ? next.slice(next.length - max) : next
}

/** 終止整棵程序樹；回傳是否已送出終止指令。 */
export function killTree(pid: number, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'win32') {
    const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    return r.status === 0
  }
  try { process.kill(-pid, 'SIGTERM') } catch {
    try { process.kill(pid, 'SIGTERM') } catch { return false }
  }
  const t = setTimeout(() => {
    try { process.kill(-pid, 'SIGKILL') } catch { /* 已結束 */ }
  }, 3_000)
  t.unref()
  return true
}

/**
 * 立即且同步地終止整棵程序樹（不等寬限期）。給插件卸載與 process 'exit' 使用：
 * 這兩個時機之後不會再有事件迴圈，不能依賴 killTree 的延遲 SIGKILL。
 */
export function killTreeNow(pid: number, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'win32') {
    const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    return r.status === 0
  }
  try { process.kill(-pid, 'SIGKILL'); return true } catch {
    try { process.kill(pid, 'SIGKILL'); return true } catch { return false }
  }
}

export const defaultRunner: CommandRunner = (bin, argv, opts) => {
  const started = Date.now()
  const outMax = opts.stdoutTail ?? 256 * 1024
  const errMax = opts.stderrTail ?? 64 * 1024
  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let aborted = false
    let killed = false
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    const finish = (r: Omit<RunOutcome, 'duration_ms' | 'stdout' | 'stderr' | 'timed_out' | 'aborted' | 'killed_tree'>) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      if (onAbort) opts.signal?.removeEventListener('abort', onAbort)
      resolve({ ...r, stdout, stderr, timed_out: timedOut, aborted, killed_tree: killed, duration_ms: Date.now() - started })
    }
    if (opts.signal?.aborted) {
      aborted = true
      finish({ code: null, signal: null, pid: null, error: '啟動前已中止' })
      return
    }
    let child: ReturnType<typeof spawn>
    // 測試替身是 .mjs：Windows 不能直接 spawn 腳本，改成 node + 腳本（與 shared/command 相同的映射）。
    const directJs = /\.m?js$/i.test(bin)
    try {
      child = spawn(directJs ? process.execPath : bin, directJs ? [bin, ...argv] : [...argv], {
        shell: false,
        env: opts.env ?? process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        windowsHide: true,
      })
    } catch (e) {
      finish({ code: null, signal: null, pid: null, error: String(e) })
      return
    }
    const pid = child.pid ?? null
    const stop = () => {
      if (pid !== null && !killed) killed = killTree(pid)
    }
    if (pid !== null) opts.onSpawn?.(pid)
    timer = setTimeout(() => { timedOut = true; stop() }, opts.timeoutMs)
    onAbort = () => { aborted = true; stop() }
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout!.setEncoding('utf8')
    child.stderr!.setEncoding('utf8')
    child.stdout!.on('data', (s: string) => { stdout = keepTail(stdout, s, outMax) })
    child.stderr!.on('data', (s: string) => { stderr = keepTail(stderr, s, errMax) })
    child.on('error', e => finish({ code: null, signal: null, pid, error: e.message }))
    child.on('close', (code, sig) => finish({ code, signal: sig ?? null, pid, error: null }))
  })
}
