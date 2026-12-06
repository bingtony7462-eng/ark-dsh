/**
 * L2 遠端作業檢索測試。全部用注入 fetcher，**不打真網路**。
 * 真實端點行為已由 scripts/probe-copilot-*.mjs 實測，紀錄在 docs/copilot-search-probe.md。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { boot } from './helpers.ts'
import { REMOTE_OVERRIDES, searchRemoteGuides, type FetchLike, type FetchLikeResponse } from '../src/ark-guide/remote.ts'

function resp(status: number, body: unknown): FetchLikeResponse {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return { ok: status >= 200 && status < 300, status, text: async () => text }
}

function item(id: number, stageName: string, title: string, opers: string[] = ['阿米婭'], actions = 2) {
  return {
    id,
    type: 'PRTS',
    upload_time: '2026-11-24T12:00:00',
    uploader: 'tester',
    views: 10,
    content: JSON.stringify({ version: 3, minimum_required: 'v6.0.0', doc: { title }, stage_name: stageName, opers: opers.map(name => ({ name })), actions: Array.from({ length: actions }, () => ({ type: 'SpeedUp' })) }),
  }
}

function page(items: unknown[], opts: { page?: number; total?: number; hasNext?: boolean } = {}) {
  return { status_code: 200, data: { has_next: opts.hasNext ?? true, page: opts.page ?? 1, total: opts.total ?? 100, data: items } }
}

const fetcherOf = (handler: (url: string, call: number) => FetchLikeResponse | Promise<FetchLikeResponse>) => {
  const urls: string[] = []
  const fn: FetchLike = async (url) => { urls.push(url); return handler(url, urls.length) }
  return { fn, urls }
}

test('遠端檢索：分頁掃描 + 客戶端 stage 過濾（請求只帶 page/limit）', async () => {
  const fake = fetcherOf((url) => {
    if (url.includes('page=1')) return resp(200, page([item(1, '1-7', '低配'), item(2, 'CE-5', '錢本')], { total: 2 }))
    return resp(200, page([item(3, '1-7', '另一份')], { page: 2, total: 2, hasNext: false }))
  })
  const r = await searchRemoteGuides({ stage: '1-7', limit: 5, maxPages: 3, pageSize: 2, fetcher: fake.fn })
  assert.equal(r.ok, true)
  assert.equal(r.matches.length, 2)
  assert.deepEqual(r.matches.map(m => m.id), [1, 3])
  assert.equal(r.matches[0]!.title, '低配')
  assert.equal(r.scanned.pages, 2)
  assert.equal(r.total_available, 2)
  assert.match(r.note!, /沒有關卡篩選/)
  assert.ok(fake.urls.every(u => !/stage=|keyword=|level=/.test(u)), '請求不得帶被站方忽略的篩選參數')
  assert.ok(fake.urls.every(u => u.includes('/copilot/query?page=')))
})

test('遠端檢索：逾時要回 ok:false / todo:true 並講明逾時', async () => {
  const fake: FetchLike = async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e }
  const r = await searchRemoteGuides({ stage: '1-7', fetcher: fake })
  assert.equal(r.ok, false)
  assert.equal(r.todo, true)
  assert.match(r.reason!, /逾時/)
})

test('遠端檢索：4xx/5xx 要回明確錯誤，不吞掉', async () => {
  const fake: FetchLike = async () => resp(401, { status_code: 401, message: 'Full authentication is required' })
  const r = await searchRemoteGuides({ stage: '1-7', fetcher: fake })
  assert.equal(r.ok, false)
  assert.equal(r.todo, true)
  assert.match(r.reason!, /HTTP 401/)
})

test('遠端檢索：壞 JSON 要回明確錯誤', async () => {
  const fake: FetchLike = async () => resp(200, '<html>not json</html>')
  const r = await searchRemoteGuides({ stage: '1-7', fetcher: fake })
  assert.equal(r.ok, false)
  assert.equal(r.todo, true)
  assert.match(r.reason!, /不是 JSON/)
})

test('遠端檢索：掃不到命中時回 ok:true / matches:[] 並說明只掃了多少', async () => {
  const fake: FetchLike = async () => resp(200, page([item(1, 'CE-5', '錢本')], { hasNext: false, total: 1 }))
  const r = await searchRemoteGuides({ stage: '1-7', fetcher: fake })
  assert.equal(r.ok, true)
  assert.deepEqual(r.matches, [])
  assert.equal(r.scanned.pages, 1)
  assert.match(r.note!, /只掃了最近 1 頁/)
})

test('L2 工具：未武裝可呼叫、查詢結果寫入本地快取，第二次命中快取不再發請求', async () => {
  const fake = fetcherOf(() => resp(200, page([item(11, '1-7', '遠端低配', ['銀灰'], 3)], { hasNext: false, total: 1 })))
  REMOTE_OVERRIDES.fetch = fake.fn
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const first = await b.call('guide_search_remote', { stage: '1-7' })
    assert.equal(first.isError, false)
    const v = first.value as any
    assert.equal(v.ok, true)
    assert.equal(v.cached, false)
    assert.equal(v.matches.length, 1)
    assert.equal(v.matches[0].stage_name, '1-7')
    assert.equal(fake.urls.length, 1)
    assert.equal(v.cache.written, true)

    const files = readdirSync(join(b.dataDir, 'guides')).filter(n => n.startsWith('remote-'))
    assert.equal(files.length, 1)

    const second = await b.call('guide_search_remote', { stage: '1-7' })
    const v2 = second.value as any
    assert.equal(v2.cached, true)
    assert.equal(fake.urls.length, 1, '快取有效期內不得再發請求')

    // 快取檔可被本地 guide_search 讀到（離線檢索）
    const local = (await b.call('guide_search', { stage: '1-7' })).value as any
    assert.equal(local.ok, true)
    assert.equal(local.count, 1)
    assert.equal(local.results[0].title, '遠端低配')
  } finally {
    delete REMOTE_OVERRIDES.fetch
    await b.dispose()
  }
})

test('L2 工具：cache=false 會重抓、且不會堆出第二個快取檔', async () => {
  const fake = fetcherOf(() => resp(200, page([item(12, '1-7', 'x')], { hasNext: false })))
  REMOTE_OVERRIDES.fetch = fake.fn
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    assert.equal((await b.call('guide_search_remote', { stage: '1-7', cache: false })).isError, false)
    assert.equal((await b.call('guide_search_remote', { stage: '1-7', cache: false })).isError, false)
    assert.equal(fake.urls.length, 2, 'cache=false 每次都重抓')
    const cacheDir = join(b.dataDir, 'guides')
    assert.equal(existsSync(cacheDir) ? readdirSync(cacheDir).filter(n => n.startsWith('remote-')).length : 0, 0, 'cache=false 不寫檔')
  } finally {
    delete REMOTE_OVERRIDES.fetch
    await b.dispose()
  }
})

test('L2 工具：失敗時回 ok:false / todo:true 且不寫快取', async () => {
  const fake: FetchLike = async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e }
  REMOTE_OVERRIDES.fetch = fake
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const r = await b.call('guide_search_remote', { stage: '1-7' })
    assert.equal(r.isError, false)
    const v = r.value as any
    assert.equal(v.ok, false)
    assert.equal(v.todo, true)
    assert.match(v.reason, /逾時/)
    assert.equal(v.cache.written, false)
    assert.equal(existsSync(join(b.dataDir, 'guides')) ? readdirSync(join(b.dataDir, 'guides')).length : 0, 0)
  } finally {
    delete REMOTE_OVERRIDES.fetch
    await b.dispose()
  }
})

test('L2 工具：tier=query、未武裝可呼叫、參數型別錯誤被 schema 擋下', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    assert.deepEqual(b.ctx.ark.toolDeclarations.get('guide_search_remote') && { name: b.ctx.ark.toolDeclarations.get('guide_search_remote')!.name, tier: b.ctx.ark.toolDeclarations.get('guide_search_remote')!.tier }, { name: 'guide_search_remote', tier: 'query' })
    const bad = await b.call('guide_search_remote', { stage: 7 })
    assert.equal(bad.isError, true)
    assert.match(bad.isError ? bad.error.message : '', /invalid arguments/i)
    const noStage = await b.call('guide_search_remote', {})
    assert.equal(noStage.isError, false)
    assert.equal((noStage.value as any).ok, false)
    assert.match((noStage.value as any).reason, /請給 stage.*level_keyword/)
  } finally {
    await b.dispose()
  }
})

test('level_keyword 直通：伺服器端篩選、預設一頁抓完，不再掃多頁', async () => {
  const fake = fetcherOf(() => resp(200, page([
    item(21, 'easy_13-19', '簡單'), item(22, 'easy_13-19', '更簡單'),
  ], { total: 2, hasNext: false })))
  const r = await searchRemoteGuides({ levelKeyword: 'easy_13-19', fetcher: fake.fn })
  assert.equal(r.ok, true)
  assert.equal(r.matches.length, 2)
  assert.equal(r.stage, '')
  assert.equal(r.level_keyword, 'easy_13-19')
  assert.equal(r.scanned.pages, 1, '有 level_keyword 時預設只抓一頁')
  assert.match(fake.urls[0]!, /level_keyword=easy_13-19/)
  assert.match(fake.urls[0]!, /limit=100/)
  assert.match(r.note!, /伺服器端篩選/)
})

test('level_keyword 可與 stage 客戶端過濾並用', async () => {
  const fake = fetcherOf(() => resp(200, page([
    item(31, 'easy_13-19', 'A'), item(32, 'other', 'B'),
  ], { total: 2, hasNext: false })))
  const r = await searchRemoteGuides({ stage: 'easy_13-19', levelKeyword: 'easy_13-19', fetcher: fake.fn })
  assert.deepEqual(r.matches.map(m => m.id), [31])
  assert.match(r.note!, /客戶端用 stage_name=easy_13-19 過濾/)
})

test('L2 工具：level_keyword 免 stage，回 2 筆並寫快取；第二次命中快取', async () => {
  const fake = fetcherOf(() => resp(200, page([
    item(41, 'easy_13-19', '一'), item(42, 'easy_13-19', '二'),
  ], { total: 2, hasNext: false })))
  REMOTE_OVERRIDES.fetch = fake.fn
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const r1 = await b.call('guide_search_remote', { level_keyword: 'easy_13-19' })
    const v1 = r1.value as any
    assert.equal(v1.ok, true)
    assert.equal(v1.matches.length, 2)
    assert.equal(v1.stage, '')
    assert.equal(v1.level_keyword, 'easy_13-19')
    assert.equal(v1.matches.every((m: any) => m.stage_name === 'easy_13-19'), true)
    assert.equal(fake.urls.length, 1)
    const r2 = await b.call('guide_search_remote', { level_keyword: 'easy_13-19' })
    assert.equal((r2.value as any).cached, true)
    assert.equal(fake.urls.length, 1)
  } finally {
    delete REMOTE_OVERRIDES.fetch
    await b.dispose()
  }
})