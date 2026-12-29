/** blender_session：GUI 会话生命周期、所有权、写权限 scope、pause 与事务快照。 */
import { vTool } from '../../contracts/tool.js'
import { DESCRIPTION, TOOL_NAME, type Args } from './schema.js'
import { render } from './present.js'
import type { HostContext } from '../../host/context.js'
import { T, PLUGIN_VERSION } from '../../constants.js'
import { isRecord } from '../../contracts/dynamic.js'
import { executeSession } from './execute.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

type WorkflowStatus = (exec?: unknown) => string

function buildSessionTool(binding: GatewayBinding, workflowStatus?: WorkflowStatus) {
  return vTool(TOOL_NAME, {
    description: DESCRIPTION,
    render,
    isConcurrencySafe: () => true,
    timeoutMs: T.txn,
    async execute(args: Args, exec) {
      const response = await executeSession(binding, args as unknown as Record<string, unknown>)
      if (
        !workflowStatus ||
        !['help', 'list', 'status', 'doctor'].includes(args.action || 'list') ||
        !isRecord(response) ||
        typeof response.text !== 'string'
      )
        return response
      return {
        ...response,
        text: response.text + '\nWORKFLOW plugin=' + PLUGIN_VERSION + ' ' + workflowStatus(exec),
      }
    },
  })
}

export function registerSession(
  ctx: HostContext,
  binding: GatewayBinding,
  workflowStatus?: WorkflowStatus,
): void {
  ctx.effect(
    () => ctx.tools.register(buildSessionTool(binding, workflowStatus)),
    'dsh-blender-plugin: session',
  )
}
