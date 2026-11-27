/**
 * 作業（Copilot）執行規劃：只產生 argv 與本機任務檔，不啟動 MAA、不操作遊戲。
 *
 * 為什麼不能直接用 `maa copilot --client-type`（2026-11-26 實測 + 上游 e0f7cf3 同結論）：
 *   - `maa copilot --help` **沒有** `--client-type` 旗標，帶了會 `unexpected argument`。
 *   - `maa run` 的任務檔頂層可以寫 `client_type`，MaaCore 才會載 `resource/global/<client>`，
 *     台服（txwy）才認得出畫面。
 *
 * 因此流程是：
 *   prts://<id>（或純數字）→ 抓 prts.maa.plus `/copilot/get/<id>` 的 `data.content`
 *   maa://<id>（舊格式，標 deprecated）→ 同上
 *   .json 本機路徑／JSON 字串 → 直接讀
 *   → 驗結構（只接受一般作業 type=Copilot）→ 以 SHA-256 釘成本地副本
 *   → 寫 maa run 任務檔（頂層 client_type）→ argv = `run <任務檔不含副檔名> -a … -p …`
 *
 * 紅線：作業只當資料，不執行內容；任務檔只引用釘住的副本；執行前可再 verifyPinned 核對。
 * 測試不得真連網：注入 `COPILOT_FETCH_OVERRIDES.fetch`。
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { CLIENT_TYPES, type MaaClientType } from './execute.ts'

export const COPILOT_GET_BASE = 'https://prts.maa.plus/copilot/get'
export const COPILOT_TIMEOUT_MS = 8000
const MAX_BYTES = 2 * 1024 * 1024
const SUPPORTED_TYPES = new Set(['Copilot'])

export interface CopilotFetchResponse { status: number; text(): Promise<string> }
export type CopilotFetchLike = (url: string, init: { signal: AbortSignal; redirect?: 'error' | 'manual' }) => Promise<CopilotFetchResponse>
export const COPILOT_FETCH_OVERRIDES: { fetch?: CopilotFetchLike } = {}

export interface CopilotRunRequest {
  /** prts://<id>、純數字 id、maa://<id>（舊）、本機 .json 絕對路徑、或 JSON 字串。 */
  input: string
  /** ark-dsh 資料目錄（絕對路徑）：釘住的作業與任務檔都寫在這裡。 */
  dataDir: string
  clientType: MaaClientType
  address: string
  profile: string
  formation?: boolean
  loopTimes?: number
}

export interface CopilotRunPlan {
  ok: true
  argv: string[]
  client_type: MaaClientType
  sha256: string
  stage_name: string
  pinned_path: string
  task_file: string
  source: 'prts' | 'maa_deprecated' | 'file' | 'json'
  deprecated_format?: boolean
  fetched?: { url: string; status: number }
}

export type CopilotRunResult = CopilotRunPlan | { ok: false; error: string; hint: string }

export function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

