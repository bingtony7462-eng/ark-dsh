/**
 * DSH 背景工作（ctx.jobs）的最小結構型別。
 *
 * 依據：@deepseek-ai/dsh-jobs@0.2.2-rc.5 的 lib/types/types.d.ts 與 index.d.ts（本機以
 * `npm i @deepseek-ai/dsh-jobs@0.2.2-rc.5` 安裝後核對）。只鏡像 ark-auto 用到的欄位，
 * 不把 dsh-jobs 列為依賴：舊版 DSH 沒有 ctx.jobs 時，ark-auto 退回自己的背景執行。
 *
 * - JobRegistry.start(spec) 同步回傳 job id；沒有 job controller 服務該 owner 時會拋錯。
 * - JobHooks.cancel 必須同步、冪等；done 必須在資源釋放後才 resolve，且不可 reject。
 * - owner 的 Agent 被銷毀時，registry 會 cancel 並等待工作結束。
 * - 完成通知由 dsh-tool-jobs 送回擁有該工作的 agent（不需輪詢）。
 */
export interface JobHandleLike {
  readonly id: string
  append(text: string, options?: { channel?: 'stdout' | 'stderr' | 'log' }): void
  updateProgress(line: string): void
}

export interface JobOutcomeLike {
  status: 'completed' | 'killed' | 'failed'
  detail?: string
  exitCode?: number
  result?: string
}

export interface JobHooksLike {
  cancel(reason?: string): void
  done: Promise<JobOutcomeLike>
}

export interface JobSpecLike {
  kind: string
  label: string
  owner?: string
  toolCall?: { callId: string; rootCallId: string }
  outputLimitBytes?: number
  run(job: JobHandleLike): JobHooksLike
}

export interface JobRegistryLike {
  start(spec: JobSpecLike): string
}

export function asJobRegistry(v: unknown): JobRegistryLike | null {
  return v && typeof (v as { start?: unknown }).start === 'function' ? v as JobRegistryLike : null
}
