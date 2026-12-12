/** blender_see：GUI 视点捕获（viewpoint=viewport|camera|custom，mode=frame|sequence）。 */
import { vTool } from '../../contracts/tool.js'
import { DESCRIPTION, TOOL_NAME, type Args } from './schema.js'
import { render } from './present.js'
import type { HostContext } from '../../host/context.js'
import { T } from '../../constants.js'
import { requireReadySession } from '../shared/session.js'
import { executeSee } from './execute.js'

function buildSeeTool(ctx: HostContext, port: number) {
  return vTool(TOOL_NAME, {
    description: DESCRIPTION,
    render,
    isConcurrencySafe: () => true,
    timeoutMs: T.watch,
    async execute(args: Args) {
      const ready = await requireReadySession(port, undefined, String(args.session_id || '').trim())
      if (!ready.ok) return ready.failure
      return executeSee(ctx, port, args as unknown as Record<string, unknown>, ready.session)
    },
  })
}

export function registerSee(ctx: HostContext, port: number): void {
  ctx.effect(() => ctx.tools.register(buildSeeTool(ctx, port)), 'dsh-blender-plugin: see')
}
