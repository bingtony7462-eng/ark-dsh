/**
 * ark-planner Phase C：ark_record_stage（configure）／ark_list_stages（query）／ark_next_stage（query）。
 * 全部 query/configure，未武裝可用；不碰遊戲、不 spawn。
 * 材料效率那條走既有 box_find_substitute，測試注入企鵝物流 fetcher，不打真網路。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot } from './helpers.ts'
import { PENGUIN_OVERRIDES, type FetchLike, type FetchLikeResponse } from '../src/ark-box/penguin.ts'

function resp(status: number, body: unknown): FetchLikeResponse {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return { ok: status >= 200 && status < 300, status, text: async () => text }
}

const ITEMS = [{ itemId: '30012', name: '固源岩', name_i18n: { zh: '固源岩' } }]
const STAGES = [
  { stageId: 's1', code: 'main_05-09', apCost: 18 },
  { stageId: 's2', code: 'act46side_s01', apCost: 21 },
  { stageId: 's3', code: '1-7', apCost: 6 },
]
const MATRIX = {
  matrix: [
    { stageId: 's1', itemId: '30012', times: 1000, quantity: 500, stdDev: 0.1 },
    { stageId: 's2', itemId: '30012', times: 1000, quantity: 300, stdDev: 0.1 },
    { stageId: 's3', itemId: '30012', times: 1000, quantity: 6000, stdDev: 0.1 },
  ],
}

function penguinFetcher(): FetchLike {
  return async (url) => {
    if (url.includes('/items')) return resp(200, ITEMS)
    if (url.includes('/stages')) return resp(200, STAGES)
    if (url.includes('/result/matrix')) return resp(200, MATRIX)
    return resp(404, {})
  }
}

test('ark_record_stage：新增/更新（保留未給欄位）＋ recorded_at；ark_list_stages 過濾', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const first = (await b.call('ark_record_stage', { stage: 'main_05-09', cleared: true, autodeploy: true, sanity_cost: 21, note: '代理可' })).value as any
    assert.equal(first.ok, true)
    assert.equal(first.created, true)
    assert.equal(first.stage.stage, 'main_05-09')
    assert.equal(first.stage.cleared, true)
    assert.equal(first.stage.autodeploy, true)
    assert.equal(first.stage.sanity_cost, 21)
    const firstAt = first.stage.recorded_at
    assert.ok(!Number.isNaN(Date.parse(firstAt)))

    const second = (await b.call('ark_record_stage', { stage: 'main_05-09', sanity_cost: 18 })).value as any
    assert.equal(second.created, false)
    assert.equal(second.stage.cleared, true, '沒給 cleared 要保留舊值')
    assert.equal(second.stage.autodeploy, true)
    assert.equal(second.stage.note, '代理可')
    assert.equal(second.stage.sanity_cost, 18)
    assert.ok(Date.parse(second.stage.recorded_at) >= Date.parse(firstAt))

    const all = (await b.call('ark_list_stages', {})).value as any
    assert.equal(all.count, 1)
    assert.equal(all.stages[0].stage, 'main_05-09')
    assert.equal(((await b.call('ark_list_stages', { cleared: true })).value as any).count, 1)
    assert.equal(((await b.call('ark_list_stages', { cleared: false })).value as any).count, 0)
    assert.equal(((await b.call('ark_list_stages', { autodeploy: false })).value as any).count, 0)
  } finally {
    await b.dispose()
  }
})

test('ark_next_stage：完全沒有記錄 → 誠實回 todo:true（不編造建議）', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const r = await b.call('ark_next_stage', {})
    assert.equal(r.isError, false)
    const v = r.value as any
    assert.equal(v.ok, false)
    assert.equal(v.todo, true)
    assert.equal(v.basis, 'no_records')
    assert.deepEqual(v.suggestions, [])
    assert.match(v.reason, /沒有任何關卡記錄/)
    assert.match(v.reason, /ark_record_stage/)
    assert.match(v.hint, /ark_record_stage/)
  } finally {
    await b.dispose()
  }
})

test('ark_next_stage：沒 material → 已記錄關卡按 sanity_cost 低到高，附 why', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    for (const [stage, cost, cleared] of [['main_05-09', 21, true], ['act46side_s01', 18, false], ['1-7', 6, true]] as const) {
      await b.call('ark_record_stage', { stage, sanity_cost: cost, cleared, autodeploy: cleared })
    }
    const v = (await b.call('ark_next_stage', { limit: 2 })).value as any
    assert.equal(v.basis, 'lowest_sanity_cost_from_records')
    assert.deepEqual(v.suggestions.map((s: any) => s.stage), ['1-7', 'act46side_s01'])
    assert.match(v.suggestions[0].why, /理智成本最低/)
    assert.match(v.suggestions[0].why, /沒有指定材料/)
    const withBudget = (await b.call('ark_next_stage', { sanity: 100 })).value as any
    assert.equal(withBudget.suggestions[0].runs_with_budget, Math.floor(100 / 6))
  } finally {
    await b.dispose()
  }
})

test('ark_next_stage：沒 material 且都沒填 sanity_cost → 明確說無法排序', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    await b.call('ark_record_stage', { stage: 'main_05-09', cleared: true })
    const v = (await b.call('ark_next_stage', {})).value as any
    assert.equal(v.ok, true)
    assert.deepEqual(v.suggestions, [])
    assert.match(v.reason, /sanity_cost/)
  } finally {
    await b.dispose()
  }
})

test('ark_next_stage：material → 直接 import box 核心（不走巢狀工具呼叫），只留已記錄+cleared+autodeploy，按效率排序', async () => {
  PENGUIN_OVERRIDES.fetch = penguinFetcher()
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    // 監看工具層：planner 不得再呼叫 box_find_substitute 這個工具
    const toolCalls: string[] = []
    const realExecute = b.ctx.tools!.execute.bind(b.ctx.tools)
    ;(b.ctx.tools as any).execute = async (req: { name: string }) => { toolCalls.push(req.name); return realExecute(req as never) }
    await b.call('ark_record_stage', { stage: 'main_05-09', cleared: true, autodeploy: true, sanity_cost: 18 })
    await b.call('ark_record_stage', { stage: 'act46side_s01', cleared: true, autodeploy: true, sanity_cost: 21 })
    await b.call('ark_record_stage', { stage: '1-7', cleared: true, autodeploy: false, sanity_cost: 6 })
    const v = (await b.call('ark_next_stage', { material: '固源岩' })).value as any
    assert.equal(v.ok, true, JSON.stringify(v))
    assert.equal(v.basis, 'material_efficiency_cn_reference')
    assert.ok(!toolCalls.includes('box_find_substitute'), `planner 不得巢狀呼叫工具：${toolCalls.join(',')}`)
    // 1-7 效率最高但 autodeploy=false → 被排除
    assert.deepEqual(v.suggestions.map((s: any) => s.stage), ['main_05-09', 'act46side_s01'])
    assert.ok(v.suggestions[0].per_sanity_yield > v.suggestions[1].per_sanity_yield)
    assert.match(v.suggestions[0].why, /每理智產出/)
    assert.match(v.suggestions[0].why, /CN 統計/)
    assert.equal(v.material_source.server, 'CN')
    assert.equal(v.material_source.proxy_for, 'TW')
  } finally {
    delete PENGUIN_OVERRIDES.fetch
    await b.dispose()
  }
})

test('ark_next_stage：material 查詢失敗（逾時）→ todo:true 且不假裝有建議', async () => {
  PENGUIN_OVERRIDES.fetch = async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e }
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    await b.call('ark_record_stage', { stage: 'main_05-09', cleared: true, autodeploy: true, sanity_cost: 18 })
    const v = (await b.call('ark_next_stage', { material: '固源岩' })).value as any
    assert.equal(v.ok, false)
    assert.equal(v.todo, true)
    assert.equal(v.basis, 'material_lookup_failed')
    assert.match(v.reason, /材料效率查詢失敗/)
    assert.deepEqual(v.suggestions, [])
  } finally {
    delete PENGUIN_OVERRIDES.fetch
    await b.dispose()
  }
})

test('ark_next_stage：material 候選與已記錄交集為空 → 明確說明，不亂推', async () => {
  PENGUIN_OVERRIDES.fetch = penguinFetcher()
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    await b.call('ark_record_stage', { stage: 'other_stage', cleared: true, autodeploy: true })
    const v = (await b.call('ark_next_stage', { material: '固源岩' })).value as any
    assert.equal(v.ok, true)
    assert.deepEqual(v.suggestions, [])
    assert.match(v.reason, /沒有同時符合/)
  } finally {
    delete PENGUIN_OVERRIDES.fetch
    await b.dispose()
  }
})

test('ark_planner / ark_auto：原始碼不得再出現巢狀 ctx.tools.execute（白名單式掃描）', () => {
  const root = join(import.meta.dirname, '..', 'src')
  for (const rel of [['ark-planner', 'index.ts'], ['ark-auto', 'index.ts'], ['ark-auto', 'tasks.ts']]) {
    const src = readFileSync(join(root, ...rel), 'utf8')
    assert.ok(!/ctx\.tools\.execute\s*\(/.test(src), `${rel.join('/')} 不得使用 ctx.tools.execute`)
    assert.ok(!/\btools\.execute\s*\(/.test(src), `${rel.join('/')} 不得使用 tools.execute`)
  }
  // planner 必須直接 import box 的核心實作（不是巢狀呼叫工具）
  const planner = readFileSync(join(root, 'ark-planner', 'index.ts'), 'utf8')
  assert.match(planner, /from '\.\.\/ark-box\/substitute\.ts'/)
  assert.match(planner, /findSubstitute\(/)
})

test('ark_planner：tier 契約（configure/query）、參數校驗、未武裝可呼叫', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    assert.equal(b.ctx.ark.toolDeclarations.get('ark_record_stage')!.tier, 'configure')
    assert.equal(b.ctx.ark.toolDeclarations.get('ark_list_stages')!.tier, 'query')
    assert.equal(b.ctx.ark.toolDeclarations.get('ark_next_stage')!.tier, 'query')

    const badStage = (await b.call('ark_record_stage', { stage: 'bad stage!' })).value as any
    assert.equal(badStage.ok, false)
    assert.match(badStage.reason, /stage 格式不合法/)
    const badType = await b.call('ark_record_stage', { stage: 'main_05-09', cleared: 'yes' })
    assert.equal(badType.isError, true)
    assert.match(badType.isError ? badType.error.message : '', /invalid arguments/i)
    const badCost = (await b.call('ark_record_stage', { stage: 'main_05-09', sanity_cost: -1 })).value as any
    assert.equal(badCost.ok, false)
    assert.match(badCost.reason, /sanity_cost/)
  } finally {
    await b.dispose()
  }
})
