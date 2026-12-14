/** blender_py：在 ready 的 GUI 会话里执行 Python（不启动 headless）。 */
import { vTool } from '../../contracts/tool.js'
import { DESCRIPTION, TOOL_NAME, type Args } from './schema.js'
import { render } from './present.js'
import type { HostContext } from '../../host/context.js'
import { T } from '../../constants.js'
import { requireReadySession } from '../shared/session.js'
import { executePy } from './execute.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

function buildPyTool(ctx: HostContext, binding: GatewayBinding) {
  return vTool(TOOL_NAME, {
    description: DESCRIPTION,
    render,
    isConcurrencySafe: () => false,
    timeoutMs: T.act,
    async execute(args: Args) {
      const ready = await requireReadySession(
        binding,
        undefined,
        String(args.session_id || '').trim(),
      )
      if (!ready.ok) return ready.failure
      return executePy(ctx, binding, args as unknown as Record<string, unknown>, ready.session)
    },
  })
}

export function registerPy(ctx: HostContext, binding: GatewayBinding): void {
  ctx.effect(() => ctx.tools.register(buildPyTool(ctx, binding)), 'dsh-blender-plugin: py')
}
