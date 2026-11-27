/**
 * copilot 任務檔路線（maa run + 任務檔頂層 client_type）。
 *
 * 為什麼不是 `maa copilot --client-type`：實測 0.7.8 的 copilot 子命令沒有這個旗標，
 * 帶了會 `unexpected argument`；只有 `maa run` 的任務檔頂層 client_type 會讓 MaaCore
 * 載入 resource/global/<client>（台服＝txwy）。上游 e0f7cf3 也是這樣做。
 *
 * 全部注入 fetcher：測試不連網。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempDir } from './helpers.ts'
import {
  COPILOT_FETCH_OVERRIDES, prepareCopilotRun, parseCopilotJson, verifyPinnedCopilot, sha256Hex,
  type CopilotFetchLike,
} from '../src/ark-maa/copilot.ts'

const SERIAL = '127.0.0.1:16384'
const PROFILE = 'default'
const DOC = { stage_name: '1-7', actions: [{ type: 'Deploy', name: '阿米婭', location: [1, 1], direction: 'Right' }] }

interface FakeResp { status: number; body: unknown }
function fakeFetch(responses: Record<string, FakeResp>): { fetcher: CopilotFetchLike; urls: string[] } {
  const urls: string[] = []
  const fetcher: CopilotFetchLike = async (url) => {
    urls.push(url)
    const hit = Object.entries(responses).find(([frag]) => url.includes(frag))?.[1]
    if (!hit) throw new Error(`測試沒有預期這個網址：${url}`)
    return { status: hit.status, text: async () => (typeof hit.body === 'string' ? hit.body : JSON.stringify(hit.body)) }
  }
  return { fetcher, urls }
}

function ok(copilotContent: unknown, status = 200): FakeResp {
  return { status, body: { status_code: 200, data: { id: 31061, content: JSON.stringify(copilotContent) } } }
}

function base(dataDir: string) {
  return { dataDir, clientType: 'Txwy' as const, address: SERIAL, profile: PROFILE }
}

test('copilot 任務檔：prts://<id> 會抓作業站、釘成本地副本、任務檔頂層寫 client_type', async () => {
  const dir = makeTempDir('ark-copilot-')
  const { fetcher, urls } = fakeFetch({ '/copilot/get/31061': ok(DOC) })
  const plan = await prepareCopilotRun({ ...base(dir), input: 'prts://31061', formation: true, loopTimes: 3 }, { fetcher })
  assert.equal(plan.ok, true, JSON.stringify(plan))
  const p = plan as Extract<typeof plan, { ok: true }>

  assert.deepEqual(urls, ['https://prts.maa.plus/copilot/get/31061'])
  assert.equal(p.source, 'prts')
  assert.equal(p.deprecated_format, undefined)
  assert.equal(p.stage_name, '1-7')
  assert.equal(p.client_type, 'Txwy')

  // argv 是 maa run <任務檔不含副檔名>
  assert.equal(p.argv[0], 'run')
  assert.match(p.argv[1]!, /maa-tasks[\\/]copilot-[0-9a-f]{16}-Txwy$/)
  assert.deepEqual(p.argv.slice(2), ['-a', SERIAL, '-p', PROFILE])

  // 任務檔：頂層 client_type + 單一 Copilot 任務、引用釘住的副本、不吃理智藥
  const task = JSON.parse(readFileSync(p.task_file, 'utf8'))
  assert.equal(task.client_type, 'Txwy')
  assert.equal(task.startup, false)
  assert.equal(task.closedown, false)
  assert.equal(task.tasks.length, 1)
  assert.equal(task.tasks[0].type, 'Copilot')
  assert.equal(task.tasks[0].params.filename, p.pinned_path)
  assert.equal(task.tasks[0].params.formation, true)
  assert.equal(task.tasks[0].params.loop_times, 3)
  assert.equal(task.tasks[0].params.use_sanity_potion, false)

  // 副本按內容定址，雜湊與內容都對得上
  assert.equal(p.pinned_path, join(dir, 'copilot', `${p.sha256}.json`))
  const pinnedBuf = readFileSync(p.pinned_path)
  assert.equal(sha256Hex(pinnedBuf), p.sha256)
  assert.deepEqual(JSON.parse(pinnedBuf.toString('utf8')), DOC)
  verifyPinnedCopilot(p.pinned_path, p.sha256)
})

test('copilot 任務檔：純數字 id 與舊 maa:// 都走作業站；maa:// 標 deprecated_format', async () => {
  const dir = makeTempDir('ark-copilot-')
  const { fetcher, urls } = fakeFetch({ '/copilot/get/31061': ok(DOC) })
  const digits = await prepareCopilotRun({ ...base(dir), input: '31061' }, { fetcher })
  assert.equal(digits.ok, true)
  assert.equal((digits as any).source, 'prts')

  const old = await prepareCopilotRun({ ...base(dir), input: 'maa://31061' }, { fetcher })
  assert.equal(old.ok, true)
  assert.equal((old as any).source, 'maa_deprecated')
  assert.equal((old as any).deprecated_format, true)
  assert.equal(urls.length, 2)
})

test('copilot 任務檔：本機 .json 路徑與 JSON 字串不連網', async () => {
  const dir = makeTempDir('ark-copilot-')
  const { fetcher, urls } = fakeFetch({})
  const filePlan = await prepareCopilotRun({ ...base(dir), input: join(dir, 'mine.json') }, { fetcher })
  // 檔案不存在 → 明確拒絕（而不是丟例外）
  assert.equal(filePlan.ok, false)
  assert.match((filePlan as any).error, /找不到作業檔/)

  const abs = join(dir, 'mine.json')
  writeFileSync(abs, JSON.stringify(DOC))
  const fromFile = await prepareCopilotRun({ ...base(dir), input: abs }, { fetcher })
  assert.equal(fromFile.ok, true)
  assert.equal((fromFile as any).source, 'file')

  const fromJson = await prepareCopilotRun({ ...base(dir), input: JSON.stringify(DOC) }, { fetcher })
  assert.equal(fromJson.ok, true)
  assert.equal((fromJson as any).source, 'json')
  assert.equal(urls.length, 0, '本機檔案／JSON 不該連網')
})

test('copilot 任務檔：作業集、SSS 作業、外部 scheme、非絕對路徑都明確拒絕', async () => {
  const dir = makeTempDir('ark-copilot-')
  const { fetcher, urls } = fakeFetch({ '/copilot/get/31061': ok({ stage_name: '保全自走机械搏斗场', type: 'SSS', actions: [] }) })

  const set = await prepareCopilotRun({ ...base(dir), input: 'prts://s31061' }, { fetcher })
  assert.equal(set.ok, false)
  assert.match((set as any).error, /作業集/)

  const sss = await prepareCopilotRun({ ...base(dir), input: 'prts://31061' }, { fetcher })
  assert.equal(sss.ok, false)
  assert.match((sss as any).error, /不支援的作業類型：SSS/)

  const http = await prepareCopilotRun({ ...base(dir), input: 'https://evil.example.com/x.json' }, { fetcher })
  assert.equal(http.ok, false)

  const rel = await prepareCopilotRun({ ...base(dir), input: 'relative/copilot.json' }, { fetcher })
  assert.equal(rel.ok, false)
  assert.match((rel as any).error, /絕對路徑/)

  assert.equal(urls.length, 1, '只有 SSS 那次真的抓了作業站')
})

test('copilot 任務檔：作業站掛掉／風控／格式壞掉都回 ok:false，不丟例外', async () => {
  const dir = makeTempDir('ark-copilot-')
  const cases: [string, FakeResp, RegExp][] = [
    ['/copilot/get/1', { status: 500, body: 'oops' }, /HTTP 500/],
    ['/copilot/get/2', { status: 200, body: { status_code: 403, message: '風控' } }, /status_code=403/],
    ['/copilot/get/3', { status: 200, body: { status_code: 200, data: {} } }, /沒有回傳 content/],
    ['/copilot/get/4', { status: 200, body: { status_code: 200, data: { content: 'not json' } } }, /不是有效的 JSON/],
  ]
  const fetcher: CopilotFetchLike = async (url) => {
    const hit = cases.find(([frag]) => url.includes(frag))![1]
    return { status: hit.status, text: async () => (typeof hit.body === 'string' ? hit.body : JSON.stringify(hit.body)) }
  }
  for (const row of [
    { id: '1', want: /HTTP 500/ },
    { id: '2', want: /status_code=403/ },
    { id: '3', want: /沒有回傳 content/ },
    { id: '4', want: /不是有效的 JSON/ },
  ]) {
    const r = await prepareCopilotRun({ ...base(dir), input: `prts://${row.id}` }, { fetcher })
    assert.equal(r.ok, false, `id=${row.id} 應失敗`)
    assert.match((r as any).error, row.want, `id=${row.id}`)
  }
})

test('copilot 任務檔：釘住後被換掉 → verifyPinnedCopilot 要抓出來', async () => {
  const dir = makeTempDir('ark-copilot-')
  const { fetcher } = fakeFetch({ '/copilot/get/31061': ok(DOC) })
  const plan = await prepareCopilotRun({ ...base(dir), input: 'prts://31061' }, { fetcher })
  assert.equal(plan.ok, true)
  const p = plan as any
  writeFileSync(p.pinned_path, JSON.stringify({ stage_name: '1-7', actions: [{ type: 'SpeedUp' }] }))
  assert.throws(() => verifyPinnedCopilot(p.pinned_path, p.sha256), /雜湊不符/)
})

test('copilot 任務檔：參數邊界與 parseCopilotJson 結構檢查', async () => {
  const dir = makeTempDir('ark-copilot-')
  const { fetcher } = fakeFetch({})
  for (const loopTimes of [0, 100, 1.5]) {
    const r = await prepareCopilotRun({ ...base(dir), input: JSON.stringify(DOC), loopTimes }, { fetcher })
    assert.equal(r.ok, false, `loopTimes=${loopTimes} 應拒絕`)
  }
  const badClient = await prepareCopilotRun({ ...base(dir), input: JSON.stringify(DOC), clientType: 'Nope' as any }, { fetcher })
  assert.equal(badClient.ok, false)
  assert.match((badClient as any).error, /client_type/)

  // 結構檢查：缺 actions／actions 為空／stage_name 不合法
  for (const bad of [
    { stage_name: '1-7' },
    { stage_name: '1-7', actions: [] },
    { stage_name: '1-7', actions: ['x'] },
    { stage_name: 'bad stage!', actions: [{ type: 'SpeedUp' }] },
    { stage_name: '1-7', actions: [{ type: 'SpeedUp' }], type: 'SSS' },
  ]) {
    assert.throws(() => parseCopilotJson(Buffer.from(JSON.stringify(bad))), `應拒絕：${JSON.stringify(bad)}`)
  }
})
