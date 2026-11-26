import { boot } from '../../test/helpers.ts'
import { MAA_EXEC_OVERRIDES } from '../../src/ark-maa/execute.ts'
import { DEVICE_INPUT_OVERRIDES } from '../../src/ark-device/input.ts'

const maaCalls: string[][] = []
const adbCalls: string[][] = []
MAA_EXEC_OVERRIDES.runner = async argv => { maaCalls.push([...argv]); return { ok: true, code: 0, stdout: '', stderr: '', timedOut: false } }
DEVICE_INPUT_OVERRIDES.runner = async args => { adbCalls.push([...args]); return { ok: true, code: 0, stdout: '', stderr: '', timedOut: false } }

const show = (label: string, r: any) => console.log(`${label} => isError=${r.isError}${r.isError ? ' :: ' + r.error.message.split('\n')[0].slice(0, 150) : ' :: ' + JSON.stringify(r.value).slice(0, 120)}`)

const unarmed = await boot({ runtime: 'adb', guard: {} })
show('unarmed maa_fight', await unarmed.call('maa_fight', { stage: '1-7', times: 1 }))
show('unarmed maa_copilot', await unarmed.call('maa_copilot', { copilot: '12345' }))
show('unarmed device_tap', await unarmed.call('device_tap', { x: 100, y: 200 }))
show('unarmed device_swipe', await unarmed.call('device_swipe', { x1: 1, y1: 2, x2: 3, y2: 4 }))
console.log(`unarmed runner calls: maa=${maaCalls.length} adb=${adbCalls.length}`)
await unarmed.dispose()

const armed = await boot({ runtime: 'adb', guard: { armed: true, approver: 'local-human', watchdogIntervalMs: 0, medicineDailyLimit: 2 } })
show('armed maa_fight', await armed.call('maa_fight', { stage: 'CE-6', times: 2, medicine: 1 }))
console.log('armed argv:', JSON.stringify(maaCalls.at(-1)))
show('armed stone=1', await armed.call('maa_fight', { stage: 'CE-6', stone: 1 }))
show('armed medicine over limit', await armed.call('maa_fight', { stage: 'CE-6', medicine: 2 }))
show('armed device_tap', await armed.call('device_tap', { x: 100, y: 200 }))
console.log(`armed runner calls: maa=${maaCalls.length} adb=${adbCalls.length}`)
await armed.dispose()
