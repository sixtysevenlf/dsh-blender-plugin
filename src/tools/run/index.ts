/** blender_run：唯一作业入口（render / headless 有界队列）。 */
import { vTool } from '../../contracts/tool.js'
import { DESCRIPTION, TOOL_NAME, type Args } from './schema.js'
import { render } from './present.js'
import type { HostContext } from '../../host/context.js'
import { T } from '../../constants.js'
import { executeRun } from './execute.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'
function buildRunTool(ctx: HostContext, binding: GatewayBinding) {
  return vTool(TOOL_NAME, {
    description: DESCRIPTION,
    render,
    isConcurrencySafe: () => false,
    timeoutMs: T.headless,
    async execute(args: Args) {
      return executeRun(binding, args as unknown as Record<string, unknown>)
    },
  })
}

export function registerRun(ctx: HostContext, binding: GatewayBinding): void {
  ctx.effect(() => ctx.tools.register(buildRunTool(ctx, binding)), 'dsh-blender-plugin: run')
}
