/** blender_op：catalog 算子（plan）+ loop / opt / preset 子面。 */
import { vTool } from '../../contracts/tool.js'
import { DESCRIPTION, TOOL_NAME, type Args } from './schema.js'
import { render } from './present.js'
import type { HostContext } from '../../host/context.js'
import { T } from '../../constants.js'
import { executeOp } from './execute.js'

function buildOpTool(ctx: HostContext, port: number) {
  return vTool(TOOL_NAME, {
    description: DESCRIPTION,
    render,
    isConcurrencySafe: () => false,
    timeoutMs: T.opt,
    async execute(args: Args) {
      return executeOp(ctx, port, args as unknown as Record<string, unknown>)
    },
  })
}

export function registerOp(ctx: HostContext, port: number): void {
  ctx.effect(() => ctx.tools.register(buildOpTool(ctx, port)), 'dsh-blender-plugin: op')
}
