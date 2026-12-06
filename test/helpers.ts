import { Context } from '@deepseek-ai/cordis'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolRegistry, type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { PNG } from 'pngjs'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as core from '../src/ark-core/index.ts'
import * as device from '../src/ark-device/index.ts'
import * as maa from '../src/ark-maa/index.ts'
import * as guard from '../src/ark-guard/index.ts'
import * as box from '../src/ark-box/index.ts'
import * as guide from '../src/ark-guide/index.ts'
import * as copilot from '../src/ark-copilot/index.ts'
import * as preflight from '../src/ark-copilot-preflight/index.ts'
import * as planner from '../src/ark-planner/index.ts'
import * as strategy from '../src/ark-strategy/index.ts'
import * as auto from '../src/ark-auto/index.ts'

export const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')
export const tick = () => new Promise(r => setTimeout(r, 30))

/**
 * 測試暫存根目錄。預設 os.tmpdir()；測試可用 ARK_TEST_TMP 指到沙箱，
 * 這樣「跑完不留垃圾」可以真的在同一棵樹下驗證（不碰別人的 %TEMP%）。
 */
export function tempRoot(): string {
  return process.env.ARK_TEST_TMP || tmpdir()
}

// 本 process 建過的暫存目錄：boot 建的會在 dispose 立刻刪；makePng 建的靠 process exit 收尾。
const ownedDirs = new Set<string>()
let exitHookInstalled = false

function ensureExitCleanup(): void {
  if (exitHookInstalled) return
  exitHookInstalled = true
  process.once('exit', () => {
    for (const dir of ownedDirs) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* 盡力而為 */ } }
    ownedDirs.clear()
  })
}

/** 建一個本 process 擁有的暫存目錄（exit 時自動清；也可用 cleanupTempDirs 主動清）。 */
export function makeTempDir(prefix = 'ark-data-'): string {
  const dir = mkdtempSync(join(tempRoot(), prefix))
  ownedDirs.add(dir)
  ensureExitCleanup()
  return dir
}

/** 只清「本 process 建的」暫存目錄；不碰別人的 %TEMP%。 */
export function cleanupTempDirs(): void {
  for (const dir of ownedDirs) {
    if (removeDir(dir)) ownedDirs.delete(dir)
  }
}

/** 給測試用：目前還留著的（本 process 建的）暫存目錄。 */
export function pendingTempDirs(): string[] { return [...ownedDirs] }

/** Windows 上 SQLite/WAL 釋放偶爾慢半拍；短暫重試，避免測試誤判。 */
function removeDir(dir: string): boolean {
  for (let i = 0; i < 20; i++) {
    try {
      rmSync(dir, { recursive: true, force: true })
      if (!existsSync(dir)) return true
    } catch {
      if (!existsSync(dir)) return true
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
  }
  return !existsSync(dir)
}

export function makePng(w: number, h: number, fill: (x: number, y: number) => [number, number, number]): string {
  const png = new PNG({ width: w, height: h })
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, b] = fill(x, y); const o = (y * w + x) * 4
    png.data[o] = r; png.data[o + 1] = g; png.data[o + 2] = b; png.data[o + 3] = 255
  }
  const p = join(makeTempDir('ark-png-'), 'shot.png')
  writeFileSync(p, PNG.sync.write(png))
  return p
}

export interface Boot { ctx: Context; dataDir: string; call(name: string, args?: Record<string, unknown>, signal?: AbortSignal): Promise<ToolExecutionResult>; dispose(): Promise<void> }

export async function boot(opts: { runtime?: 'auto' | 'adb' | 'playcover' | 'win32' | 'unset'; server?: 'cn' | 'tw' | 'global' | 'jp' | 'unset'; dataDir?: string; maaBin?: string; profile?: string; device?: Record<string, unknown>; guard?: Record<string, unknown> | false; auto?: Record<string, unknown> | false } = {}): Promise<Boot> {
  // 自己建的 dataDir 由 dispose 負責刪；呼叫端自己傳進來的（跨重啟共用）不刪，留給呼叫端／exit hook。
  const ownsDataDir = opts.dataDir === undefined
  const dataDir = opts.dataDir ?? makeTempDir('ark-data-')
  // 測試不可撿到 CI 機器上真的 adb（GitHub runner 內建 Android SDK）。
  device.ArkDevice.adbCandidates = () => []
  const ctx = new Context()
  ctx.plugin(SystemPrompt)
  ctx.plugin(ToolRegistry)
  const fork = ctx.plugin({ name: 'ark-all', apply(c: Context) {
    c.plugin(core, { server: opts.server ?? 'tw', runtime: opts.runtime ?? 'adb', dataDir } as never)
    c.plugin(device, (opts.device ?? { adb: { adbPath: join(FIX, 'fake-adb.mjs'), serial: '127.0.0.1:16384' } }) as never)
    c.plugin(maa, { profile: opts.profile ?? 'default', binary: opts.maaBin ?? join(FIX, 'fake-maa.mjs'), fallbackBinary: '/nonexistent/maa-cli' } as never)
    if (opts.guard !== false) c.plugin(guard, (opts.guard ?? {}) as never)
    for (const p of [box, guide, copilot, preflight, planner, strategy]) c.plugin(p)
    if (opts.auto !== false) c.plugin(auto, { background: false, ...(opts.auto && typeof opts.auto === 'object' ? opts.auto : {}) } as never)
  } })
  await tick(); await tick()
  let n = 0
  return {
    ctx, dataDir,
    call: (name, args = {}, signal = new AbortController().signal) => ctx.tools.execute({ callId: `t${n++}` as never, name, arguments: args, signal }),
    dispose: async () => {
      fork.dispose()
      await tick()
      if (ownsDataDir) {
        if (removeDir(dataDir)) ownedDirs.delete(dataDir)
      }
    },
  }
}
