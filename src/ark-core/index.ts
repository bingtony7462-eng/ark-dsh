/**
 * ark-core：全域設定、狀態落地、模組登記與 ark_status。
 * P0 範圍：設定、SQLite/JSONL、run_id、ark_status（唯讀）。
 * 任務狀態機、模式（follow/self/hybrid）、任務設定單屬 P1 之後，尚未實作。
 */
import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ArkStore } from './store.ts'
import { callerSource, registerArkToolWithHost } from './register-tool.ts'
import { jsonRender, openObject, asJson } from '../shared/tool-helpers.ts'
import type { ArkGuard } from '../ark-guard/index.ts'

export type Server = 'cn' | 'tw' | 'global' | 'jp' | 'unset'
export type Runtime = 'playcover' | 'adb' | 'win32' | 'unset'

export interface ArkCoreConfig {
  server: Server
  runtime: Runtime
  account: string
  timezone: string
  dataDir: string
}

export interface ModuleInfo { stage: string; implemented: boolean; note?: string }

/**
 * 工具宣告：模組只能宣告「這個工具是我註冊的」（名稱 + 來源），不能宣告權限等級。
 * 是否唯讀由 ark-guard 內部白名單決定；宣告帶 readOnly 會被忽略並記錄。
 */
export interface ToolDeclaration { name: string; source: string }

export interface DeclaredTool { name: string; source: string; declared_at: string }

/** 其他模組回報自身狀態給 ark_status 用的介面（由各服務實作）。 */
export interface StatusProvider { status(signal: AbortSignal): Promise<Record<string, unknown>> }

declare module '@deepseek-ai/cordis' {
  interface Context { ark: ArkCore }
}

/** 規格 v1.1 指定 macOS 路徑；Windows 用 %APPDATA%\\ark-dsh（使用者新增需求）。 */
export function defaultDataDir(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'ark-dsh')
  if (platform === 'win32') return join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'ark-dsh')
  return join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'ark-dsh')
}
export const DEFAULT_DATA_DIR = defaultDataDir()

export class ArkCore extends Service {
  static Config: z<ArkCoreConfig> = z.object({
    server: z.union(['cn', 'tw', 'global', 'jp', 'unset'] as const).default('unset').description('伺服器：國服 cn / 台服 tw / 國際服 global / 日服 jp'),
    runtime: z.union(['playcover', 'adb', 'win32', 'unset'] as const).default('unset').description('遊戲運行方式：playcover（Mac）/ adb（模擬器）/ win32（Windows 官方 PC 客戶端）'),
    account: z.string().default('').description('帳號標識（用於帳號不符熔斷）'),
    timezone: z.string().default('Asia/Hong_Kong'),
    dataDir: z.string().default(DEFAULT_DATA_DIR).description('狀態目錄；正式環境請保留預設'),
  }) as unknown as z<ArkCoreConfig>

  readonly config: ArkCoreConfig
  readonly store: ArkStore
  readonly bootId: string
  readonly modules = new Map<string, ModuleInfo>()
  /** 工具宣告表：ark-guard 只認這張表（宣告放在 core，避免 guard 與工具插件的載入順序耦合）。 */
  readonly toolDeclarations = new Map<string, DeclaredTool>()
  private readonly ignoredReadOnlyClaims: { name: string; source: string; claim: unknown; at: string }[] = []

  constructor(ctx: Context, config: ArkCoreConfig) {
    super(ctx, 'ark')
    this.config = config
    this.store = new ArkStore(config.dataDir)
    this.bootId = randomUUID()
    this.modules.set('ark-core', { stage: 'P0', implemented: true, note: '狀態機/模式/任務設定單待 P1' })
    this.store.log(this.bootId, 'ark-core', 'boot', { server: config.server, runtime: config.runtime })
    ctx.effect(() => () => this.store.close())
  }

  newRunId(): string { return randomUUID() }

  registerModule(name: string, info: ModuleInfo): () => void {
    this.modules.set(name, info)
    return () => { this.modules.delete(name) }
  }

