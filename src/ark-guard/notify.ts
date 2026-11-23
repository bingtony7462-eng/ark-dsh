/**
 * guard 通知介面：熔斷 / 上限觸發時產生結構化事件，交給現有 notifier 介面輸出。
 * 這裡只定義介面與兩種落地（JSONL、測試用的收集器），不接 Telegram / Discord、不發任何網路請求。
 * 之後要接真的通知渠道，實作 Notifier 再 setNotifier() 換掉即可。
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

export type GuardEventType = 'breaker_tripped' | 'limit_blocked' | 'approval_requested' | 'approval_resolved' | 'guard_armed' | 'guard_arm_rejected' | 'guard_bypass'

export interface GuardEvent {
  id: string
  ts: string
  type: GuardEventType
  /** 規則代碼，例如 stone_forbidden / medicine_limit / circuit_open。 */
  code: string
  severity: 'warn' | 'critical'
  title: string
  /** 可直接轉述給使用者的一句話。 */
  message: string
  requires_human: boolean
  stage: string | null
  step: string | null
  missing: string[]
  detail: Record<string, unknown>
}

export interface Notifier {
  deliver(event: GuardEvent): void | Promise<void>
}

/** 預設落地：<dir>/notifications-YYYY-MM-DD.jsonl，一行一個事件。 */
export class JsonlNotifier implements Notifier {
  readonly dir: string
  constructor(dir: string) { this.dir = dir }

  deliver(event: GuardEvent): void {
    mkdirSync(this.dir, { recursive: true })
    const file = join(this.dir, `notifications-${event.ts.slice(0, 10)}.jsonl`)
    appendFileSync(file, JSON.stringify(event) + '\n')
  }
}

/** 測試 / 記憶體內用：留下所有事件，不碰磁碟。 */
export class CollectingNotifier implements Notifier {
  readonly events: GuardEvent[] = []
  deliver(event: GuardEvent): void { this.events.push(event) }
}

/** 一次送給多個 notifier（例如 JSONL + 未來的渠道）。單一失敗不影響其他。 */
export class FanoutNotifier implements Notifier {
  readonly targets: Notifier[]
  constructor(targets: Notifier[]) { this.targets = targets }

  async deliver(event: GuardEvent): Promise<void> {
    for (const t of this.targets) {
      try { await t.deliver(event) } catch { /* 單一渠道失敗不影響其他渠道，也不影響遊戲流程 */ }
    }
  }
}

export function makeEvent(input: {
  type: GuardEventType
  code: string
  severity: 'warn' | 'critical'
  title: string
  message: string
  requires_human: boolean
  stage?: string | null
  step?: string | null
  missing?: string[]
  detail?: Record<string, unknown>
  now?: Date
}): GuardEvent {
  return {
    id: randomUUID(),
    ts: (input.now ?? new Date()).toISOString(),
    type: input.type,
    code: input.code,
    severity: input.severity,
    title: input.title,
    message: input.message,
    requires_human: input.requires_human,
    stage: input.stage ?? null,
    step: input.step ?? null,
    missing: input.missing ?? [],
    detail: input.detail ?? {},
  }
}
