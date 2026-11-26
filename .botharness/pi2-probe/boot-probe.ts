import { boot } from '../../test/helpers.ts'

console.log('booting')
const b = await boot({ runtime: 'unset', guard: {} })
console.log('booted tools=', b.ctx.tools.schemas().map(s => s.name).join(','))
const r = await b.call('guide_search', {})
console.log('guide', JSON.stringify(r).slice(0, 200))
const c = await b.call('copilot_validate', { copilot: JSON.stringify({ stage_name: '1-7', actions: [{ type: 'SpeedUp' }] }) })
console.log('copilot', JSON.stringify(c).slice(0, 200))
await b.dispose()
console.log('done')
