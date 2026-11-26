import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot } from '../../test/helpers.ts'

test('timing probe', async () => {
  const t0 = Date.now()
  const b = await boot({ runtime: 'unset', guard: {} })
  console.log('boot ms', Date.now() - t0)
  const t1 = Date.now()
  const r = await b.call('guide_import', { filename: 'p.json', json: JSON.stringify([{ stage: '1-7' }]) })
  console.log('import ms', Date.now() - t1, r.isError)
  const t2 = Date.now()
  const q = await b.call('guide_search', {})
  console.log('search ms', Date.now() - t2, q.isError)
  const t3 = Date.now()
  await b.dispose()
  console.log('dispose ms', Date.now() - t3)
  assert.ok(true)
})
