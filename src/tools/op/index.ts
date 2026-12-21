/** blender_op：catalog 算子（plan）+ loop / opt / preset 子面。 */
import { vTool } from '../../contracts/tool.js'
import { DESCRIPTION, TOOL_NAME, type Args } from './schema.js'
import { render } from './present.js'
import type { HostContext } from '../../host/context.js'
import { T } from '../../constants.js'
import { executeOp } from './execute.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

function buildOpTool(ctx: HostContext, binding: GatewayBinding) {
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

export function registerOp(ctx: HostContext, binding: GatewayBinding): void {
  ctx.effect(() => ctx.tools.register(buildOpTool(ctx, binding)), 'dsh-blender-plugin: op')
}
