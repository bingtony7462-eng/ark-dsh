import { boot } from '../../test/helpers.ts'

const b = await boot({ runtime: 'unset' })
const raw = await b.call('ark_status')
console.log('RESULT KEYS:', Object.keys(raw))
console.log(JSON.stringify(raw, null, 2).slice(0, 3000))
await b.dispose()
