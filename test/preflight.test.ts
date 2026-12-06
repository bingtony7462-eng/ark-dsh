/**
 * ark-copilot-preflight 測試。
 *
 * 全部用 fixture（自造 roster / copilot JSON），不連網、不讀真 box、不 spawn。
 * 規則涵蓋：caps 邊界（level==cap 通過、cap+1 MDATA）、合法精英化集合、
 * unknown cap 分層（key vs 非 key）、key/key_source、替補豁免、核心作業加嚴。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot } from './helpers.ts'
import { DEFAULT_CAPS, LEGAL_ELITES, evaluateCopilotPreflight, type RosterOper } from '../src/ark-copilot-preflight/rules.ts'

const op = (name: string, rarity: number, elite: number, level: number, potential = 0, owned = true): RosterOper =>
  ({ name, rarity, elite, level, potential, owned })

const roster = (operators: RosterOper[]) => ({ format: 'ark-box/1', source: 'fixture', updated_at: '2026-01-01T00:00:00.000Z', operators })
const doc = (opers: Array<string | Record<string, unknown>>, stage = '1-7') => ({
  stage_name: stage,
  actions: [{ type: 'Deploy', name: '測試', location: [1, 1], direction: 'Right' }],
  opers: opers.map(o => (typeof o === 'string' ? { name: o } : o)),
})

const run = (docValue: unknown, ops: RosterOper[], extra: { caps?: { rarity: number; elite: number; max_level: number }[]; minEliteOverrides?: Record<string, number> } = {}) =>
  evaluateCopilotPreflight({ doc: docValue, roster: roster(ops), ...extra })

const ruleOf = (r: ReturnType<typeof run>, name: string) => r.opers.find(o => o.name === name)?.rule

test('MMECH：box 的 own/all 都沒有 → 機制單位、不相容', () => {
  const r = run(doc(['炸弹载荷点']), [op('阿米婭', 5, 2, 80)])
  assert.equal(r.runnable, false)
  assert.equal(ruleOf(r, '炸弹载荷点'), 'MMECH')
  assert.match(r.reasons[0]!.message, /機制\/裝置單位/)
})

test('MMISS：all 有、own 沒有 → 缺人', () => {
  const r = run(doc(['阿米婭']), [op('阿米婭', 5, 2, 80, 0, false)])
  assert.equal(r.runnable, false)
  assert.equal(ruleOf(r, '阿米婭'), 'MMISS')
})

test('6★ 練度門檻：E1/Lv1 → R62', () => {
  const r = run(doc([{ name: '能天使', skill: 1 }]), [op('能天使', 6, 1, 1)])
  assert.equal(r.runnable, false)
  assert.equal(r.opers[0]!.rule, 'R62')
})

test('核心作業加嚴：opers<=3 時 6★ E1/Lv60 要被擋（非核心 Lv60 可過）', () => {
  const core = run(doc([{ name: '能天使', skill: 1 }, { name: '德克薩斯', skill: 1 }, { name: '白面鴞', skill: 1 }]), [
    op('能天使', 6, 1, 60), op('德克薩斯', 5, 2, 80), op('白面鴞', 5, 2, 80),
  ])
  assert.equal(core.core_job, true)
  assert.equal(core.runnable, false)
  assert.equal(core.opers.find(o => o.name === '能天使')!.rule, 'R62')
  assert.match(core.opers.find(o => o.name === '能天使')!.message!, /需 E2 或 lv70 以上/)
  assert.match(core.opers.find(o => o.name === '能天使')!.message!, /→ 建議/)

  const coreAt70 = run(doc([{ name: '能天使', skill: 1 }, { name: '德克薩斯', skill: 1 }, { name: '白面鴞', skill: 1 }]), [
    op('能天使', 6, 1, 70), op('德克薩斯', 5, 2, 80), op('白面鴞', 5, 2, 80),
  ])
  assert.equal(coreAt70.runnable, true, JSON.stringify(coreAt70.reasons))

  const nonCore = run(doc([
    { name: '能天使', skill: 1 }, { name: '德克薩斯', skill: 1 }, { name: '白面鴞', skill: 1 }, { name: '砾', skill: 1 },
  ]), [op('能天使', 6, 1, 60), op('德克薩斯', 5, 2, 80), op('白面鴞', 5, 2, 80), op('砾', 4, 1, 60)])
  assert.equal(nonCore.core_job, false)
  assert.equal(nonCore.runnable, true, JSON.stringify(nonCore.reasons))
})

test('MZERO：level=0 用獨立代碼', () => {
  const r = run(doc(['能天使']), [op('能天使', 6, 2, 0)])
  assert.equal(r.opers[0]!.rule, 'MZERO')
  assert.equal(r.stats.failed, 1)
})

test('caps 邊界：level==cap 不判 MDATA；cap+1 一律 MDATA（全表）', () => {
  for (const [rarityText, byElite] of Object.entries(DEFAULT_CAPS)) {
    const rarity = Number(rarityText)
    for (const [eliteText, cap] of Object.entries(byElite)) {
      const elite = Number(eliteText)
      const atCap = run(doc([{ name: '邊界', skill: 1 }]), [op('邊界', rarity, elite, cap)])
      assert.notEqual(atCap.opers[0]!.rule, 'MDATA', `${rarity}★ E${elite} level==${cap} 不應 MDATA`)
      const over = run(doc([{ name: '邊界', skill: 1 }]), [op('邊界', rarity, elite, cap + 1)])
      assert.equal(over.opers[0]!.rule, 'MDATA', `${rarity}★ E${elite} level=${cap + 1} 應 MDATA`)
      assert.match(over.opers[0]!.message!, /上限/)
    }
  }
})

test('合法精英化集合：1★ E1 是 MDATA、2★ E1 合法且查 caps(30)、2★ E2 是 MDATA', () => {
  const oneStar = run(doc(['一星']), [op('一星', 1, 1, 30)])
  assert.equal(oneStar.opers[0]!.rule, 'MDATA')
  assert.match(oneStar.opers[0]!.message!, /不可能有精英化 1/)

  const twoStarE1 = run(doc(['二星']), [op('二星', 2, 1, 30)])
  assert.notEqual(twoStarE1.opers[0]!.rule, 'MDATA')
  const twoStarOver = run(doc(['二星']), [op('二星', 2, 1, 31)])
  assert.equal(twoStarOver.opers[0]!.rule, 'MDATA')

  const twoStarE2 = run(doc(['二星']), [op('二星', 2, 2, 30)])
  assert.equal(twoStarE2.opers[0]!.rule, 'MDATA')
  assert.match(twoStarE2.opers[0]!.message!, /不可能有精英化 2/)

  for (const [rarityText, legal] of Object.entries(LEGAL_ELITES)) {
    for (const elite of [0, 1, 2]) {
      const r = run(doc(['測']), [op('測', Number(rarityText), elite, 30)])
      if (!legal.includes(elite)) assert.equal(r.opers[0]!.rule, 'MDATA', `${rarityText}★ E${elite} 應 MDATA`)
      else assert.notEqual(r.opers[0]!.rule, 'MDATA', `${rarityText}★ E${elite} 不應 MDATA`)
    }
  }
})

test('MDATA：potential 超範圍、box 同名重複、作業內名稱重複', () => {
  assert.equal(run(doc(['能天使']), [op('能天使', 6, 2, 90, 7)]).opers[0]!.rule, 'MDATA')
  const dupBox = run(doc(['能天使']), [op('能天使', 6, 2, 90), op('能天使', 6, 2, 90)])
  assert.equal(dupBox.opers[0]!.rule, 'MDATA')
  assert.match(dupBox.opers[0]!.message!, /id 重複/)
  const dupDoc = run(doc(['能天使', '能天使']), [op('能天使', 6, 2, 90)])
  assert.equal(dupDoc.opers[0]!.verdict, 'ok')
  assert.equal(dupDoc.opers[1]!.rule, 'MDATA')
  assert.equal(dupDoc.runnable, false)
})

test('全數達標 → runnable=true、reasons 空、stats 0', () => {
  const r = run(doc([{ name: '能天使', skill: 1 }, { name: '德克薩斯', skill: 1 }, { name: '白面鴞', skill: 1 }]), [
    op('能天使', 6, 2, 90), op('德克薩斯', 5, 2, 80), op('白面鴞', 5, 2, 80),
  ])
  assert.equal(r.ok, true)
  assert.equal(r.runnable, true)
  assert.equal(r.core_job, true)
  assert.equal(r.reasons.length, 0)
  assert.deepEqual(r.stats, { unknown_cap: 0, failed: 0 })
  assert.equal(r.opers.every(o => o.verdict === 'ok'), true)
})

test('key_source：opers 4 隻、1 隻沒有 skill → 那隻替補，其餘 key', () => {
  const r = run(doc([
    { name: '能天使', skill: 1 }, { name: '德克薩斯', skill: 1 }, { name: '白面鴞', skill: 1 }, { name: '砾' },
  ]), [
    op('能天使', 6, 2, 90), op('德克薩斯', 5, 2, 80), op('白面鴞', 5, 2, 80), op('砾', 4, 0, 1),
  ])
  assert.equal(r.opers.find(o => o.name === '砾')!.key, false)
  assert.equal(r.opers.find(o => o.name === '砾')!.key_source, null)
  assert.equal(r.opers.find(o => o.name === '砾')!.rule, 'SUBSTITUTE_EXISTS')
  for (const n of ['能天使', '德克薩斯', '白面鴞']) {
    assert.equal(r.opers.find(o => o.name === n)!.key, true)
    assert.equal(r.opers.find(o => o.name === n)!.key_source, 'skill>0')
  }
  assert.equal(r.key_count, 3)
  assert.equal(r.runnable, true, JSON.stringify(r.reasons))
})

test('key_source：opers 3 隻全帶 skill 或全不帶，都算 key 且來源是 opers<=3', () => {
  for (const withSkill of [true, false]) {
    const opers = [
      { name: '能天使', ...(withSkill ? { skill: 1 } : {}) },
      { name: '德克薩斯', ...(withSkill ? { skill: 2 } : {}) },
      { name: '白面鴞', ...(withSkill ? { skill: 1 } : {}) },
    ]
    const r = run(doc(opers), [op('能天使', 6, 2, 90), op('德克薩斯', 5, 2, 80), op('白面鴞', 5, 2, 80)])
    assert.equal(r.opers.every(o => o.key), true)
    assert.equal(r.opers.every(o => o.key_source === 'opers<=3'), true)
    assert.equal(r.key_count, 3)
  }
})

test('替補豁免：非 key 只要求存在，不看練度；key 仍照門檻', () => {
  const r = run(doc([
    { name: '能天使', skill: 1 }, { name: '德克薩斯', skill: 1 }, { name: '白面鴞', skill: 1 }, { name: '砾' },
  ]), [
    op('能天使', 6, 2, 90), op('德克薩斯', 5, 2, 80), op('白面鴞', 5, 2, 80), op('砾', 6, 1, 1),
  ])
  const sub = r.opers.find(o => o.name === '砾')!
  assert.equal(sub.key, false)
  assert.equal(sub.verdict, 'ok')
  assert.equal(sub.rule, 'SUBSTITUTE_EXISTS')

  const r2 = run(doc([
    { name: '能天使', skill: 1 }, { name: '德克薩斯', skill: 1 }, { name: '白面鴞', skill: 1 }, { name: '砾', skill: 1 },
  ]), [op('能天使', 6, 2, 90), op('德克薩斯', 5, 2, 80), op('白面鴞', 5, 2, 80), op('砾', 6, 1, 1)])
  assert.equal(r2.opers.find(o => o.name === '砾')!.key, true)
  assert.equal(r2.opers.find(o => o.name === '砾')!.rule, 'R62')
})

test('UNKNOWN_CAP（key）：rarity 不在 1..6 → skip、runnable=false、rule=UNKNOWN_CAP', () => {
  const r = run(doc([{ name: '未來幹員', skill: 1 }]), [op('未來幹員', 7, 2, 90)])
  const o = r.opers[0]!
  assert.equal(o.verdict, 'skipped')
  assert.equal(o.rule, 'UNKNOWN_CAP')
  assert.match(o.message!, /無法判定 未來幹員 的練度/)
  assert.equal(r.runnable, false)
  assert.equal(r.stats.unknown_cap, 1)
  assert.equal(r.stats.failed, 0)
  assert.match(r.reason!, /UNKNOWN_CAP/)
  assert.equal(r.reasons.some(x => x.rule === 'UNKNOWN_CAP' && x.oper === '未來幹員'), true)
})

test('UNKNOWN_CAP（非 key）：只列 skipped、runnable 照常、notes 寫未判定數', () => {
  const r = run(doc([
    { name: '能天使', skill: 1 }, { name: '德克薩斯', skill: 1 }, { name: '白面鴞', skill: 1 }, { name: '未來幹員' },
  ]), [op('能天使', 6, 2, 90), op('德克薩斯', 5, 2, 80), op('白面鴞', 5, 2, 80), op('未來幹員', 7, 2, 90)])
  assert.equal(r.runnable, true, JSON.stringify(r.reasons))
  assert.equal(r.skipped_unknown_cap.length, 1)
  assert.deepEqual(r.skipped_unknown_cap[0]!.name, '未來幹員')
  assert.equal(r.opers.find(o => o.name === '未來幹員')!.verdict, 'skipped')
  assert.equal(r.notes.some(n => /本次有 1 隻/.test(n)), true)
  assert.deepEqual(r.stats, { unknown_cap: 1, failed: 0 })
})

test('stats 分開統計：真正失敗與 unknown cap 分開累計', () => {
  const r = run(doc([
    { name: '能天使', skill: 1 }, { name: '德克薩斯', skill: 1 }, { name: '白面鴞', skill: 1 }, { name: '未來幹員' },
  ]), [op('能天使', 6, 1, 1), op('德克薩斯', 5, 2, 80), op('白面鴞', 5, 2, 80), op('未來幹員', 7, 2, 90)])
  assert.equal(r.runnable, false)
  assert.equal(r.stats.unknown_cap, 1)
  assert.equal(r.stats.failed, 1)
})

test('minEliteOverrides：對 key 額外要求精英化', () => {
  const base = run(doc([{ name: '能天使', skill: 1 }]), [op('能天使', 6, 1, 80)])
  assert.equal(base.runnable, true)
  const strict = run(doc([{ name: '能天使', skill: 1 }]), [op('能天使', 6, 1, 80)], { minEliteOverrides: { 能天使: 2 } })
  assert.equal(strict.runnable, false)
  assert.equal(strict.opers[0]!.rule, 'MIN_ELITE_OVERRIDE')
})

test('caps 覆寫：自訂上限生效（config caps）', () => {
  const r = run(doc([{ name: '能天使', skill: 1 }]), [op('能天使', 6, 2, 95)], { caps: [{ rarity: 6, elite: 2, max_level: 100 }] })
  assert.notEqual(r.opers[0]!.rule, 'MDATA')
  const over = run(doc([{ name: '能天使', skill: 1 }]), [op('能天使', 6, 2, 101)], { caps: [{ rarity: 6, elite: 2, max_level: 100 }] })
  assert.equal(over.opers[0]!.rule, 'MDATA')
})

test('normalizeRoster：OperBox 原始 own 形狀可用（不會假 MMISS）', () => {
  const r = evaluateCopilotPreflight({
    doc: doc([{ name: '能天使', skill: 1 }]),
    roster: { operators: [{ name: '能天使', rarity: 6, elite: 2, level: 90, potential: 0, own: true }] },
  })
  assert.equal(r.ok, true)
  assert.equal(r.runnable, true, JSON.stringify(r.reasons))
  assert.equal(r.opers[0]!.owned, true)
})

test('normalizeRoster：owned 形狀可用', () => {
  const r = evaluateCopilotPreflight({
    doc: doc([{ name: '能天使', skill: 1 }]),
    roster: { operators: [{ name: '能天使', rarity: 6, elite: 2, level: 90, potential: 0, owned: true }] },
  })
  assert.equal(r.runnable, true)
})

test('normalizeRoster：own/owned 都缺 → 明確錯誤，不得掉進 MMISS', () => {
  const r = evaluateCopilotPreflight({
    doc: doc([{ name: '能天使', skill: 1 }]),
    roster: { operators: [{ name: '能天使', rarity: 6, elite: 2, level: 90 }] },
  })
  assert.equal(r.ok, false)
  assert.match(r.reason!, /missing owned\/own/)
  assert.equal(r.opers.length, 0)
  assert.equal(r.reasons.some(x => x.rule === 'MMISS'), false)
})

test('valid-elite：4★/6★ 的 elite 3 也是 MDATA', () => {
  for (const rarity of [4, 6]) {
    const r = run(doc([{ name: '越界', skill: 1 }]), [op('越界', rarity, 3, 60)])
    assert.equal(r.opers[0]!.rule, 'MDATA', `${rarity}★ E3 應 MDATA`)
    assert.match(r.opers[0]!.message!, /不可能有精英化 3/)
  }
})

test('key_source：skill_usage 也算 key', () => {
  const r = run(doc([
    { name: '能天使', skill: 1 }, { name: '德克薩斯', skill: 1 }, { name: '白面鴞', skill: 1 },
    { name: '砾', skill_usage: 1 },
  ]), [op('能天使', 6, 2, 90), op('德克薩斯', 5, 2, 80), op('白面鴞', 5, 2, 80), op('砾', 4, 2, 70)])
  const o = r.opers.find(x => x.name === '砾')!
  assert.equal(o.key, true)
  assert.equal(o.key_source, 'skill_usage')
  assert.equal(r.key_count, 4)
})

test('規則覆蓋：R52 / R4A / R3A 各一個失敗案例', () => {
  assert.equal(run(doc([{ name: '五星', skill: 1 }]), [op('五星', 5, 1, 1)]).opers[0]!.rule, 'R52')
  assert.equal(run(doc([{ name: '四星', skill: 1 }]), [op('四星', 4, 0, 1)]).opers[0]!.rule, 'R4A')
  assert.equal(run(doc([{ name: '三星', skill: 1 }]), [op('三星', 3, 0, 1)]).opers[0]!.rule, 'R3A')
})

test('失敗訊息要 actionable：含實際練度、門檻與建議', () => {
  const r = run(doc([{ name: '砾', skill: 1 }, { name: '能天使', skill: 1 }, { name: '德克薩斯', skill: 1 }]), [
    op('砾', 4, 0, 1), op('能天使', 6, 2, 90), op('德克薩斯', 5, 2, 80),
  ])
  const msg = r.reasons.find(x => x.oper === '砾')!.message
  assert.match(msg, /砾 4★ E0 lv1/)
  assert.match(msg, /需 E1 lv40 以上/)
  assert.match(msg, /→ 建議先練砾/)
  assert.equal(r.reasons.find(x => x.oper === '砾')!.elite, 0)
  assert.equal(r.reasons.find(x => x.oper === '砾')!.level, 1)
})

test('工具層：未武裝可用、tier=query；沒有 box 回 todo；有 box 後回 runnable', async () => {
  const b = await boot({ runtime: 'unset', server: 'tw' })
  try {
    const decl = b.ctx.ark.toolDeclarations.get('copilot_preflight')
    assert.equal(decl?.tier, 'query')
    const walk = doc([{ name: '能天使', skill: 1 }, { name: '德克薩斯', skill: 1 }, { name: '白面鴞', skill: 1 }])
    const noBox = await b.call('copilot_preflight', { copilot: JSON.stringify(walk) })
    assert.equal(noBox.isError, false)
    const v = noBox.value as any
    assert.equal(v.ok, false)
    assert.equal(v.todo, true)
    assert.match(v.reason, /box_import/)

    b.ctx.ark.store.setKv('ark.box.roster', roster([op('能天使', 6, 2, 90), op('德克薩斯', 5, 2, 80), op('白面鴞', 5, 2, 80)]))
    const ok = await b.call('copilot_preflight', { copilot: JSON.stringify(walk) })
    const okv = ok.value as any
    assert.equal(okv.ok, true)
    assert.equal(okv.runnable, true)
    assert.equal(okv.stage_name, '1-7')
    assert.equal(okv.source, 'json')
  } finally { await b.dispose() }
})

test('原始碼掃描：preflight 模組不 spawn、不呼叫工具層', () => {
  const dir = join(import.meta.dirname, '..', 'src', 'ark-copilot-preflight')
  for (const file of ['index.ts', 'rules.ts']) {
    const src = readFileSync(join(dir, file), 'utf8')
    assert.ok(!/child_process|spawn\s*\(|execSync|execFile/.test(src), `${file} 不得 spawn 程序`)
    assert.ok(!/ctx\.tools\.execute\s*\(|\btools\.execute\s*\(/.test(src), `${file} 不得巢狀呼叫工具`)
  }
})
