/** blender_op：catalog 算子（plan）+ loop / opt / preset 子面；可选接入建模算子适配器。 */
import { legalModelingOps } from '../../contracts/modeling-op.js'
import { vModelingOpTool, vTool } from '../../contracts/tool.js'
import { DESCRIPTION, TOOL_NAME, type Args } from './schema.js'
import { render, renderOpValue } from './present.js'
import type { HostContext } from '../../host/context.js'
import { T } from '../../constants.js'
import { executeOp, type ModelingOpBinding } from './execute.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

export type { KernelModelingBinding, ModelingOpBinding } from './execute.js'

function buildOpTool(ctx: HostContext, binding: GatewayBinding, modeling?: ModelingOpBinding) {
  const legal = modeling ? legalModelingOps(modeling.ops) : []
  if (!modeling || legal.length === 0) {
    return vTool(TOOL_NAME, {
      description: DESCRIPTION,
      render,
      isConcurrencySafe: () => false,
      timeoutMs: T.opt,
      async execute(args: Args) {
        return executeOp(ctx, binding, args as unknown as Record<string, unknown>)
      },
    })
  }
  return vModelingOpTool(legal, {
    description: DESCRIPTION,
    render: (args, value) => renderOpValue(args, value, modeling, legal),
    isConcurrencySafe: () => false,
    timeoutMs: T.opt,
    async execute(args, exec) {
      return executeOp(ctx, binding, args, { modeling, legal, exec })
    },
  })
}

export function registerOp(
  ctx: HostContext,
  binding: GatewayBinding,
  modeling?: ModelingOpBinding,
): void {
  ctx.effect(
    () => ctx.tools.register(buildOpTool(ctx, binding, modeling)),
    'dsh-blender-plugin: op',
  )
}
