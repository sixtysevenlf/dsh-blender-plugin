/** blender_see：GUI 视点捕获（viewpoint=viewport|camera|custom，mode=frame|sequence）。 */
import { vTool } from '../../contracts/tool.js'
import { DESCRIPTION, TOOL_NAME, type Args } from './schema.js'
import { render } from './present.js'
import type { HostContext } from '../../host/context.js'
import { T } from '../../constants.js'
import { requireReadySession } from '../shared/session.js'
import { executeSee } from './execute.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

function buildSeeTool(ctx: HostContext, binding: GatewayBinding) {
  return vTool(TOOL_NAME, {
    description: DESCRIPTION,
    render,
    isConcurrencySafe: () => true,
    timeoutMs: T.watch,
    async execute(args: Args) {
      const ready = await requireReadySession(
        binding,
        undefined,
        String(args.session_id || '').trim(),
      )
      if (!ready.ok) return ready.failure
      return executeSee(ctx, binding, args as unknown as Record<string, unknown>, ready.session)
    },
  })
}

export function registerSee(ctx: HostContext, binding: GatewayBinding): void {
  ctx.effect(() => ctx.tools.register(buildSeeTool(ctx, binding)), 'dsh-blender-plugin: see')
}
