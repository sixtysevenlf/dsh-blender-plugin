/** blender_session：GUI 会话生命周期、所有权、写权限 scope、pause 与事务快照。 */
import { vTool } from '../../contracts/tool.js'
import { DESCRIPTION, TOOL_NAME, type Args } from './schema.js'
import { render } from './present.js'
import type { HostContext } from '../../host/context.js'
import { T } from '../../constants.js'
import { executeSession } from './execute.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

function buildSessionTool(ctx: HostContext, binding: GatewayBinding) {
  return vTool(TOOL_NAME, {
    description: DESCRIPTION,
    render,
    isConcurrencySafe: () => true,
    timeoutMs: T.txn,
    async execute(args: Args) {
      return executeSession(binding, args as unknown as Record<string, unknown>)
    },
  })
}

export function registerSession(ctx: HostContext, binding: GatewayBinding): void {
  ctx.effect(
    () => ctx.tools.register(buildSessionTool(ctx, binding)),
    'dsh-blender-plugin: session',
  )
}