  /** 宣告「這個工具是誰註冊的」。只收 name + source；readOnly 之類的權限自報一律忽略並記錄。 */
  declareTools(decls: readonly ToolDeclaration[]): () => void {
    const added: { name: string; entry: DeclaredTool }[] = []
    for (const raw of decls) {
      const decl = raw as (ToolDeclaration & { readOnly?: unknown }) | null | undefined
      if (!decl || typeof decl.name !== 'string' || decl.name.trim() === '') throw new TypeError('declareTools：每一筆都要有非空的 name')
      if (typeof decl.source !== 'string' || decl.source.trim() === '') throw new TypeError(`declareTools(${decl.name})：source 必須是非空字串`)
      const name = decl.name.trim()
      const source = decl.source.trim()
      if (Object.hasOwn(decl, 'readOnly')) {
        this.ignoredReadOnlyClaims.push({ name, source, claim: decl.readOnly, at: new Date().toISOString() })
        this.store.log(this.bootId, 'ark-core', 'read_only_claim_ignored', { tool: name, source, claim: decl.readOnly })
      }
      const entry: DeclaredTool = { name, source, declared_at: new Date().toISOString() }
      this.toolDeclarations.set(name, entry)
      added.push({ name, entry })
    }
    if (added.length) this.store.log(this.bootId, 'ark-core', 'tool_declared', { tools: added.map(a => ({ name: a.name, source: a.entry.source })) })
    return () => {
      for (const a of added) if (this.toolDeclarations.get(a.name) === a.entry) this.toolDeclarations.delete(a.name)
    }
  }

  /** 有多少次模組自報 readOnly 被忽略（給 ark_status / guard 稽核看）。 */
  get readOnlyClaimsIgnored(): number { return this.ignoredReadOnlyClaims.length }

  ignoredReadOnlyClaimsSnapshot(): { name: string; source: string; claim: unknown; at: string }[] {
    return this.ignoredReadOnlyClaims.map(c => ({ ...c }))
  }

  /**
   * ark 工具的唯一註冊入口：先宣告、後註冊（實作與掃描白名單都在 register-tool.ts）。
   * sourceOverride 給「呼叫端就在 ark-core 自己」的情況用——這時堆疊推導不到來源。
   */
  registerArkTool(name: string, definition: ToolDefinition, sourceOverride?: string): () => void {
    return registerArkToolWithHost(
      { tools: this.ctx.tools, declareTools: d => this.declareTools(d) },
      name,
      definition,
      sourceOverride ?? callerSource(),
    )
  }
}

/** ark_status：唯讀總覽。不觸發任何遊戲操作。 */
export const statusPlugin = {
  name: 'ark-core-status',
  inject: ['tools', 'ark'] as const,
  apply(ctx: Context) {
    // 走單一入口：宣告 + 註冊成對（先宣告後註冊）；唯讀與否由 guard 白名單決定。
    ctx.effect(() => ctx.ark.registerArkTool('ark_status', defineTool({
      name: 'ark_status',
      description: '明日方舟插件總覽：設定、儲存、MAA、裝置連線與截圖、各模組階段。唯讀，不操作遊戲。',
      parameters: {
        screenshot: { type: 'boolean', description: '是否實際截一張圖驗證（預設 true）' },
      },
      output: { schema: openObject, render: jsonRender },
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const ark = ctx.ark
        const runId = ark.newRunId()
        const device = ctx.get('arkDevice') as (StatusProvider & { screenshotStatus?: (s: AbortSignal, take: boolean) => Promise<Record<string, unknown>> }) | undefined
        const maa = ctx.get('arkMaa') as StatusProvider | undefined
        const guard = ctx.get('arkGuard') as ArkGuard | undefined
        const guardLoaded = !!guard
        const missingSettings: string[] = []
        if (ark.config.server === 'unset') missingSettings.push('server')
        if (ark.config.runtime === 'unset') missingSettings.push('runtime')

        const maaStatus = maa ? await maa.status(exec.signal) : { loaded: false }
        const deviceStatus = device
          ? (device.screenshotStatus ? await device.screenshotStatus(exec.signal, args.screenshot !== false) : await device.status(exec.signal))
          : { loaded: false }

        const value = {
          run_id: runId,
          checked_at: new Date().toISOString(),
          settings: { server: ark.config.server, runtime: ark.config.runtime, account_set: ark.config.account !== '', timezone: ark.config.timezone, missing: missingSettings },
          storage: ark.store.info(),
          guard_loaded: guardLoaded,
          // 紅線 2：ark-guard 未載入或未武裝時，其他插件只能查詢。
          // P1 起 guard 會載入並實作，但預設「未武裝」→ 這裡仍必須是 query_only。
          capabilities: guard?.capabilities ?? 'query_only',
          guard: guard ? guard.summary() : { loaded: false },
          maa: maaStatus,
          device: deviceStatus,
          modules: Object.fromEntries(ark.modules),
        }
        ark.store.log(runId, 'ark-core', 'status', { device_ok: (deviceStatus as { ok?: boolean }).ok ?? null, guard_loaded: guardLoaded })
        return asJson(value)
      },
    }), 'ark-core'))
  },
}

export const name = 'ark-core'
export const inject = ['tools']
export const Config = ArkCore.Config

export function apply(ctx: Context, config: ArkCoreConfig) {
  ctx.plugin(ArkCore, config)
  ctx.plugin(statusPlugin)
}
