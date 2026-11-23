/**
 * guard 通知介面：熔斷 / 上限觸發時產生結構化事件，交給現有 notifier 介面輸出。
 * 這裡只定義介面與兩種落地（JSONL、測試用的收集器），不接 Telegram / Discord、不發任何網路請求。
 * 之後要接真的通知渠道，實作 Notifier 再 setNotifier() 換掉即可。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
/** 預設落地：<dir>/notifications-YYYY-MM-DD.jsonl，一行一個事件。 */
export class JsonlNotifier {
    dir;
    constructor(dir) { this.dir = dir; }
    deliver(event) {
        mkdirSync(this.dir, { recursive: true });
        const file = join(this.dir, `notifications-${event.ts.slice(0, 10)}.jsonl`);
        appendFileSync(file, JSON.stringify(event) + '\n');
    }
}
/** 測試 / 記憶體內用：留下所有事件，不碰磁碟。 */
export class CollectingNotifier {
    events = [];
    deliver(event) { this.events.push(event); }
}
/** 一次送給多個 notifier（例如 JSONL + 未來的渠道）。單一失敗不影響其他。 */
export class FanoutNotifier {
    targets;
    constructor(targets) { this.targets = targets; }
    async deliver(event) {
        for (const t of this.targets) {
            try {
                await t.deliver(event);
            }
            catch { /* 單一渠道失敗不影響其他渠道，也不影響遊戲流程 */ }
        }
    }
}
export function makeEvent(input) {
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
    };
}
