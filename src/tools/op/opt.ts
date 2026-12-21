/** blender_op action=opt：对象精简（analyze / join），会话门由 dispatcher 先做。 */
import { T } from '../../constants.js'
import { ensureGateway } from '../shared/gateway.js'
import { gatewayPost } from '../../gateway-client/index.js'
import { jsonPayload, leasedText } from '../../gateway-client/payload.js'
import { text } from '../../contracts/dynamic.js'
import { toolError } from '../errors.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

export async function executeOpt(
  binding: GatewayBinding,
  args: Record<string, unknown>,
  routed: { sessionId?: string; instanceId?: string } = {},
): Promise<unknown> {
  const unavailable = await ensureGateway(binding, 'gateway_unreachable')
  if (unavailable) return unavailable
  const op = text(args.op) || 'analyze'
  if (op === 'help')
    return { text: 'OPT help：analyze 分析对象精简候选；join 合并精简后的对象；help 显示本帮助。' }
  if (op !== 'analyze' && op !== 'join')
    return toolError('invalid_params', {
      message: '未知 opt 子动作：' + op,
      next_action: '可用：analyze | join | help',
    })
  const oargs = jsonPayload(args.args)
  const body: Record<string, unknown> = {
    op: op === 'join' ? 'opt_join' : 'opt_analyze',
    args: Object.keys(oargs).length ? oargs : undefined,
    write_scope: text(args.write_scope).trim() || 'exclusive',
  }
  if (routed.sessionId) body.sessionId = routed.sessionId
  if (routed.instanceId) body.instanceId = routed.instanceId
  const r = await gatewayPost(binding.client, '/opt', body, T.opt)
  const lt = leasedText(r)
  if (lt) return { text: lt }
  if (!r || r.ok !== true)
    return toolError('backend_error', {
      message: 'OPT ' + op + ' 失败 · ' + text(r.error || r.raw || 'unknown'),
      next_action: '核对 op 名称；blender_op action=opt op=help',
    })
  return { text: 'OPT ' + op + ' ' + JSON.stringify(r.result) }
}
