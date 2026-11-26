/**
 * L3：guide_fetch_bili（B 站影片簡介＋置頂評論 → 作業碼候選）。
 * 全部注入 GUIDE_FETCH_OVERRIDES.fetch，測試不打真網路。
 * 實測事實（UA 差異、風控碼）見 docs/bilibili-l3-probe.md。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot } from './helpers.ts'
import {
  BILI_BROWSER_UA, GUIDE_FETCH_OVERRIDES, extractCodes, fetchBiliGuides, parseVideoInput,
  type BiliFetchLike, type BiliFetchResponse,
} from '../src/ark-guide/bili.ts'

const BV = 'BV1Ac411U7d4'
const AID = 31061

function resp(status: number, body: unknown): BiliFetchResponse {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return { status, text: async () => text }
}
const view = (desc: string) => resp(200, { code: 0, data: { bvid: BV, aid: AID, title: '測試影片', owner: { name: 'UP主' }, pubdate: 1700000000, desc } })
const reply = (messages: string[]) => resp(200, { code: 0, data: { top_replies: messages.map((m, i) => ({ member: { top: true, uname: `u${i}` }, content: { message: m } })) } })

function mockFetcher(handlers: { view?: BiliFetchResponse; reply?: BiliFetchResponse }) {
  const calls: { url: string; headers: Record<string, string> }[] = []
  const fn: BiliFetchLike = async (url, init) => {
    calls.push({ url, headers: { ...init.headers } })
    if (url.includes('/x/web-interface/view')) return handlers.view ?? view('')
    if (url.includes('/x/v2/reply/main')) return handlers.reply ?? reply([])
    return resp(404, {})
  }
  return { fn, calls }
}

test('L3：desc 有 maa://31061 → source=desc；view 不自訂 UA、reply 要瀏覽器 UA', async () => {
  const m = mockFetcher({ view: view('作業代碼：maa://31061'), reply: reply([]) })
  const r = await fetchBiliGuides(BV, { fetcher: m.fn })
  assert.equal(r.ok, true)
  assert.deepEqual(r.codes, [{ code: 'maa://31061', source: 'desc', author: null }])
  assert.equal(r.video?.bvid, BV)
  assert.equal(r.video?.aid, AID)
  assert.equal(r.fetches.length, 2)
  assert.ok(r.fetches.every(f => f.ok))

  const viewCall = m.calls.find(c => c.url.includes('/x/web-interface/view'))!
  const replyCall = m.calls.find(c => c.url.includes('/x/v2/reply/main'))!
  assert.equal(viewCall.headers['user-agent'], undefined, 'view 端點不可自訂 UA（自訂會 412）')
  assert.equal(replyCall.headers['user-agent'], BILI_BROWSER_UA, 'reply 端點要瀏覽器 UA（預設會 -352）')
  assert.ok(viewCall.url.startsWith('https://api.bilibili.com/'))
})

test('L3：desc 沒碼、置頂評論有碼 → source=top_comment（含作者）', async () => {
  const m = mockFetcher({ view: view('今天的作戰紀錄'), reply: reply(['作業：prts://31061s']) })
  const r = await fetchBiliGuides(`https://www.bilibili.com/video/${BV}`, { fetcher: m.fn })
  assert.equal(r.ok, true)
  assert.deepEqual(r.codes, [{ code: 'prts://31061s', source: 'top_comment', author: 'u0' }])
})

test('L3：desc 與置頂同一個碼 → 去重（保留 desc）', async () => {
  const m = mockFetcher({ view: view('maa://31061'), reply: reply(['maa://31061']) })
  const r = await fetchBiliGuides(BV, { fetcher: m.fn })
  assert.equal(r.codes.length, 1)
  assert.deepEqual(r.codes[0], { code: 'maa://31061', source: 'desc', author: null })
})

test('L3：HTTP 412 → ok:false + risk_control（view 或 reply）', async () => {
  const view412 = await fetchBiliGuides(BV, { fetcher: mockFetcher({ view: resp(412, {}) }).fn })
  assert.equal(view412.ok, false)
  assert.equal(view412.risk_control?.endpoint, 'view')
  assert.equal(view412.risk_control?.status, 412)
  assert.match(view412.hint!, /稍後重試|貼/)

  const reply412 = await fetchBiliGuides(BV, { fetcher: mockFetcher({ view: view('maa://31061'), reply: resp(412, {}) }).fn })
  assert.equal(reply412.ok, false)
  assert.equal(reply412.risk_control?.endpoint, 'reply')
  assert.deepEqual(reply412.codes.map(c => c.code), ['maa://31061'], '風控前抽到的碼仍保留')
})

test('L3：code -352 / 12002 → ok:false + risk_control.code', async () => {
  for (const code of [-352, 12002]) {
    const r = await fetchBiliGuides(BV, { fetcher: mockFetcher({ view: resp(200, { code, message: 'risk' }) }).fn })
    assert.equal(r.ok, false, String(code))
    assert.equal(r.risk_control?.code, code)
    assert.equal(r.risk_control?.endpoint, 'view')
  }
})

test('L3：非 bilibili 主機／未知輸入 → 明確拒絕，一次 fetch 都不發', async () => {
  for (const input of [`https://evil.example.com/video/${BV}`, 'hello-world', 'ftp://www.bilibili.com/video/x']) {
    const m = mockFetcher({})
    const r = await fetchBiliGuides(input, { fetcher: m.fn })
    assert.equal(r.ok, false, input)
    assert.equal(m.calls.length, 0, `${input} 不得發出請求`)
    assert.ok(r.reason)
  }
  assert.match((parseVideoInput('https://evil.example.com/x') as any).error, /不接受這個主機/)
})

test('L3：中文標點緊貼的碼要斷乾淨；無碼回 ok:true/codes:[]/hint', async () => {
  const m = mockFetcher({ view: view('作業代碼：maa://31061。'), reply: reply([]) })
  const r = await fetchBiliGuides(BV, { fetcher: m.fn })
  assert.deepEqual(r.codes.map(c => c.code), ['maa://31061'])

  const none = await fetchBiliGuides(BV, { fetcher: mockFetcher({ view: view('沒有作業碼'), reply: reply([]) }).fn })
  assert.equal(none.ok, true)
  assert.deepEqual(none.codes, [])
  assert.match(none.hint!, /只掃了影片簡介與置頂評論/)

  assert.deepEqual(extractCodes('（maa://31061）', 'desc', null), [{ code: 'maa://31061', source: 'desc', author: null }])
})

test('L3 工具：未武裝可用（tier=query）、走同一套解析與風控', async () => {
  const m = mockFetcher({ view: view('maa://31061'), reply: reply(['prts://777']) })
  GUIDE_FETCH_OVERRIDES.fetch = m.fn
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const r = await b.call('guide_fetch_bili', { video: BV })
    assert.equal(r.isError, false)
    const v = r.value as any
    assert.equal(v.ok, true)
    assert.deepEqual(v.codes.map((c: any) => c.code), ['maa://31061', 'prts://777'])
    assert.equal(b.ctx.ark.toolDeclarations.get('guide_fetch_bili')!.tier, 'query')

    const bad = await b.call('guide_fetch_bili', { video: 'https://evil.example.com/x' })
    assert.equal((bad.value as any).ok, false)
    assert.equal(m.calls.length, 2, '被拒絕的輸入不得再發請求')
  } finally {
    delete GUIDE_FETCH_OVERRIDES.fetch
    await b.dispose()
  }
})
