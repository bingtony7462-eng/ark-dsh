const ARK_TOOL_DECLARATIONS = new Map();
/** 取得工具的宣告資訊（供 ark-guard 或測試核對；未宣告回 undefined）。 */
export function getArkToolDeclaration(name) {
    return ARK_TOOL_DECLARATIONS.get(name);
}
/** 列出目前所有已宣告的 ark 工具。 */
export function listArkToolDeclarations() {
    return [...ARK_TOOL_DECLARATIONS.values()];
}
/**
 * 統一註冊入口（src 底下唯一允許呼叫 ctx.tools.register 的地方；掃描測試會用 AST 驗）。
 * 順序固定「先宣告、後註冊」：反過來會出現「已註冊但未宣告」→ guard fail-closed 的黑洞。
 * 任一步失敗都拋錯（讓插件載入失敗看得見）；註冊失敗時撤掉宣告，不留半套。
 * 宣告只給 name / source（= meta.module）/ tier；readOnly 之類的權限自報由 ark-core 忽略並記錄。
 */
export function registerArkTool(ctx, meta, definition) {
    const entry = { name: definition.name, module: meta.module, tier: meta.tier };
    if (typeof entry.name !== 'string' || entry.name.trim() === '')
        throw new TypeError('registerArkTool：definition.name 必須是非空字串');
    const disposeDeclare = ctx.ark.declareTools([{ name: entry.name, source: entry.module, tier: entry.tier }]);
    let disposeTool;
    try {
        disposeTool = ctx.tools.register(definition);
    }
    catch (e) {
        try {
            disposeDeclare();
        }
        catch { /* 撤宣告失敗不影響原錯誤 */ }
        throw new Error(`registerArkTool(${entry.name})：註冊失敗：${e.message}`, { cause: e });
    }
    ARK_TOOL_DECLARATIONS.set(entry.name, entry);
    return () => {
        try {
            disposeTool();
        }
        catch { /* 卸載失敗不擋其他清理 */ }
        if (ARK_TOOL_DECLARATIONS.get(entry.name) === entry)
            ARK_TOOL_DECLARATIONS.delete(entry.name);
        try {
            disposeDeclare();
        }
        catch { /* 同上 */ }
    };
}
/** 所有工具的 render：只輸出精簡 JSON，不輸出長篇文字。 */
export function jsonRender(_args, value) {
    return [{ type: 'text', text: JSON.stringify(value) }];
}
/** 工具輸出統一用開放物件 + json 成員，內容由各模組自行保證結構。 */
export const openObject = { type: 'object', additionalProperties: true };
/** 轉成無 undefined 的純 JSON 物件（工具輸出邊界）。 */
export function asJson(v) {
    return JSON.parse(JSON.stringify(v));
}
