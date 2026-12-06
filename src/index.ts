/**
 * ark-dsh 組合總入口（供程式化載入與標準套件匯出使用）。
 * 在 dsh profile 中安裝時，dsh.bundle.patch 會讀取 cordis.patch.yml，將十一個子插件獨立掛載（v1.1 新增 ark-auto、ark-copilot-preflight）（各自可單獨停用）。
 */
import type { Context } from '@deepseek-ai/cordis'
import * as core from './ark-core/index.ts'
import * as device from './ark-device/index.ts'
import * as maa from './ark-maa/index.ts'
import * as guard from './ark-guard/index.ts'
import * as box from './ark-box/index.ts'
import * as guide from './ark-guide/index.ts'
import * as copilot from './ark-copilot/index.ts'
import * as preflight from './ark-copilot-preflight/index.ts'
import * as planner from './ark-planner/index.ts'
import * as strategy from './ark-strategy/index.ts'
import * as auto from './ark-auto/index.ts'

export const name = 'ark-dsh'
export const inject = ['tools']

export function apply(ctx: Context) {
  ctx.plugin(core, {} as never)
  ctx.plugin(device, {} as never)
  ctx.plugin(maa, {} as never)
  ctx.plugin(guard, {} as never)
  ctx.plugin(box)
  ctx.plugin(guide)
  ctx.plugin(copilot)
  ctx.plugin(preflight)
  ctx.plugin(planner)
  ctx.plugin(strategy)
  ctx.plugin(auto, {} as never)
}

export { core, device, maa, guard, box, guide, copilot, preflight, planner, strategy, auto }
export { registerArkTool, getArkToolDeclaration, listArkToolDeclarations, type ArkToolMeta, type ArkToolTier } from './shared/tool-helpers.ts'

