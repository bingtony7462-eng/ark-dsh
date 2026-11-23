/**
 * ark 工具的唯一註冊入口。這個檔案是「src 底下唯一允許呼叫 tools.register」的地方，
 * 掃描測試（test/p1-guard.test.ts）會用 TypeScript AST 驗這件事。
 *
 * 為什麼要收斂成一個入口：宣告式門禁靠「宣告表」決定要不要管一個工具；
 * 如果插件可以自己 ctx.tools.register，就能繞過宣告。收斂後「註冊」與「宣告」永遠成對。
 */
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ToolDeclaration } from './index.ts'

export interface ArkToolRegistrationHooks {
  declareTools(decls: readonly ToolDeclaration[]): () => void
  register(definition: unknown): () => void
}

/**
 * 先宣告、後註冊；任一步失敗都拋錯（讓插件載入失敗看得見）。
 * 註冊失敗時撤掉宣告，不留半套狀態。
 * 只收 name 與 definition——不收 readOnly（唯讀由 guard 白名單決定）。
 */
export function registerArkToolVia(
  hooks: ArkToolRegistrationHooks,
  name: string,
  definition: unknown,
  source: string,
): () => void {
  if (typeof name !== 'string' || name.trim() === '') throw new TypeError('registerArkTool：name 必須是非空字串')
  const toolName = name.trim()
  const disposeDeclare = hooks.declareTools([{ name: toolName, source }])
  let disposeRegister: () => void
  try {
    disposeRegister = hooks.register(definition)
  } catch (e) {
    try { disposeDeclare() } catch { /* 撤宣告失敗不影響原錯誤 */ }
    throw new Error(`registerArkTool(${toolName})：註冊失敗：${(e as Error).message}`, { cause: e })
  }
  return () => {
    try { disposeRegister() } catch { /* 卸載失敗不擋其他清理 */ }
    try { disposeDeclare() } catch { /* 同上 */ }
  }
}

/** ArkCore 用的介面（避免 register-tool.ts 反向依賴 Service 類別）。 */
export interface ArkToolHost {
  tools: { register(definition: ToolDefinition): () => void }
  declareTools(decls: readonly ToolDeclaration[]): () => void
}

/** ArkCore.registerArkTool 的實作：把 host 的兩個鉤子接上唯一入口。 */
export function registerArkToolWithHost(host: ArkToolHost, name: string, definition: ToolDefinition, source: string): () => void {
  return registerArkToolVia({
    declareTools: decls => host.declareTools(decls),
    register: def => host.tools.register(def as ToolDefinition),
  }, name, definition, source)
}

/** 由呼叫端檔案路徑推導來源（best-effort；dsh 執行期拿不到插件 owner，見 README 限制）。 */
export function callerSource(): string {
  const frames = (new Error().stack ?? '').split('\n').slice(1)
  for (const f of frames) {
    if (/ark-core[\\/](?:index|register-tool)\.ts/.test(f)) continue
    const m = /src[\\/]([^\\/]+)[\\/][^\\/]+\.ts/.exec(f)
    if (m) return m[1]!
  }
  // 推導不到就明確標成「未登記來源」，不要用 unknown（unknown 會被誤讀成查不到，而不是漏傳）
  return 'unregistered'
}
