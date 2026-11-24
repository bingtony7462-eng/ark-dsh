/**
 * P2 Phase A：ark-guide（本地作業庫檢索）與 ark-box（倉庫匯入/查詢）測試。
 * 全部在 Node 內跑：不連網、不碰真機；資料來源都是使用者匯入的本地 JSON。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot, makeTempDir } from './helpers.ts'

function writeGuide(dataDir: string, name: string, content: string): void {
  const dir = join(dataDir, 'guides')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), content)
}

const ARK_TOOLS = ['guide_search', 'box_query', 'box_import']

test('P2 Phase A：ark-guide 未武裝可呼叫；作業庫不存在時回 todo:true 與匯入說明', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    // 查詢類工具在未武裝時就必須可用（tier=query）
    const r = await b.call('guide_search', { stage: '1-7' })
    assert.equal(r.isError, false)
    const v = r.value as any
    assert.equal(v.ok, false)
    assert.equal(v.todo, true, '沒有資料庫時必須回 todo，不假裝有資料')
    assert.match(v.reason, /作業庫不存在|沒有任何/)
    assert.ok(Array.isArray(v.how_to_import) && v.how_to_import.length >= 3, '要附匯入方式')
    assert.equal(v.data_source.kind, 'local_files')

    // 沒有 arm/授權類工具；執行/批准類另有專屬測試（P3），這裡只確認沒有武裝入口
    const names = b.ctx.tools.schemas().map(s => s.name)
    assert.deepEqual(names.filter(n => /guard|arm|unarm|enable|disable|approv|grant/i.test(n)), [])
    assert.ok(ARK_TOOLS.every(n => names.includes(n)))

    // tier 只能是 query / configure / action / approval（不再有裸註冊）
    const tiers = [...b.ctx.ark.toolDeclarations.values()].map(d => d.tier)
    assert.deepEqual([...new Set(tiers)].sort(), ['action', 'approval', 'configure', 'query'])
    assert.ok(tiers.includes('query') && tiers.includes('configure'))

    // 模組狀態已更新
    const modules = (await b.call('ark_status')).value as any
    assert.equal(modules.modules['ark-guide'].implemented, true)
    assert.match(modules.modules['ark-guide'].note, /guides/)
    assert.equal(modules.modules['ark-box'].implemented, true)
  } finally {
    await b.dispose()
  }
})

test('P2 Phase A：ark-guide 讀本地 guides/*.json，可按關卡/幹員/標籤/關鍵字檢索', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    writeGuide(b.dataDir, 'a.json', JSON.stringify({
      format: 'ark-guide/1',
      entries: [{ stage: '1-7', title: '低配通關', operators: ['阿米婭'], tags: ['低配', '無六星'], author: 'tester' }],
    }))
    writeGuide(b.dataDir, 'b.json', JSON.stringify([
      { stage: 'CE-5', title: '錢本速刷', operators: ['銀灰'], tags: ['速刷', '高配'] },
    ]))

    const byStage = (await b.call('guide_search', { stage: '1-7' })).value as any
    assert.equal(byStage.ok, true)
    assert.equal(byStage.count, 1)
    assert.equal(byStage.results[0].title, '低配通關')
    assert.equal(byStage.results[0].source, 'a.json')

    assert.equal(((await b.call('guide_search', { operator: '銀灰' })).value as any).count, 1)
    assert.equal(((await b.call('guide_search', { tag: '速刷' })).value as any).count, 1)
    assert.equal(((await b.call('guide_search', { keyword: '低配' })).value as any).count, 1)
    assert.equal(((await b.call('guide_search', { stage: '1-7', tag: '高配' })).value as any).count, 0, '條件是 AND')
    assert.equal(((await b.call('guide_search', { limit: 1 })).value as any).count, 1, 'limit 生效')
  } finally {
    await b.dispose()
  }
})

test('P2 Phase A：ark-guide 壞檔只記 errors，不讓整個檢索爆掉', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    writeGuide(b.dataDir, 'good.json', JSON.stringify([{ stage: '1-7' }]))
    writeGuide(b.dataDir, 'bad.json', '{ this is not json')
    const r = await b.call('guide_search', {})
    assert.equal(r.isError, false)
    const v = r.value as any
    assert.equal(v.ok, true)
    assert.equal(v.count, 1)
    assert.equal(v.errors.length, 1)
    assert.equal(v.errors[0].file, 'bad.json')
  } finally {
    await b.dispose()
  }
})

test('P2 Phase A：ark-box 尚未匯入時 box_query 回 todo:true', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const r = await b.call('box_query', { name: '阿米婭' })
    assert.equal(r.isError, false)
    const v = r.value as any
    assert.equal(v.ok, false)
    assert.equal(v.todo, true)
    assert.match(v.reason, /尚未匯入/)
    assert.ok(v.how_to_import.length >= 3)
  } finally {
    await b.dispose()
  }
})

test('P2 Phase A：box_import 貼上 JSON 後 box_query 可按名稱/技能查詢，重啟後資料還在', async () => {
  const dataDir = makeTempDir('ark-data-box-')
  const b = await boot({ runtime: 'unset', guard: {}, dataDir })
  const imported = await b.call('box_import', {
    source: 'test-fixture',
    json: JSON.stringify({
      operators: [
        { name: '阿米婭', rarity: 5, elite: 2, level: 80, potential: 1, skills: [{ name: '預兆', level: 10, mastery: 3 }] },
        { name: '銀灰', rarity: 6, elite: 2, level: 90, potential: 2, skills: ['真銀斬'] },
      ],
    }),
  })
  assert.equal(imported.isError, false)
  const iv = imported.value as any
  assert.equal(iv.ok, true)
  assert.equal(iv.todo, false)
  assert.equal(iv.imported, 2)
  assert.equal(iv.source, 'test-fixture')

  const byName = (await b.call('box_query', { name: '阿米' })).value as any
  assert.equal(byName.count, 1)
  assert.equal(byName.results[0].name, '阿米婭')
  assert.equal(byName.results[0].skills[0].mastery, 3)

  const bySkill = (await b.call('box_query', { skill: '真銀' })).value as any
  assert.equal(bySkill.count, 1)
  assert.equal(bySkill.results[0].name, '銀灰')
  assert.equal(((await b.call('box_query', { rarity: 6 })).value as any).count, 1)
  assert.equal(((await b.call('box_query', { potential: 1 })).value as any).count, 1)

  await b.dispose()

  // 重啟後仍在（ArkStore SQLite）
  const b2 = await boot({ runtime: 'unset', guard: {}, dataDir })
  try {
    const again = (await b2.call('box_query', {})).value as any
    assert.equal(again.ok, true)
    assert.equal(again.count, 2)
    assert.equal(again.source, 'test-fixture')
  } finally {
    await b2.dispose()
  }
})

test('P2 Phase A：box_import 格式錯誤回 ok:false 且不寫入（之後查詢仍是 todo）', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const bad = await b.call('box_import', { json: JSON.stringify({ operators: [{ rarity: 6 }] }) })
    assert.equal(bad.isError, false)
    const v = bad.value as any
    assert.equal(v.ok, false)
    assert.match(v.reason, /格式錯誤/)
    assert.ok(v.errors.length >= 1)

    const later = (await b.call('box_query', {})).value as any
    assert.equal(later.todo, true, '壞資料不得部分寫入')

    const badRange = await b.call('box_import', { json: JSON.stringify({ operators: [{ name: 'X', rarity: 9 }] }) })
    assert.equal((badRange.value as any).ok, false)
    assert.match((badRange.value as any).errors[0], /rarity/)
  } finally {
    await b.dispose()
  }
})

test('P2 Phase B：guide_import 未武裝可呼叫；貼上 JSON 後 guide_search 查得到', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const r = await b.call('guide_import', {
      filename: 'phases.json',
      json: JSON.stringify([
        { stage: '1-7', title: '貼上匯入', operators: ['阿米婭'], tags: ['低配'] },
        { stage: 'CE-5', title: '第二筆', operators: ['銀灰'], tags: ['速刷'] },
      ]),
    })
    assert.equal(r.isError, false)
    const v = r.value as any
    assert.equal(v.ok, true)
    assert.equal(v.imported, 2)
    assert.equal(v.file, 'phases.json')
    assert.equal(v.format, 'ark-guide/1')

    const found = (await b.call('guide_search', { stage: 'CE-5' })).value as any
    assert.equal(found.ok, true)
    assert.equal(found.count, 1)
    assert.equal(found.results[0].title, '第二筆')
  } finally {
    await b.dispose()
  }
})

test('P2 Phase B：guide_import 壞資料整批拒絕、不寫入任何檔', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    const r = await b.call('guide_import', {
      json: JSON.stringify([
        { stage: '1-7', title: '好的一筆' },
        { title: '缺少 stage 的一筆' },
      ]),
    })
    assert.equal(r.isError, false)
    const v = r.value as any
    assert.equal(v.ok, false)
    assert.equal(v.imported, undefined)
    assert.match(v.reason, /格式錯誤/)
    assert.ok(v.errors.some((e: string) => /stage/.test(e)))

    // 沒有任何檔被寫入 → guide_search 仍是 todo
    const searched = (await b.call('guide_search', {})).value as any
    assert.equal(searched.ok, false)
    assert.equal(searched.todo, true)

    // 檔名不合規則也要拒絕
    const badName = await b.call('guide_import', { filename: '../evil.json', json: JSON.stringify([{ stage: '1-7' }]) })
    assert.equal((badName.value as any).ok, false)
    assert.match((badName.value as any).reason, /filename/)
  } finally {
    await b.dispose()
  }
})

test('P2 Phase A：guide_search / box_query 的參數型別錯誤會被 schema 擋下', async () => {
  const b = await boot({ runtime: 'unset', guard: {} })
  try {
    for (const [name, args] of [
      ['guide_search', { limit: '20' }],
      ['guide_search', { stage: 7 }],
      ['box_query', { rarity: '6' }],
      ['box_import', { json: 123 }],
    ] as const) {
      const r = await b.call(name, args as Record<string, unknown>)
      assert.equal(r.isError, true, `${name} 應拒絕錯誤型別：${JSON.stringify(args)}`)
      assert.match(r.isError ? r.error.message : '', /invalid arguments/i)
    }
  } finally {
    await b.dispose()
  }
})
