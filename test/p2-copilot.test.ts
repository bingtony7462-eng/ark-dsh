/**
 * P2 Phase B：ark-copilot（校驗 / dry-run / 失敗歸因）測試。
 * 全部只讀本地字串/檔案，不呼叫 MAA、不送輸入。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot } from './helpers.ts'
import { validateCopilot } from '../src/ark-copilot/schema.ts'
import { dryRunCopilot } from '../src/ark-copilot/plan.ts'
import { diagnoseCopilotFailure } from '../src/ark-copilot/diagnose.ts'

const SAMPLE = {
  stage_name: '1-7',
  doc: { title: '低配測試' },
  opers: [
    { name: '阿米婭', skill: 1, skill_usage: 1, requirements: { elite: 2, level: 60 } },
    { name: '銀灰', skill: 3, skill_usage: 2, requirements: { elite: 2, level: 90, potential: 2 } },
  ],
  actions: [
    { type: 'Deploy', name: '阿米婭', location: [3, 4], direction: 'Right', cost: 12 },
    { type: 'Deploy', name: '銀灰', location: [5, 4], direction: 'Down', cost: 20 },
    { type: 'Skill', name: '銀灰' },
    { type: 'Retreat', name: '阿米婭' },
  ],
}

const BOX = {
  operators: [
    { name: '阿米婭', rarity: 5, elite: 2, level: 70, potential: 1 },
    { name: '銀灰', rarity: 6, elite: 2, level: 90, potential: 1 },
  ],
}

function jsonl(dir: string, name: string, lines: string[]): string {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, name)
  writeFileSync(file, lines.join('\n') + '\n')
  return file
}

test('P2 Phase B：copilot 工具未武裝可呼叫，tier 仍是 query/configure', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const names = b.ctx.tools.schemas().map(s => s.name)
    assert.ok(['copilot_validate', 'copilot_dry_run', 'copilot_diagnose'].every(n => names.includes(n)))
    const tiers = [...b.ctx.ark.toolDeclarations.values()].map(d => d.tier)
    assert.deepEqual([...new Set(tiers)].sort(), ['action', 'approval', 'configure', 'query'])
    assert.ok(tiers.includes('query') && tiers.includes('configure'))

    // 未武裝（armed=false）也必須可用：validate 是最輕的入口
    const r = await b.call('copilot_validate', { copilot: JSON.stringify(SAMPLE) })
    assert.equal(r.isError, false, 'query tier 未武裝就該能用')
    assert.equal((r.value as any).ok, true)

    const modules = (await b.call('ark_status')).value as any
    assert.equal(modules.modules['ark-copilot'].implemented, true)
    assert.match(modules.modules['ark-copilot'].note, /不呼叫 MAA/)
    assert.equal(modules.capabilities, 'query_only')
  } finally {
    await b.dispose()
  }
})

test('P2 Phase B：copilot_validate 好作業回 ok、壞作業列出 errors 且不改資料', () => {
  const before = JSON.stringify(SAMPLE)
  const good = validateCopilot(SAMPLE)
  assert.equal(good.ok, true, JSON.stringify(good.errors))
  assert.deepEqual(good.errors, [])
  assert.equal(JSON.stringify(SAMPLE), before, '校驗不得修改輸入')

  const bad = validateCopilot({
    stage_name: '',
    doc: { title: '' },
    opers: [{ name: '阿米婭', skill: 9, skill_usage: 7, requirements: { elite: -1 } }],
    actions: [
      { type: 'Teleport', name: '阿米婭' },
      { type: 'Deploy', name: '阿米婭', location: [12345, 4], direction: 'right' },
      { type: 'Deploy', location: [1, 2] },
    ],
  })
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.some(e => /stage_name/.test(e)))
  assert.ok(bad.errors.some(e => /opers\[0\]\.skill/.test(e)))
  assert.ok(bad.errors.some(e => /opers\[0\]\.skill_usage/.test(e)))
  assert.ok(bad.errors.some(e => /Teleport/.test(e)))
  assert.ok(bad.errors.some(e => /像素座標/.test(e)))
  assert.ok(bad.errors.some(e => /direction/.test(e)))
  assert.ok(bad.errors.some(e => /像素座標/.test(e) && /actions\[1\]/.test(e)), '像素座標誤用要在 actions[1] 報出來')
  assert.ok(bad.errors.some(e => /actions\[2\]\.name/.test(e)))
  assert.ok(bad.warnings.some(w => /doc\.title/.test(w)), 'doc.title 空要 warning')
})

test('P2 Phase B：copilot_dry_run 對範例作業輸出正確摘要（含 box 比對與衝突偵測）', async () => {
  // 純函式：沒有 box
  const noBox = dryRunCopilot(SAMPLE, null)
  assert.equal(noBox.ok, true)
  assert.equal(noBox.plan!.actions_total, 4)
  assert.deepEqual(noBox.plan!.by_type, { Deploy: 2, Skill: 1, Retreat: 1 })
  assert.equal(noBox.plan!.operators.length, 2)
  assert.equal(noBox.plan!.cost.total, 32)
  assert.equal(noBox.plan!.cost.declared_deploys, 2)
  assert.equal(noBox.plan!.cost.unknown_deploys, 0)
  assert.deepEqual(noBox.conflicts, [])
  assert.equal(noBox.box.checked, false)
  assert.match(noBox.box.note, /沒有 box 資料/)

  // 有 box：銀灰潛能不足
  const withBox = dryRunCopilot(SAMPLE, { format: 'ark-box/1', source: 'test', updated_at: new Date().toISOString(), operators: BOX.operators as any })
  assert.equal(withBox.box.checked, true)
  assert.deepEqual(withBox.box.missing, [])
  assert.equal(withBox.box.underleveled.length, 1)
  assert.equal(withBox.box.underleveled[0]!.name, '銀灰')
  assert.match(withBox.box.underleveled[0]!.reasons.join(' '), /potential/)

  // 衝突：重複部署、技能先於部署
  const conflictDoc = {
    ...SAMPLE,
    actions: [
      { type: 'Skill', name: '阿米婭' },
      { type: 'Deploy', name: '阿米婭', location: [3, 4], direction: 'Right', cost: 12 },
      { type: 'Deploy', name: '阿米婭', location: [4, 4], direction: 'Right', cost: 10 },
      { type: 'Deploy', name: '銀灰', location: [3, 4], direction: 'Down' },
    ],
  }
  const conflicted = dryRunCopilot(conflictDoc, null)
  const messages = conflicted.conflicts.map(c => c.message).join('\n')
  assert.match(messages, /尚未部署/)
  assert.match(messages, /重複部署/)
  assert.match(messages, /已經有人/)

  // 透過工具呼叫（未武裝、無 box）
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const r = await b.call('copilot_dry_run', { copilot: JSON.stringify(SAMPLE) })
    assert.equal(r.isError, false)
    const v = r.value as any
    assert.equal(v.ok, true)
    assert.equal(v.plan.cost.total, 32)
    assert.equal(v.box.checked, false)
  } finally {
    await b.dispose()
  }
})

test('P2 Phase B：copilot_diagnose 對結構化 JSONL 失敗紀錄給出正確排序', () => {
  const log = [
    '[2026-11-23 12:00:00] 作業逾時，重試 3 次',
    { ts: '2026-11-23T04:00:00Z', run_id: 'r1', module: 'ark-guard', kind: 'breaker_tripped', data: { code: 'stall', stage: '1-7' } },
    { ts: '2026-11-23T04:00:10Z', run_id: 'r1', module: 'ark-guard', kind: 'medicine_limit', data: {} },
  ].map(x => typeof x === 'string' ? x : JSON.stringify(x)).join('\n')
  const result = diagnoseCopilotFailure({ logText: log, logSource: 'test', copilot: null, roster: null })
  assert.ok(result.hypotheses.length >= 2)
  assert.equal(result.hypotheses[0]!.cause, 'timeout', JSON.stringify(result.hypotheses))
  assert.equal(result.hypotheses[0]!.confidence, 'high')
  assert.ok(result.hypotheses[0]!.evidence.length >= 2, '結構化事件 + 文字都要當依據')
  const medicine = result.hypotheses.find(h => h.cause === 'medicine_limit')
  assert.ok(medicine && medicine.score < result.hypotheses[0]!.score)
  assert.ok(result.notes.some(n => /MAA 原始 log/.test(n)), '要老實說文字規則未經實機驗證')
})

test('P2 Phase B：copilot_diagnose 對文字 log 的證據數排序正確', () => {
  const log = [
    '部署失敗：費用不足',
    '第三次嘗試仍然費用不足',
    '作業逾時',
  ].join('\n')
  const result = diagnoseCopilotFailure({ logText: log, logSource: 'test', copilot: null, roster: null })
  assert.equal(result.hypotheses[0]!.cause, 'insufficient_cost')
  assert.equal(result.hypotheses[0]!.score, 4)
  assert.ok(result.hypotheses.some(h => h.cause === 'timeout' && h.score === 2))
})

test('P2 Phase B：copilot_diagnose 用 box + 作業判斷缺幹員，且 log 提到時加權最多', () => {
  const copilot = { ...SAMPLE, opers: [{ name: '阿米婭' }, { name: '斯卡蒂' }] }
  const roster = { format: 'ark-box/1', source: 'test', updated_at: new Date().toISOString(), operators: [BOX.operators[0]!] } as any
  const result = diagnoseCopilotFailure({ logText: '找不到幹員 斯卡蒂，放棄本次作戰', logSource: 'test', copilot, roster })
  assert.equal(result.hypotheses[0]!.cause, 'missing_operator')
  assert.ok(result.hypotheses[0]!.evidence.some(e => e.includes('斯卡蒂')))
  assert.equal(result.hypotheses[0]!.confidence, 'high')
})

test('P2 Phase B：copilot_diagnose 沒有 log 時回 todo:true 與提供方式', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    // 清掉 boot 寫的 logs，模擬「完全沒有紀錄」
    const { rmSync } = await import('node:fs')
    rmSync(join(b.dataDir, 'logs'), { recursive: true, force: true })
    const r = await b.call('copilot_diagnose', {})
    assert.equal(r.isError, false)
    const v = r.value as any
    assert.equal(v.ok, false)
    assert.equal(v.todo, true)
    assert.match(v.reason, /沒有可用的失敗紀錄/)
    assert.ok(v.how_to_provide.length >= 2)
  } finally {
    await b.dispose()
  }
})

test('P2 Phase B：copilot 工具會拒絕錯誤型別參數（schema 校驗）', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    for (const [name, args] of [
      ['copilot_validate', { copilot: 123 }],
      ['copilot_dry_run', { copilot_path: 5 }],
      ['copilot_diagnose', { log: ['not', 'a', 'string'] }],
    ] as const) {
      const r = await b.call(name, args as unknown as Record<string, unknown>)
      assert.equal(r.isError, true, `${name} 應拒絕錯誤型別`)
      assert.match(r.isError ? r.error.message : '', /invalid arguments/i)
    }
  } finally {
    await b.dispose()
  }
})

test('P2 Phase B：ark-copilot 原始碼不得呼叫外部程序或 MAA（只讀不執行）', () => {
  const dir = join(import.meta.dirname, '..', 'src', 'ark-copilot')
  for (const name of readdirSync(dir).filter(n => n.endsWith('.ts'))) {
    const text = readFileSync(join(dir, name), 'utf8')
    assert.ok(!/child_process|spawn\(|execFile|runCommand|maa\s+run|maa\s+fight/i.test(text), `${name} 不得執行外部程序`)
  }
})
