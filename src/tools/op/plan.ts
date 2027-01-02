/** blender_op action=plan：catalog 契约算子执行（会话门由 dispatcher 先做）。 */
import { T } from '../../constants.js'
import { shapePlanPresentation } from '../../contracts/shape-guidance.js'
import { ensureGateway } from '../shared/gateway.js'
import { gatewayPost } from '../../gateway-client/index.js'
import { jsonPayload, leasedText } from '../../gateway-client/payload.js'
import { text } from '../../contracts/dynamic.js'
import type { HostContext } from '../../host/context.js'
import { toolError } from '../errors.js'
import { finishPlanResponse } from './plan-response.js'
import { planGateMode } from '#shared/protocol/op-policy.generated.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { HERE, resolveGatewayPath } from '../../constants.js'

export const KERNEL_PLAN_TIMEOUT_MS = T.plan
export const KERNEL_ACT_TIMEOUT_MS = T.act

/** 1.8: resolve the packaged Gateway runtime and Python kernel dispatch paths. */
export function kernelRuntimePaths(
  env: NodeJS.ProcessEnv = process.env,
  exists: (file: string) => boolean = existsSync,
): { gatewayPath: string; kernelPath: string } {
  const gatewayPath = resolveGatewayPath(HERE, env, exists)
  const kernelPath = path.join(
    path.resolve(HERE, '..'),
    'blender',
    'python',
    'dsh_blender_runtime',
    'modeling',
    'actions',
    'dispatch.py',
  )
  return { gatewayPath, kernelPath }
}

/**
 * Build the /plan body. Session-read ops (animation_report/help) must not
 * declare a write_scope: the Gateway gates them through sessionReadGate, and a
 * declared scope would look like a write request. Host-local ops (vision_*) run
 * inside the Gateway process with no session or lease, so they must not declare
 * a scope either.
 */
export function planRequestBody(
  op: string,
  argsIn: Record<string, unknown>,
  payload: Record<string, unknown>,
  routed: { sessionId?: string; instanceId?: string } = {},
): Record<string, unknown> {
  const body: Record<string, unknown> = { op: op, args: payload }
  // dry-run is a local validation pass: the Gateway skips its session gate for
  // it, so declaring a write scope here would look like a write request.
  const mode = planGateMode(op, payload.dry_run === true, payload)
  if (!mode.sessionRead && !mode.readOnly)
    body.write_scope = text(argsIn.write_scope).trim() || 'exclusive'
  if (routed.sessionId) body.sessionId = routed.sessionId
  if (routed.instanceId) body.instanceId = routed.instanceId
  return body
}

export async function executePlan(
  ctx: HostContext,
  binding: GatewayBinding,
  argsIn: Record<string, unknown>,
  routed: { sessionId?: string; instanceId?: string } = {},
  available?: () => readonly string[],
): Promise<unknown> {
  const unavailable = await ensureGateway(binding, 'gateway_unreachable')
  if (unavailable) return unavailable
  const op = text(argsIn.op) || 'status'
  const payload = jsonPayload(argsIn.args)
  if (
    !Object.keys(payload).length &&
    typeof argsIn.args === 'string' &&
    argsIn.args.trim() &&
    argsIn.args.trim() !== '{}'
  )
    return toolError('invalid_params', {
      message: 'OP ' + op + ' 失败 · args 不是合法 JSON 对象',
      next_action: 'args 传 JSON 对象，例如 {"family":"audit"}',
    })
  if (op === 'report' && argsIn.path) payload.path = text(argsIn.path)
  const body = planRequestBody(op, argsIn, payload, routed)
  const r = await gatewayPost(binding.client, '/plan', body, T.plan)
  const lt = leasedText(r)
  if (lt) return { text: lt }
  if (!r || r.ok !== true)
    return toolError('backend_error', {
      message: 'OP ' + op + ' 失败 · ' + text(r.error || r.raw || 'unknown'),
      next_action: '检查 /plan op 名与参数；不确定先 blender_op action=plan op=catalog',
    })
  const shown =
    available && ['catalog', 'shape_draft', 'shape_plan', 'shape_help'].includes(op)
      ? shapePlanPresentation(op, r.result, available())
      : r.result
  return await finishPlanResponse(ctx, op, shown, argsIn)
}
