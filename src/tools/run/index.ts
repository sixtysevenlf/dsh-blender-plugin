/** blender_run：唯一作业入口（render / headless 有界队列）。 */
import { vTool } from '../../contracts/tool.js'
import { DESCRIPTION, TOOL_NAME, type Args } from './schema.js'
import { render } from './present.js'
import type { HostContext } from '../../host/context.js'
import { T } from '../../constants.js'
import { executeRun } from './execute.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'
import type { HeadlessBatchBinding } from './execute.js'
function buildRunTool(binding: GatewayBinding, batch?: HeadlessBatchBinding) {
  return vTool(TOOL_NAME, {
    description:
      DESCRIPTION +
      (batch
        ? ' 后台建模可用 kind=headless op=modeling_batch，在空场景内执行声明式步骤，先看 action=help。'
        : ''),
    render,
    isConcurrencySafe: () => false,
    timeoutMs: T.headless,
    async execute(args: Args, exec) {
      return executeRun(binding, args as unknown as Record<string, unknown>, exec, batch)
    },
  })
}

export function registerRun(
  ctx: HostContext,
  binding: GatewayBinding,
  batch?: HeadlessBatchBinding,
): void {
  ctx.effect(() => ctx.tools.register(buildRunTool(binding, batch)), 'dsh-blender-plugin: run')
}
