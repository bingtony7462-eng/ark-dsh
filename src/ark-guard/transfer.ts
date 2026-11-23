/**
 * 熔斷訊息組裝：把 TripRecord + 現場證據變成「可以直接轉述給使用者」的一句話。
 * 三個必備元素：停在哪一步、缺什麼（缺視窗／缺裝置／缺 MAA／缺設定）、是否需要人介入。
 * 只依賴呼叫方給的證據與 guard 快取；沒有證據就明說「未探測」，不猜。
 */
import type { TripRecord } from './breaker.ts'

export type MissingKind = 'window' | 'device' | 'maa' | 'settings'

export interface DeviceEvidence {
  active_backend: string | null
  connected: boolean | null
  error: string | null
}

export interface MaaEvidence { found: boolean; core_ready: boolean }

export interface GuardSnapshot {
  settings: { runtime: string; server: string }
  device: DeviceEvidence | null
  maa: MaaEvidence | null
}

const MISSING_LABEL: Record<MissingKind, string> = {
  window: '遊戲視窗',
  device: '可用的遊戲裝置（ADB / PC 端）',
  maa: 'MAA（maa-cli 或 MaaCore 未就緒）',
  settings: '設定（runtime / server 未填）',
}

const UNPROBED_LABEL: Record<MissingKind, string> = {
  window: '視窗狀態未探測',
  device: '裝置狀態未探測',
  maa: 'MAA 狀態未探測',
  settings: '設定狀態未探測',
}

const WINDOW_ERROR = /視窗|最小化|找不到標題|window/i

export interface Diagnosis {
  missing: MissingKind[]
  unprobed: MissingKind[]
  missing_labels: string[]
  unprobed_labels: string[]
}

export function diagnose(snapshot: GuardSnapshot): Diagnosis {
  const missing: MissingKind[] = []
  const unprobed: MissingKind[] = []
  if (snapshot.settings.runtime === 'unset' || snapshot.settings.server === 'unset') missing.push('settings')
  if (!snapshot.device) unprobed.push('device')
  else if (snapshot.device.active_backend === null) missing.push('device')
  else if (snapshot.device.connected === false) missing.push(snapshot.device.error && WINDOW_ERROR.test(snapshot.device.error) ? 'window' : 'device')
  else if (snapshot.device.connected === null) unprobed.push('device')
  if (!snapshot.maa) unprobed.push('maa')
  else if (!snapshot.maa.found || !snapshot.maa.core_ready) missing.push('maa')
  return {
    missing,
    unprobed,
    missing_labels: missing.map(k => MISSING_LABEL[k]),
    unprobed_labels: unprobed.map(k => UNPROBED_LABEL[k]),
  }
}

export interface TransferSummary {
  code: TripRecord['code']
  stage: string
  step: string
  reason_text: string
  missing: MissingKind[]
  unprobed: MissingKind[]
  missing_labels: string[]
  unprobed_labels: string[]
  requires_human: boolean
  human_action: string
  message: string
}

export function describeTrip(trip: TripRecord): string {
  switch (trip.code) {
    case 'stage_failure':
      return `同一關連續失敗 ${trip.consecutive ?? '?'} 次（門檻 ${trip.limit ?? '?'} 次）`
    case 'abnormal_screen':
      return `連續 ${trip.consecutive ?? '?'} 張異常畫面（門檻 ${trip.limit ?? '?'} 張${trip.last_reason ? `；最後一張：${trip.last_reason}` : ''}）`
    case 'stall':
      return `卡住 ${Math.round((trip.idle_ms ?? 0) / 1000)} 秒沒有進展（門檻 ${Math.round((trip.limit ?? 0) / 1000)} 秒）`
    case 'retry_limit':
      return `同一關已自動嘗試 ${trip.attempts ?? '?'} 次（上限 ${trip.limit ?? '?'} 次），不再自動重試`
    default:
      return '觸發熔斷'
  }
}

function humanActionFor(missing: MissingKind[], unprobed: MissingKind[]): string {
  const actions: string[] = []
  for (const k of missing) {
    if (k === 'window') actions.push('手動把遊戲視窗開好（不可最小化）')
    else if (k === 'device') actions.push('確認模擬器 / PC 端裝置已連上（看 ark_status 的 device 段）')
    else if (k === 'maa') actions.push('確認 maa-cli 與 MaaCore 已安裝就緒（maa-cli version）')
    else if (k === 'settings') actions.push('在 cordis.yml 填好 server / runtime')
  }
  if (unprobed.length) actions.push('先跑一次 ark_status 讓 guard 拿到裝置與 MAA 狀態')
  if (!actions.length) actions.push('先看一眼 ark_status 與目前畫面，確認現場後再決定要不要繼續')
  return `需要人介入：請${actions.join('；')}`
}

/** 組成可轉述的一句話：停在哪、為什麼停、缺什麼、要不要人。 */
export function buildTransfer(trip: TripRecord, snapshot: GuardSnapshot): TransferSummary {
  const diagnosis = diagnose(snapshot)
  const reason = describeTrip(trip)
  const missingText = diagnosis.missing_labels.length
    ? `缺 ${diagnosis.missing_labels.join('、')}`
    : (diagnosis.unprobed_labels.length ? `${diagnosis.unprobed_labels.join('、')}（先跑 ark_status）` : '裝置與 MAA 正常，無缺漏')
  const humanAction = humanActionFor(diagnosis.missing, diagnosis.unprobed)
  const where = trip.step ? `停在「${trip.stage}」（步驟：${trip.step}）` : `停在「${trip.stage}」`
  return {
    code: trip.code,
    stage: trip.stage,
    step: trip.step,
    reason_text: reason,
    missing: diagnosis.missing,
    unprobed: diagnosis.unprobed,
    missing_labels: diagnosis.missing_labels,
    unprobed_labels: diagnosis.unprobed_labels,
    requires_human: true,
    human_action: humanAction,
    message: `${where}：${reason}；${missingText}；${humanAction}。`,
  }
}
