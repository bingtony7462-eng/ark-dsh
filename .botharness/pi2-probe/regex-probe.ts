import { boot } from '../../test/helpers.ts'

const b = await boot({ runtime: 'unset', guard: {} })
const names = b.ctx.tools.schemas().map(s => s.name)
console.log(JSON.stringify(names))
const re = /tap|swipe|fight|startup|closedown|(^|_)run$|_run_/i
console.log('matches:', JSON.stringify(names.filter(n => re.test(n))))
for (const n of names) console.log(n, re.test(n), n.endsWith('_run'))
await b.dispose()
