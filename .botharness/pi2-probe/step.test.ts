import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolRegistry } from '@deepseek-ai/dsh-tools'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as core from '../../src/ark-core/index.ts'
import * as device from '../../src/ark-device/index.ts'
import * as maa from '../../src/ark-maa/index.ts'
import * as guard from '../../src/ark-guard/index.ts'
import * as box from '../../src/ark-box/index.ts'
import * as guide from '../../src/ark-guide/index.ts'
import * as copilot from '../../src/ark-copilot/index.ts'

const mark = (label: string, t: number) => console.log(`${label}: ${Date.now() - t}ms`)

test('step timing', async () => {
  let t = Date.now()
  const ctx = new Context()
  mark('new Context', t); t = Date.now()
  ctx.plugin(SystemPrompt)
  mark('plugin SystemPrompt', t); t = Date.now()
  ctx.plugin(ToolRegistry)
  mark('plugin ToolRegistry', t); t = Date.now()
  const dataDir = mkdtempSync(join(tmpdir(), 'ark-data-'))
  mark('mkdtemp', t); t = Date.now()
  ctx.plugin({ name: 'ark-all', apply(c: Context) {
    c.plugin(core, { server: 'tw', runtime: 'unset', dataDir } as never)
    c.plugin(device, {} as never)
    c.plugin(maa, {} as never)
    c.plugin(guard, {} as never)
    c.plugin(box)
    c.plugin(guide)
    c.plugin(copilot)
  } })
  mark('plugin ark-all (sync)', t); t = Date.now()
  await new Promise(r => setTimeout(r, 30))
  mark('tick 1', t); t = Date.now()
  await new Promise(r => setTimeout(r, 30))
  mark('tick 2', t); t = Date.now()
  mark('tools', t)
  assert.ok(true)
})
