/** blender_session：GUI 会话生命周期、所有权、写权限 scope、pause 与事务快照。 */
import { vTool } from '../../contracts/tool.js'
import { DESCRIPTION, TOOL_NAME, type Args } from './schema.js'
import { render } from './present.js'
import type { HostContext } from '../../host/context.js'
import { T } from '../../constants.js'
import { executeSession } from './execute.js'

function buildSessionTool(ctx: HostContext, port: number) {
  return vTool(TOOL_NAME, {
    description: DESCRIPTION,
    render,
    isConcurrencySafe: () => true,
    timeoutMs: T.txn,
    async execute(args: Args) {
      return executeSession(port, args as unknown as Record<string, unknown>)
    },
  })
}

export function registerSession(ctx: HostContext, port: number): void {
  ctx.effect(() => ctx.tools.register(buildSessionTool(ctx, port)), 'dsh-blender-plugin: session')
}
