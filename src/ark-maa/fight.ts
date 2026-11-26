import { statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

export interface FightRequest { stage: string; times: number; medicine: number; clientType?: string }

export function inspectProfile(dir: string | null, name: string) {
  const result = (path: string | null, error: string | null) => ({ name, path, error })
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(name) || name.endsWith('.'))
    return result(null, 'profile 必須是名稱，不可使用路徑或命令列選項')
  if (!dir || !isAbsolute(dir)) return result(null, 'maa dir config 未回傳有效的絕對路徑')
  for (const ext of ['toml', 'json', 'yaml']) {
    const path = join(dir, 'profiles', `${name}.${ext}`)
    try { if (statSync(path).isFile()) return result(path, null) }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return result(null, `無法檢查 profile：${path}`)
    }
  }
  return result(null, `找不到 profile ${name}；請用執行 dsh 的帳號執行 maa init -n ${name}，不要加 --force`)
}

/** Only constructs arguments. Never starts MAA, authorizes medicine, or selects a device. */
export function fightArgv(input: FightRequest, address: string, profile: string): string[] {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(input.stage) || typeof input.stage !== 'string')
    throw new Error('無效的關卡代號')
  for (const [value, min] of [[input.times, 1], [input.medicine, 0]] as const)
    if (!Number.isSafeInteger(value) || value < min || value > 2147483647) throw new Error('無效的次數或理智藥數量')
  if (!address || /^-|[\s\0]/.test(address)) throw new Error('無效的 ADB 序號')
  const argv = ['fight', input.stage, '--times', String(input.times), '--medicine', String(input.medicine), '--stone', '0']
  // 客戶端類型不給就維持上游行為（不亂猜）；給了才帶 --client-type。
  if (input.clientType) {
    if (!/^[A-Za-z]+$/.test(input.clientType)) throw new Error('無效的 CLIENT_TYPE')
    argv.push('--client-type', input.clientType)
  }
  argv.push('-a', address, '-p', profile)
  return argv
}
