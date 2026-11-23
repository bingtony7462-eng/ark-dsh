/**
 * 所有工具共用的輸出轉換與工具宣告表（registerArkTool）。
 * 每個由 ark-dsh 註冊的工具都必須經過 registerArkTool：它同時（1）把 tier 寫進 ark-core 的宣告表、
 * （2）向 ctx.tools 註冊。ark-guard 只認 ark-core 的宣告表（依 tier 放行／門禁），
 * 對 ark_/maa_/device_ 前綴但未宣告的工具採 fail-closed。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type {} from '../ark-core/index.ts'

export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue }

export interface TextContentBlock {
  type: 'text'
  text: string
}

/**
 * 工具權限層級宣告：
 * - query：純查詢 / 唯讀截圖（ark-guard 未載入時可用，ark-guard 載入後直接放行）
 * - configure：僅修改插件本機設定（不碰遊戲、不花資源；ark-guard 載入後同樣放行）
 * - action：會操作遊戲但屬免審批日常範圍（需 ark-guard 載入才可用）
 * - approval：涉及資源消耗或實戰等需 tools/pre-execute 回 ask 批准（需 ark-guard 載入）
 */
export type ArkToolTier = 'query' | 'configure' | 'action' | 'approval'

export interface ArkToolMeta {
  name: string
  module: string
  tier: ArkToolTier
}

const ARK_TOOL_DECLARATIONS = new Map<string, ArkToolMeta>()

/** 取得工具的宣告資訊（供 ark-guard 或測試核對；未宣告回 undefined）。 */
export function getArkToolDeclaration(name: string): ArkToolMeta | undefined {
  return ARK_TOOL_DECLARATIONS.get(name)
}

/** 列出目前所有已宣告的 ark 工具。 */
export function listArkToolDeclarations(): ArkToolMeta[] {
  return [...ARK_TOOL_DECLARATIONS.values()]
}

/**
 * 統一註冊入口（src 底下唯一允許呼叫 ctx.tools.register 的地方；掃描測試會用 AST 驗）。
 * 順序固定「先宣告、後註冊」：反過來會出現「已註冊但未宣告」→ guard fail-closed 的黑洞。
 * 任一步失敗都拋錯（讓插件載入失敗看得見）；註冊失敗時撤掉宣告，不留半套。
 * 宣告只給 name / source（= meta.module）/ tier；readOnly 之類的權限自報由 ark-core 忽略並記錄。
 */
export function registerArkTool(ctx: Context, meta: Omit<ArkToolMeta, 'name'>, definition: ToolDefinition): () => void {
  const entry: ArkToolMeta = { name: definition.name, module: meta.module, tier: meta.tier }
  if (typeof entry.name !== 'string' || entry.name.trim() === '') throw new TypeError('registerArkTool：definition.name 必須是非空字串')
  const disposeDeclare = ctx.ark.declareTools([{ name: entry.name, source: entry.module, tier: entry.tier }])
  let disposeTool: () => void
  try {
    disposeTool = ctx.tools.register(definition)
  } catch (e) {
    try { disposeDeclare() } catch { /* 撤宣告失敗不影響原錯誤 */ }
    throw new Error(`registerArkTool(${entry.name})：註冊失敗：${(e as Error).message}`, { cause: e })
  }
  ARK_TOOL_DECLARATIONS.set(entry.name, entry)
  return () => {
    try { disposeTool() } catch { /* 卸載失敗不擋其他清理 */ }
    if (ARK_TOOL_DECLARATIONS.get(entry.name) === entry) ARK_TOOL_DECLARATIONS.delete(entry.name)
    try { disposeDeclare() } catch { /* 同上 */ }
  }
}

/** 所有工具的 render：只輸出精簡 JSON，不輸出長篇文字。 */
export function jsonRender(_args: unknown, value: unknown): TextContentBlock[] {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

/** 工具輸出統一用開放物件 + json 成員，內容由各模組自行保證結構。 */
export const openObject = { type: 'object', additionalProperties: true } as const

/** 轉成無 undefined 的純 JSON 物件（工具輸出邊界）。 */
export function asJson(v: unknown): Record<string, JsonValue> {
  return JSON.parse(JSON.stringify(v)) as Record<string, JsonValue>
}
