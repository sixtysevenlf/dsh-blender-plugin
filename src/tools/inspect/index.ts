/** blender_inspect：只读命令目录与执行（help 只列可执行只读命令）。 */
import { vTool } from '../../contracts/tool.js'
import { DESCRIPTION, TOOL_NAME, type Args } from './schema.js'
import { render } from './present.js'
import type { HostContext } from '../../host/context.js'
import { T } from '../../constants.js'
import { executeInspect } from './execute.js'

function buildInspectTool(ctx: HostContext, port: number) {
  return vTool(TOOL_NAME, {
    description: DESCRIPTION,
    render,
    isConcurrencySafe: () => true,
    timeoutMs: T.cmd,
    async execute(args: Args) {
      return executeInspect(port, args as unknown as Record<string, unknown>)
    },
  })
}

export function registerInspect(ctx: HostContext, port: number): void {
  ctx.effect(() => ctx.tools.register(buildInspectTool(ctx, port)), 'dsh-blender-plugin: inspect')
}
