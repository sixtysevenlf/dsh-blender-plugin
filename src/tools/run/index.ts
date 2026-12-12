/** blender_run：唯一作业入口（render / headless 有界队列）。 */
import { vTool } from '../../contracts/tool.js'
import { DESCRIPTION, TOOL_NAME, type Args } from './schema.js'
import { render } from './present.js'
import type { HostContext } from '../../host/context.js'
import { T } from '../../constants.js'
import { executeRun } from './execute.js'
function buildRunTool(ctx: HostContext, port: number) {
  return vTool(TOOL_NAME, {
    description: DESCRIPTION,
    render,
    isConcurrencySafe: () => false,
    timeoutMs: T.headless,
    async execute(args: Args) {
      return executeRun(port, args as unknown as Record<string, unknown>)
    },
  })
}

export function registerRun(ctx: HostContext, port: number): void {
  ctx.effect(() => ctx.tools.register(buildRunTool(ctx, port)), 'dsh-blender-plugin: run')
}
