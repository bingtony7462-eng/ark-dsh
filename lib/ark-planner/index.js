/**
 * ark-planner：Phase C（全部 query/configure，不碰遊戲、不呼叫 MAA、不 spawn）。
 *
 * - ark_record_stage（configure）：人工記錄/更新關卡狀態（cleared / autodeploy / sanity_cost / note）
 * - ark_list_stages（query）：列出已記錄關卡（可按 cleared / autodeploy 過濾）
 * - ark_next_stage（query）：給「下一關建議」；沒有資料就誠實回 todo，不瞎猜。
 *
 * 資料放 ark-core 的既有 store（kv `ark.planner.stages`），不新增依賴、不動 SQLite schema。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { asJson, jsonRender, openObject, registerArkTool } from "../shared/tool-helpers.js";
export const STAGES_KV = 'ark.planner.stages';
const STAGE_KEY = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export function loadRecords(ctx) {
    const raw = ctx.ark.store.getKv(STAGES_KV);
    if (!Array.isArray(raw))
        return [];
    const out = [];
    for (const r of raw) {
        if (!r || typeof r !== 'object')
            continue;
        const v = r;
        if (typeof v.stage !== 'string' || !STAGE_KEY.test(v.stage))
            continue;
        out.push({
            stage: v.stage,
            cleared: v.cleared === true,
            autodeploy: v.autodeploy === true,
            sanity_cost: typeof v.sanity_cost === 'number' && Number.isFinite(v.sanity_cost) ? v.sanity_cost : null,
            note: typeof v.note === 'string' ? v.note : null,
            recorded_at: typeof v.recorded_at === 'string' ? v.recorded_at : '',
        });
    }
    return out.sort((a, b) => a.stage.localeCompare(b.stage));
}
export function upsertRecord(records, patch) {
    const idx = records.findIndex(r => r.stage === patch.stage);
    const existing = idx >= 0 ? records[idx] : null;
    const record = {
        stage: patch.stage,
        cleared: patch.cleared ?? existing?.cleared ?? false,
        autodeploy: patch.autodeploy ?? existing?.autodeploy ?? false,
        sanity_cost: patch.sanity_cost === undefined ? (existing?.sanity_cost ?? null) : patch.sanity_cost,
        note: patch.note === undefined ? (existing?.note ?? null) : patch.note,
        recorded_at: new Date().toISOString(),
    };
    const next = existing ? records.map(r => (r.stage === patch.stage ? record : r)) : [...records, record];
    return { records: next.sort((a, b) => a.stage.localeCompare(b.stage)), record, created: !existing };
}
export const name = 'ark-planner';
export const inject = ['tools', 'ark'];
export function apply(ctx) {
    ctx.effect(() => ctx.ark.registerModule('ark-planner', {
        stage: 'P2 Phase C',
        implemented: true,
        note: '關卡狀態記錄（ark_record_stage）、列表（ark_list_stages）、下一關建議（ark_next_stage）；全部 query/configure、不碰遊戲',
    }));
    // ark_record_stage（configure）：寫入 ark-core store 的 kv，不新增任何依賴。
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-planner', tier: 'configure' }, defineTool({
        name: 'ark_record_stage',
        description: '人工記錄／更新一個關卡的狀態：stage、cleared（是否三星/已通關）、autodeploy（代理指揮是否可用）、sanity_cost（理智成本）、note。寫入 ark-core 既有 store（kv ark.planner.stages），只寫本機資料。',
        parameters: {
            stage: { type: 'string', description: '關卡代號（作業站內部鍵，例如 "main_05-09"、"act46side_s01"）', required: true },
            cleared: { type: 'boolean', description: '是否已通關/三星（預設沿用舊值，沒有就 false）' },
            autodeploy: { type: 'boolean', description: '代理指揮（auto deploy）是否可用（預設沿用舊值，沒有就 false）' },
            sanity_cost: { type: 'number', description: '該關理智成本（可選；查效率排序用）' },
            note: { type: 'string', description: '備註（可選）' },
        },
        output: { schema: openObject, render: jsonRender },
        async execute(args) {
            const stage = String(args.stage ?? '').trim();
            if (!STAGE_KEY.test(stage))
                return asJson({ ok: false, todo: false, reason: `stage 格式不合法：${stage || '(空)'}`, hint: '只接受英數與 _.-，例如 main_05-09、act46side_s01' });
            if (args.sanity_cost !== undefined && (!Number.isFinite(Number(args.sanity_cost)) || Number(args.sanity_cost) < 0)) {
                return asJson({ ok: false, todo: false, reason: 'sanity_cost 必須是非負數字' });
            }
            if (args.note !== undefined && String(args.note).length > 500)
                return asJson({ ok: false, todo: false, reason: 'note 太長（上限 500 字）' });
            const before = loadRecords(ctx);
            const { records, record, created } = upsertRecord(before, {
                stage,
                cleared: args.cleared === true ? true : args.cleared === false ? false : undefined,
                autodeploy: args.autodeploy === true ? true : args.autodeploy === false ? false : undefined,
                sanity_cost: args.sanity_cost === undefined ? undefined : Math.trunc(Number(args.sanity_cost)),
                note: args.note === undefined ? undefined : String(args.note),
            });
            ctx.ark.store.setKv(STAGES_KV, records);
            ctx.ark.store.log(ctx.ark.newRunId(), 'ark-planner', 'stage_recorded', { stage, created });
            return asJson({ ok: true, todo: false, reason: null, created, stage: record, count: records.length });
        },
    })));
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-planner', tier: 'query' }, defineTool({
        name: 'ark_list_stages',
        description: '列出已用 ark_record_stage 記錄的關卡（可按 cleared / autodeploy 過濾），含每筆 recorded_at。唯讀、不連網。',
        parameters: {
            cleared: { type: 'boolean', description: '只看已通關（true）或未通關（false）' },
            autodeploy: { type: 'boolean', description: '只看代理可用（true）或不可用（false）' },
        },
        output: { schema: openObject, render: jsonRender },
        async execute(args) {
            let list = loadRecords(ctx);
            if (typeof args.cleared === 'boolean')
                list = list.filter(r => r.cleared === args.cleared);
            if (typeof args.autodeploy === 'boolean')
                list = list.filter(r => r.autodeploy === args.autodeploy);
            return asJson({
                ok: true,
                todo: false,
                reason: null,
                count: list.length,
                stages: list,
                hint: list.length ? null : '目前沒有符合條件的關卡記錄；先用 ark_record_stage 記錄一關',
            });
        },
    })));
    // ark_next_stage（query）：透明可解釋；沒有資料回 todo，不編造建議。
    ctx.effect(() => registerArkTool(ctx, { module: 'ark-planner', tier: 'query' }, defineTool({
        name: 'ark_next_stage',
        description: '給「下一關」建議。沒有關卡記錄時回 todo:true 並要求先 ark_record_stage（不瞎猜）。有 material 時透過 box_find_substitute（企鵝物流 CN 統計，TW 參考）取候選，只保留已記錄且 cleared+autodeploy 的關卡，按每理智產出排序；沒 material 時回已記錄關卡中 sanity_cost 最低的前 N 筆。每條建議都附 why。',
        parameters: {
            material: { type: 'string', description: '選填：材料名稱或 itemId（走 box_find_substitute 的 CN 統計）' },
            sanity: { type: 'number', description: '選填：目前可用的理智（只用來附「可刷幾次」，不會過濾建議）' },
            limit: { type: 'number', description: '選填：最多給幾條（預設 5，上限 20）' },
        },
        output: { schema: openObject, render: jsonRender },
        async execute(args, exec) {
            const limit = Math.max(1, Math.min(20, Math.trunc(Number(args.limit ?? 5))));
            const records = loadRecords(ctx);
            const base = {
                ok: true,
                todo: false,
                reason: null,
                limit,
                records_considered: records.length,
                sanity: typeof args.sanity === 'number' ? args.sanity : null,
                suggestions: [],
            };
            if (records.length === 0) {
                return asJson({
                    ...base,
                    ok: false,
                    todo: true,
                    reason: '目前沒有任何關卡記錄；請先用 ark_record_stage 記錄至少一關（cleared / autodeploy / sanity_cost），我不會憑空推薦關卡',
                    hint: '範例：ark_record_stage { stage: "main_05-09", cleared: true, autodeploy: true, sanity_cost: 21 }',
                    basis: 'no_records',
                });
            }
            const material = typeof args.material === 'string' ? args.material.trim() : '';
            const budget = typeof args.sanity === 'number' && Number.isFinite(args.sanity) && args.sanity > 0 ? Math.floor(args.sanity) : null;
            if (material) {
                // 透過既有工具拿候選（同一套 guard 門禁與輸出格式；no extra network beyond box tool）
                const box = await ctx.tools.execute({
                    callId: `planner-${Date.now()}`,
                    name: 'box_find_substitute',
                    arguments: { item: material, limit: Math.min(50, limit * 4) },
                    signal: exec.signal,
                });
                const value = box.value ?? {};
                if (box.isError || value.ok !== true) {
                    const reason = box.isError
                        ? (box.error?.message ?? 'box_find_substitute 失敗')
                        : String(value.reason ?? 'box_find_substitute 沒有回傳可用結果');
                    return asJson({ ...base, ok: false, todo: true, reason: `材料效率查詢失敗：${reason}`, basis: 'material_lookup_failed' });
                }
                const byStage = new Map(records.map(r => [r.stage, r]));
                const candidates = (Array.isArray(value.results) ? value.results : [])
                    .map(r => ({
                    stage: String(r.code ?? ''),
                    per_sanity_yield: Number(r.per_sanity_yield ?? 0),
                    times: Number(r.times ?? 0),
                    ap_cost: Number(r.ap_cost ?? 0),
                    record: byStage.get(String(r.code ?? '')),
                }))
                    .filter(c => c.record && c.record.cleared && c.record.autodeploy)
                    .sort((a, b) => b.per_sanity_yield - a.per_sanity_yield)
                    .slice(0, limit);
                const suggestions = candidates.map(c => {
                    const rec = c.record;
                    const sanityNote = c.ap_cost > 0 ? `；理智成本 ${c.ap_cost}` : '';
                    const runs = budget !== null && c.ap_cost > 0 ? Math.floor(budget / c.ap_cost) : undefined;
                    const parts = [
                        `每理智產出 ${c.per_sanity_yield.toFixed(6)}（企鵝物流 CN 統計參考，樣本 ${c.times} 次）`,
                        `此關已記錄 cleared+autodeploy${sanityNote}`,
                    ];
                    if (runs !== undefined)
                        parts.push(`用 ${budget} 理智約可刷 ${runs} 次`);
                    return {
                        stage: rec.stage,
                        source: 'material',
                        cleared: rec.cleared,
                        autodeploy: rec.autodeploy,
                        sanity_cost: rec.sanity_cost,
                        note: rec.note,
                        recorded_at: rec.recorded_at,
                        per_sanity_yield: c.per_sanity_yield,
                        ...(runs !== undefined ? { runs_with_budget: runs } : {}),
                        why: parts.join('；'),
                    };
                });
                const materialSource = value.data_source && typeof value.data_source === 'object'
                    ? { ...value.data_source, note: value.note ?? null }
                    : { server: 'CN', proxy_for: 'TW', note: value.note ?? null };
                return asJson({
                    ...base,
                    suggestions,
                    count: suggestions.length,
                    basis: 'material_efficiency_cn_reference',
                    material_source: materialSource,
                    reason: suggestions.length ? null : `「${material}」的候選關卡中，沒有同時符合「已記錄 + cleared + autodeploy」的關卡；先補記錄或換材料`,
                });
            }
            // 沒 material：透明地回「已記錄且填了 sanity_cost」的關卡，按理智成本低→高。
            const withCost = records.filter(r => typeof r.sanity_cost === 'number');
            const suggestions = withCost
                .sort((a, b) => (a.sanity_cost - b.sanity_cost) || a.stage.localeCompare(b.stage))
                .slice(0, limit)
                .map(r => {
                const runs = budget !== null && r.sanity_cost > 0 ? Math.floor(budget / r.sanity_cost) : undefined;
                const parts = [`已記錄關卡中理智成本最低（${r.sanity_cost} 理智）`, `cleared=${r.cleared}、autodeploy=${r.autodeploy}；沒有指定材料，所以只按理智成本排序`];
                if (runs !== undefined)
                    parts.push(`用 ${budget} 理智約可刷 ${runs} 次`);
                return {
                    stage: r.stage,
                    source: 'records',
                    cleared: r.cleared,
                    autodeploy: r.autodeploy,
                    sanity_cost: r.sanity_cost,
                    note: r.note,
                    recorded_at: r.recorded_at,
                    ...(runs !== undefined ? { runs_with_budget: runs } : {}),
                    why: parts.join('；'),
                };
            });
            return asJson({
                ...base,
                suggestions,
                count: suggestions.length,
                basis: 'lowest_sanity_cost_from_records',
                reason: suggestions.length ? null : '已記錄關卡都還沒填 sanity_cost，無法按理智成本排序；請用 ark_record_stage 補 sanity_cost，或改給 material 走效率查詢',
            });
        },
    })));
}
