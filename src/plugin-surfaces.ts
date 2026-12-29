/** 插件对外接缝装配：dsh-TUI 宿主半边与六个模型工具。 */
import { HOLDER } from './constants.js'
import type { HostContext } from './host/context.js'
import type { GatewayBinding } from './host/gateway-binding.js'
import { registerTools, type ToolSurfaceSelectors } from './tools/index.js'
import type { ModelingOpBinding } from './tools/op/index.js'
import { registerTuiHost } from './tui/index.js'

export function registerTuiSurface(
  ctx: HostContext,
  binding: GatewayBinding,
  cfgIn: Record<string, unknown>,
): void {
  // v2.6.1：dsh-TUI 宿主半边（契约 v2.3 增补）。各块按接缝是否存在启用；Web / headless 上什么都不做。
  if (cfgIn.tui !== false) registerTuiHost(ctx, { gateway: binding, holder: HOLDER })
}

export function registerToolSurface(
  ctx: HostContext,
  binding: GatewayBinding,
  modeling?: ModelingOpBinding,
  selectors?: ToolSurfaceSelectors,
): void {
  // ---------- 工具面：六个模型工具按固定顺序注册（各工具的 ctx.effect 键不变） ----------
  registerTools(ctx, binding, modeling, selectors)
}