/** 純程式碼：檢查作業格式，回傳關卡名。只接受一般作業（type=Copilot／未標 type）。 */
export function parseCopilotJson(buf: Buffer): { stage_name: string } {
  let doc: unknown
  try {
    doc = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('作業不是有效的 JSON')
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('作業頂層必須是物件')
  const d = doc as Record<string, unknown>
  const type = typeof d.type === 'string' ? d.type : 'Copilot'
  if (!SUPPORTED_TYPES.has(type)) {
    throw new Error(`不支援的作業類型：${type}（保全派駐/悖論模擬要走 sss-copilot／paradox-copilot，本工具只跑一般作業）`)
  }
  if (typeof d.stage_name !== 'string' || !/^[\p{L}\p{N}_#-]{1,64}$/u.test(d.stage_name)) throw new Error('作業缺少有效的 stage_name')
  if (!Array.isArray(d.actions) || d.actions.length === 0) throw new Error('作業缺少有效的 actions（一般作業必須有動作）')
  if (!d.actions.every(a => a && typeof a === 'object' && !Array.isArray(a))) throw new Error('作業的 actions 必須都是物件')
  for (const key of ['opers', 'groups'] as const) {
    if (d[key] !== undefined && !Array.isArray(d[key])) throw new Error(`作業的 ${key} 必須是陣列`)
  }
  return { stage_name: d.stage_name }
}

/** 執行前再核對一次釘住的副本（避免預覽後被換掉）。 */
export function verifyPinnedCopilot(pinnedPath: string, expected: string): void {
  const st = statSync(pinnedPath)
  if (!st.isFile()) throw new Error('釘住的作業不是檔案')
  const buf = readFileSync(pinnedPath)
  const actual = sha256Hex(buf)
  if (actual !== expected) throw new Error(`作業雜湊不符（預期 ${expected.slice(0, 12)}…，實際 ${actual.slice(0, 12)}…）`)
  parseCopilotJson(buf)
}

function writeAtomic(path: string, data: Buffer | string): void {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, data)
  renameSync(tmp, path)
}

interface Resolved { buf: Buffer; source: CopilotRunPlan['source']; deprecated: boolean; fetched?: { url: string; status: number } }

async function downloadCopilot(id: number, fetcher: CopilotFetchLike, timeoutMs: number): Promise<{ buf: Buffer; url: string; status: number }> {
  const url = `${COPILOT_GET_BASE}/${id}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetcher(url, { signal: controller.signal, redirect: 'error' })
    const text = await res.text()
    if (res.status !== 200) throw new Error(`作業站回應 HTTP ${res.status}（${url}）`)
    let json: any
    try { json = JSON.parse(text) } catch { throw new Error('作業站回應不是 JSON') }
    if (json?.status_code !== 200 || !json?.data) throw new Error(`作業站回 status_code=${String(json?.status_code)}${json?.message ? `（${json.message}）` : ''}`)
    const content = json.data.content
    if (typeof content !== 'string' || !content.trim()) throw new Error('作業站沒有回傳 content')
    return { buf: Buffer.from(content, 'utf8'), url, status: res.status }
  } finally {
    clearTimeout(timer)
  }
}

async function resolveInput(input: string, fetcher: CopilotFetchLike, timeoutMs: number): Promise<Resolved | { error: string; hint: string }> {
  const raw = String(input ?? '').trim()
  if (!raw) return { error: 'copilot 需要作業 id、prts://<id>、JSON 或本機 .json 路徑', hint: '參數：{ copilot: "31061" } 或 { copilot: "prts://31061" }' }

  if (/^\d+$/.test(raw)) {
    const got = await downloadCopilot(Number(raw), fetcher, timeoutMs)
    return { buf: got.buf, source: 'prts', deprecated: false, fetched: { url: got.url, status: got.status } }
  }
  const mPrts = /^prts:\/\/(\d+)$/.exec(raw)
  if (mPrts) {
    const got = await downloadCopilot(Number(mPrts[1]!), fetcher, timeoutMs)
    return { buf: got.buf, source: 'prts', deprecated: false, fetched: { url: got.url, status: got.status } }
  }
  if (/^prts:\/\/s\d+$/.test(raw)) {
    return { error: `作業集（${raw}）暫不支援：maa run 的 Copilot 任務一次只吃單一作業`, hint: '請換成單一作業的 prts://<id>，或到作業站挑一筆單作業' }
  }
  if (/^maa:\/\/\d+s?$/.test(raw)) {
    if (/^maa:\/\/\d+s$/.test(raw)) {
      return { error: `作業集（${raw}）暫不支援`, hint: '請換成單一作業的 prts://<id>' }
    }
    const id = Number(raw.slice('maa://'.length))
    const got = await downloadCopilot(id, fetcher, timeoutMs)
    return { buf: got.buf, source: 'maa_deprecated', deprecated: true, fetched: { url: got.url, status: got.status } }
  }
  if (raw.startsWith('{')) {
    return { buf: Buffer.from(raw, 'utf8'), source: 'json', deprecated: false }
  }
  if (/\.json$/i.test(raw)) {
    if (!isAbsolute(raw)) return { error: `作業路徑必須是絕對路徑：${raw}`, hint: '先下載作業檔，再用絕對路徑指定' }
    const st = statSync(raw, { throwIfNoEntry: false })
    if (!st || !st.isFile()) return { error: `找不到作業檔：${raw}`, hint: '確認路徑存在且是 .json 檔' }
    if (st.size > MAX_BYTES) return { error: `作業檔過大（>${MAX_BYTES} bytes）`, hint: '一般作業不該這麼大' }
    return { buf: readFileSync(raw), source: 'file', deprecated: false }
  }
  return { error: `copilot 格式不合法：${raw}`, hint: '接受 prts://<id>、純數字 id、舊格式 maa://<id>、JSON 字串、或本機 .json 絕對路徑' }
}

/**
 * 準備一次 copilot 執行：解析輸入 → 驗結構 → 釘成本地副本 → 寫 maa run 任務檔 → 回 argv。
 * 不啟動 MAA。資料目錄下會產生 copilot/<sha256>.json 與 maa-tasks/<…>.json。
 */
export async function prepareCopilotRun(req: CopilotRunRequest, opts: { fetcher?: CopilotFetchLike; timeoutMs?: number } = {}): Promise<CopilotRunResult> {
  const fetcher = opts.fetcher ?? COPILOT_FETCH_OVERRIDES.fetch ?? ((url, init) => fetch(url, init) as unknown as Promise<CopilotFetchResponse>)
  const timeoutMs = Math.max(1000, Math.min(30_000, Math.trunc(opts.timeoutMs ?? COPILOT_TIMEOUT_MS)))

  if (!(CLIENT_TYPES as readonly string[]).includes(req.clientType)) {
    return { ok: false, error: `無效的 client_type：${String(req.clientType)}`, hint: `可用：${CLIENT_TYPES.join(' / ')}` }
  }
  if (!req.address || /^-|[\s\0]/.test(req.address)) return { ok: false, error: '無效的 ADB 序號', hint: 'address 由 device.fightAddress() 取得' }
  if (!req.dataDir || !isAbsolute(req.dataDir)) return { ok: false, error: '資料目錄必須是絕對路徑', hint: 'ark-core 的 dataDir' }
  if (!req.profile || /^-|[\s\0]/.test(req.profile)) return { ok: false, error: '無效的 profile 名稱', hint: '用 ark-maa config 的 profile' }
  const loopTimes = req.loopTimes ?? 1
  if (!Number.isSafeInteger(loopTimes) || loopTimes < 1 || loopTimes > 99) return { ok: false, error: 'loop_times 必須是 1~99 的整數', hint: '一次跑幾遍作業' }

  let resolved: Resolved
  try {
    const r = await resolveInput(req.input, fetcher, timeoutMs)
    if ('error' in r) return { ok: false, error: r.error, hint: r.hint }
    resolved = r
  } catch (e) {
    return { ok: false, error: `取得作業失敗：${(e as Error).message}`, hint: '作業站連不上或被限制時，先把作業 JSON 下載到本機再用絕對路徑指定' }
  }

  let stageName: string
  try {
    stageName = parseCopilotJson(resolved.buf).stage_name
  } catch (e) {
    return { ok: false, error: (e as Error).message, hint: '一般作業需要 stage_name 與非空 actions；保全派駐/悖論模擬請用對應的 sss/paradox copilot' }
  }

  const digest = sha256Hex(resolved.buf)
  const pinDir = join(req.dataDir, 'copilot')
  const taskDir = join(req.dataDir, 'maa-tasks')
  mkdirSync(pinDir, { recursive: true })
  mkdirSync(taskDir, { recursive: true })
  const pinned = join(pinDir, `${digest}.json`)
  writeAtomic(pinned, resolved.buf)
  verifyPinnedCopilot(pinned, digest)

  const task = {
    client_type: req.clientType,
    startup: false,
    closedown: false,
    tasks: [{
      type: 'Copilot',
      params: {
        filename: pinned,
        formation: req.formation ?? false,
        loop_times: loopTimes,
        use_sanity_potion: false,
      },
    }],
  }
  // maa run 會替路徑補副檔名，所以檔名本身不能帶點號；argv 傳不含副檔名的路徑。
  const taskBase = join(taskDir, `copilot-${digest.slice(0, 16)}-${req.clientType}`)
  writeAtomic(`${taskBase}.json`, JSON.stringify(task, null, 2))

  return {
    ok: true,
    argv: ['run', taskBase, '-a', req.address, '-p', req.profile],
    client_type: req.clientType,
    sha256: digest,
    stage_name: stageName,
    pinned_path: pinned,
    task_file: `${taskBase}.json`,
    source: resolved.source,
    ...(resolved.deprecated ? { deprecated_format: true } : {}),
    ...(resolved.fetched ? { fetched: resolved.fetched } : {}),
  }
}
