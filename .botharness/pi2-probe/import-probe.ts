import { boot } from '../../test/helpers.ts'

const b = await boot({ runtime: 'unset', guard: {} })
console.log('booted')
const r = await b.call('guide_import', { filename: 'phases.json', json: JSON.stringify([{ stage: '1-7', title: 'x' }]) })
console.log('import', JSON.stringify(r).slice(0, 300))
const q = await b.call('guide_search', {})
console.log('search', JSON.stringify(q).slice(0, 200))
await b.dispose()
console.log('done')
