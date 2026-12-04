import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildFightArgs } from '../../src/ark-maa/execute.ts'

const dir = mkdtempSync(join(tmpdir(), 'probe-exe-'))
mkdirSync(join(dir, 'profiles'))
writeFileSync(join(dir, 'profiles', 'tw-local.toml'), '[connection]\n')
const pf = { address: '127.0.0.1:16384', profile: 'tw-local', profileDir: dir }
console.log('stage extras:', JSON.stringify(buildFightArgs({ stage: '1-7', times: 3, series: 0, drops: '30012=100, 30011=50', dryRun: true, clientType: 'Txwy' }, pf)))
console.log('no stage:', JSON.stringify(buildFightArgs({ times: 1, series: 2, dryRun: true, clientType: 'Txwy' }, pf)))
