/**
 * box_find_substitute：企鵝物流材料刷取效率。測試全部注入假 fetcher，不打真網路。
 * 真實 API 形狀已用 scripts/probe-penguin-stats.mjs 驗過（items/stages/matrix、server=TW → 400）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { boot } from './helpers.ts'
import {
  PENGUIN_OVERRIDES, TW_PROXY_NOTE, aliasTexts, computeFarmEfficiency, resolveItem,
  type FetchLike, type FetchLikeResponse, type PenguinItem, type PenguinMatrixRow, type PenguinStage,
} from '../src/ark-box/penguin.ts'

const ITEMS: PenguinItem[] = [
  { itemId: '30012', name: '固源岩', name_i18n: { zh: '固源岩', en: 'Orirock Cube' } },
  { itemId: '30013', name: '源岩', name_i18n: { zh: '源岩', en: 'Orirock' } },
  { itemId: '30011', name: '龍門幣', name_i18n: { zh: '龍門幣' } },
]
const STAGES: PenguinStage[] = [
  { stageId: 'st1', code: '1-7', apCost: 6 },
  { stageId: 'st2', code: 'CE-5', apCost: 30 },
  { stageId: 'st3', code: 'S-1', apCost: 10 },
  { stageId: 'st4', code: 'X-1', apCost: 0 },
]
const MATRIX: { matrix: PenguinMatrixRow[] } = {
  matrix: [
    { stageId: 'st1', itemId: '30012', times: 1000, quantity: 5000, stdDev: 0.2 },
    { stageId: 'st2', itemId: '30012', times: 5000, quantity: 500, stdDev: 0.1 },
    { stageId: 'st3', itemId: '30012', times: 3, quantity: 30, stdDev: 1 },
    { stageId: 'st4', itemId: '30012', times: 100, quantity: 100, stdDev: 0 },
    { stageId: 'stMissing', itemId: '30012', times: 10, quantity: 1, stdDev: 0 },
    { stageId: 'st1', itemId: '30011', times: 100, quantity: 1, stdDev: 0 },
  ],
}

function resp(status: number, body: unknown): FetchLikeResponse {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return { ok: status >= 200 && status < 300, status, text: async () => text }
}

interface FakeOpts { timeout?: boolean; matrixStatus?: number; badJson?: boolean }
function makeFetcher(opts: FakeOpts = {}) {
  const calls: { url: string; method?: string }[] = []
  const fn: FetchLike = async (url) => {
    calls.push({ url })
    if (opts.timeout) { const e = new Error('aborted'); e.name = 'AbortError'; throw e }
    if (url.includes('/items')) return resp(200, ITEMS)
    if (url.includes('/stages')) return resp(200, STAGES)
    if (url.includes('/matrix')) {
      if (opts.matrixStatus) return resp(opts.matrixStatus, { error: 'nope' })
      if (opts.badJson) return resp(200, '<html>not json</html>')
      return resp(200, MATRIX)
    }
    return resp(404, {})
  }
  return { fn, calls }
}

test('演算法：每理智產出排序、低樣本降權另列、apCost=0/缺關卡排除、數量估理智', () => {
  const plan = computeFarmEfficiency({ matrix: MATRIX.matrix, stages: STAGES, itemId: '30012', minSamples: 300, quantity: 100, limit: 10 })
  assert.equal(plan.results[0]!.code, '1-7')
  assert.equal(plan.results[0]!.per_sanity_yield, 0.833333)
  assert.equal(plan.results[0]!.times, 1000)
  assert.equal(plan.results[0]!.std_dev, 0.2)
  assert.equal(plan.results[0]!.sanity_for_quantity, 120) // ceil(100 / (5000/1000/6))
  assert.deepEqual(plan.results.map(r => r.code), ['1-7', 'CE-5'], '低樣本不得混進主排名')
  assert.equal(plan.low_confidence.length, 1)
  assert.equal(plan.low_confidence[0]!.code, 'S-1')
  assert.equal(plan.low_confidence[0]!.sample_insufficient, true)
  assert.ok(plan.excluded.some(e => e.code === 'X-1' && /apCost/.test(e.reason)))
  assert.ok(plan.excluded.some(e => e.stage_id === 'stMissing'))
})

test('材料解析：itemId / 名稱 / 別名、找不到、多個候選不猜', () => {
  assert.equal((resolveItem(ITEMS, '30012') as any).item.name, '固源岩')
  assert.equal((resolveItem(ITEMS, '固源岩') as any).item.itemId, '30012')
  assert.equal((resolveItem(ITEMS, 'Orirock Cube') as any).item.itemId, '30012')
  assert.match((resolveItem(ITEMS, '不存在材料') as any).error, /找不到材料/)
  const ambiguous = resolveItem(ITEMS, '岩') as any
  assert.equal(ambiguous.candidates.length, 2)
})

test('工具：未武裝可呼叫、輸出帶 CN/TW data_source 與誠實 note', async () => {
  const fake = makeFetcher()
  PENGUIN_OVERRIDES.fetch = fake.fn
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const r = await b.call('box_find_substitute', { item: '固源岩' })
    assert.equal(r.isError, false)
    const v = r.value as any
    assert.equal(v.ok, true)
    assert.equal(v.item.itemId, '30012')
    assert.equal(v.results[0].code, '1-7')
    assert.equal(v.low_confidence[0].code, 'S-1')
    assert.equal(v.data_source.server, 'CN')
    assert.equal(v.data_source.proxy_for, 'TW')
    assert.match(v.data_source.urls.matrix, /server=CN/)
    assert.ok(!Number.isNaN(Date.parse(v.data_source.fetched_at)))
    assert.equal(v.note, TW_PROXY_NOTE)
    assert.match(v.note, /台服沒有企鵝物流統計/)
    assert.match(v.note, /以 CN 資料推算/)
    assert.equal(v.cache.misses, 3)
    assert.equal(v.cache.hits, 0)
    assert.deepEqual(readdirSync(join(b.dataDir, 'box', 'penguin')).sort(), ['items.json', 'matrix.json', 'stages.json'])
    // tier=query
    assert.equal(b.ctx.ark.toolDeclarations.get('box_find_substitute')!.tier, 'query')
  } finally {
    delete PENGUIN_OVERRIDES.fetch
    await b.dispose()
  }
})

test('工具：材料不存在與名稱歧義都回 ok:false（含 data_source）', async () => {
  const fake = makeFetcher()
  PENGUIN_OVERRIDES.fetch = fake.fn
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const missing = (await b.call('box_find_substitute', { item: '不存在材料' })).value as any
    assert.equal(missing.ok, false)
    assert.match(missing.reason, /找不到材料/)
    assert.equal(missing.data_source.proxy_for, 'TW')
    const ambiguous = (await b.call('box_find_substitute', { item: '岩' })).value as any
    assert.equal(ambiguous.ok, false)
    assert.equal(ambiguous.candidates.length, 2)
    assert.match(ambiguous.reason, /多個材料/)
  } finally {
    delete PENGUIN_OVERRIDES.fetch
    await b.dispose()
  }
})

test('工具：逾時 / 400 / 壞 JSON 都回 ok:false todo:true（且仍標 TW 參考）', async () => {
  for (const [name, opts, pattern] of [
    ['逾時', { timeout: true }, /逾時/],
    ['400', { matrixStatus: 400 }, /HTTP 400/],
    ['壞 JSON', { badJson: true }, /不是 JSON/],
  ] as const) {
    const fake = makeFetcher(opts)
    PENGUIN_OVERRIDES.fetch = fake.fn
    const b = await boot({ runtime: 'unset', guard: {} })
    try {
      const v = (await b.call('box_find_substitute', { item: '固源岩' })).value as any
      assert.equal(v.ok, false, name)
      assert.equal(v.todo, true, name)
      assert.match(v.reason, pattern, name)
      assert.equal(v.data_source.proxy_for, 'TW', `${name} 仍要標示 TW`)
      assert.equal(v.note, TW_PROXY_NOTE)
    } finally {
      delete PENGUIN_OVERRIDES.fetch
      await b.dispose()
    }
  }
})

test('快取：第二次命中不重抓；refresh:true 強制重抓', async () => {
  const fake = makeFetcher()
  PENGUIN_OVERRIDES.fetch = fake.fn
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    await b.call('box_find_substitute', { item: '30012' })
    assert.equal(fake.calls.length, 3)
    const second = (await b.call('box_find_substitute', { item: '30012' })).value as any
    assert.equal(fake.calls.length, 3, '快取有效期內不得重抓')
    assert.equal(second.cache.hits, 3)
    const third = (await b.call('box_find_substitute', { item: '30012', refresh: true })).value as any
    assert.equal(fake.calls.length, 6, 'refresh:true 要重抓三份')
    assert.equal(third.cache.misses, 3)
    assert.ok(existsSync(join(b.dataDir, 'box', 'penguin', 'matrix.json')))
  } finally {
    delete PENGUIN_OVERRIDES.fetch
    await b.dispose()
  }
})

test('工具：只做 GET、請求只帶 server/show_closed_zones，不含使用者資料', async () => {
  const methods: string[] = []
  const urls: string[] = []
  const fn: FetchLike = async (url, init) => {
    methods.push((init as { method?: string }).method ?? 'GET')
    urls.push(url)
    if (url.includes('/items')) return resp(200, ITEMS)
    if (url.includes('/stages')) return resp(200, STAGES)
    return resp(200, MATRIX)
  }
  PENGUIN_OVERRIDES.fetch = fn
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    await b.call('box_find_substitute', { item: '固源岩', quantity: 5 })
    assert.ok(urls.every(u => u.startsWith('https://penguin-stats.io/PenguinStats/api/v2/')), JSON.stringify(urls))
    assert.ok(urls.every(u => !/box|log|阿米婭|1-7/.test(u.replace('/stages?server=CN', ''))), '不得把使用者資料塞進查詢')
    assert.equal(urls.filter(u => u.includes('/result/matrix')).length, 1)
  } finally {
    delete PENGUIN_OVERRIDES.fetch
    await b.dispose()
  }
})

test('工具：參數型別錯誤被 schema 擋下', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const bad = await b.call('box_find_substitute', { item: 5 })
    assert.equal(bad.isError, true)
    assert.match(bad.isError ? bad.error.message : '', /invalid arguments/i)
    const noItem = await b.call('box_find_substitute', {})
    assert.equal(noItem.isError, false)
    assert.match((noItem.value as any).reason, /請給 item/)
  } finally {
    await b.dispose()
  }
})

test('材料解析：alias 真實形狀（語言物件）不會炸，中文別名可命中', () => {
  // 照 %APPDATA%\\ark-dsh\\box\\penguin\\items.json 的實際形狀（alias 是 {lang: string[]}）
  const real: PenguinItem[] = [{
    itemId: '2001',
    name: '基础作战记录',
    name_i18n: { zh: '基础作战记录', en: 'Drill Battle Record', ja: '入門作戦記録' },
    alias: { ja: ['入門作戦記録', 'にゅうもんさくせんきろく'], zh: ['基础作战记录', '狗粮', '录像带', '经验卡'] },
  }]
  const aliasText = aliasTexts(real[0]!)
  assert.ok(aliasText.includes('狗粮') && aliasText.includes('入門作戦記録'))
  assert.ok(aliasText.length >= 4)
  assert.equal((resolveItem(real, '狗粮') as any).item.itemId, '2001')
  assert.equal((resolveItem(real, '录像带') as any).item.itemId, '2001')
  const miss = resolveItem(real, '不存在的材料xyz') as any
  assert.ok(miss.error)
  assert.match(miss.error, /找不到材料/)
})

test('材料解析：alias 是字串陣列／字串／null／undefined／{} 都不炸', () => {
  const mk = (alias: unknown): PenguinItem[] => [{ itemId: '1', name: '測試材料', alias }]
  for (const alias of [['a', 'b'], 'single', null, undefined, {}, { zh: ['狗粮'] }]) {
    assert.doesNotThrow(() => resolveItem(mk(alias), '沒有這個東西'))
    assert.match((resolveItem(mk(alias), '沒有這個東西') as any).error, /找不到材料/)
  }
  assert.deepEqual(aliasTexts(mk('single')[0]!), ['single'])
  assert.deepEqual(aliasTexts(mk(null)[0]!), [])
  assert.deepEqual(aliasTexts(mk({ zh: ['狗粮'] })[0]!), ['狗粮'])
})

test('box_find_substitute：真實 items 形狀（語言物件 alias）能命中；找不到回正常錯誤不拋例外', async () => {
  const items = [{ itemId: '2001', name: '基础作战记录', name_i18n: { zh: '基础作战记录' }, alias: { zh: ['基础作战记录', '狗粮', '录像带'] } }]
  const stages = [{ stageId: '1-7', code: '1-7', apCost: 6 }]
  const matrix = { matrix: [{ stageId: '1-7', itemId: '2001', times: 1000, quantity: 500, stdDev: 0.1 }] }
  const fetcher: FetchLike = async (url) => {
    if (url.includes('/items')) return resp(200, items)
    if (url.includes('/stages')) return resp(200, stages)
    return resp(200, matrix)
  }
  PENGUIN_OVERRIDES.fetch = fetcher
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const hit = (await b.call('box_find_substitute', { item: '狗粮' })).value as any
    assert.equal(hit.ok, true, JSON.stringify(hit))
    assert.equal(hit.item.itemId, '2001')
    const miss = (await b.call('box_find_substitute', { item: '不存在的材料xyz' })).value as any
    assert.equal(miss.ok, false)
    assert.equal(miss.todo, false)
    assert.match(miss.reason, /找不到材料「不存在的材料xyz」/)
  } finally {
    delete PENGUIN_OVERRIDES.fetch
    await b.dispose()
  }
})