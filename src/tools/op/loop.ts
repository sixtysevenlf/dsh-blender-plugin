/** loop 执行层：GUI timers 通道与无头 worker session 通道。 */
import { T } from '../../constants.js'
import { ensureGateway } from '../shared/gateway.js'
import { gatewayPost } from '../../gateway-client/index.js'
import { leasedText } from '../../gateway-client/payload.js'
import { asRecord, text } from '../../contracts/dynamic.js'
import { redactSecrets, toolError } from '../errors.js'
import { loopResultText, loopSessionError, loopSessionText } from './loop-response.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

export async function executeLoop(
  binding: GatewayBinding,
  args: Record<string, unknown>,
  routed: { sessionId?: string; instanceId?: string } = {},
): Promise<unknown> {
  const unavailable = await ensureGateway(binding)
  if (unavailable) return unavailable
  const op = text(args.op) || 'status'
  const target = text(args.target) || 'gui'
  if (target === 'session') return loopViaSession(binding, args, op)
  return loopGui(binding, args, op, routed)
}

async function loopViaSession(
  binding: GatewayBinding,
  args: Record<string, unknown>,
  op: string,
): Promise<unknown> {
  const nm = text(args.session) || 'dsh-loop'
  const st = await gatewayPost(
    binding.client,
    '/worker',
    { op: 'start', name: nm, preload: 'runner', engine: 'workbench', warmup: true, isolated: true },
    T.loop,
  )
  if (!st || st.ok !== true)
    return toolError('backend_error', {
      message: 'LOOP session 启动失败 · ' + text(st.error || st.raw || 'unknown'),
      next_action: '先让宿主启动内部 worker（或改用 GUI 通道 target=gui）',
    })
  const code = buildSessionCode(op, args)
  const r = await gatewayPost(
    binding.client,
    '/worker',
    { op: 'exec', name: nm, code: code, isolated: true },
    T.loop,
  )
  const rr = asRecord(r.result)
  if (!r || r.ok !== true)
    return toolError('backend_error', {
      message: loopSessionError(op, nm, redactSecrets(text(r.error || rr.error || 'unknown'))),
      next_action: '用 blender_op action=loop op=status 检查会话；必要时重新 op=start',
    })
  return { text: loopSessionText(op, nm, rr.result || rr || r) }
}

/** 按 op 生成 session 通道要执行的那段 Python（内层 JSON 双重编码，与旧实现逐字一致）。 */
function buildSessionCode(op: string, args: Record<string, unknown>): string {
  const specJ = JSON.stringify(JSON.stringify(args.spec || {}))
  const nl = String.fromCharCode(10)
  return op === 'start'
    ? 'import json as _json' +
        nl +
        '_s = _json.loads(' +
        specJ +
        ')' +
        nl +
        '_r = K.api("kernel.runner")["sync"](_s)' +
        nl +
        'print("HEADLESS " + (_r if isinstance(_r, str) else _json.dumps(_r, ensure_ascii=False)))'
    : op === 'status'
      ? 'print("HEADLESS " + K.api("kernel.runner")["status"](' +
        String(Number(args.history || 8)) +
        ', ' +
        String(Number(args.board || 0)) +
        '))'
      : op === 'board'
        ? 'print("HEADLESS " + K.api("kernel.runner")["board"](' +
          String(Number(args.limit || 10)) +
          ', ' +
          (args.groups === false ? 'False' : 'True') +
          '))'
        : op === 'export'
          ? 'print("HEADLESS " + K.api("kernel.runner")["export"](' +
            JSON.stringify(args.path ? text(args.path) : null) +
            ', ' +
            String(Number(args.top || 1)) +
            ', ' +
            (args.include_variants ? 'True' : 'False') +
            ', ' +
            JSON.stringify(text(args.note)) +
            '))'
          : op === 'stop'
            ? 'print("HEADLESS " + K.api("kernel.runner")["stop"]())'
            : op === 'bench'
              ? 'print("HEADLESS " + K.api("kernel.runner")["bench"](' +
                String(Number(args.iterations || 5000)) +
                '))'
              : 'print("HEADLESS " + K.api("kernel.runner")["help"]())'
}

async function loopGui(
  binding: GatewayBinding,
  args: Record<string, unknown>,
  op: string,
  routed: { sessionId?: string; instanceId?: string } = {},
): Promise<unknown> {
  const payload: Record<string, unknown> = {
    op: op,
    write_scope: text(args.write_scope).trim() || 'exclusive',
    spec: args.spec || {},
    history: args.history || 8,
    board: args.board || 0,
    limit: args.limit || 10,
    groups: !(args.groups === false),
    path: args.path,
    top: args.top || 1,
    include_variants: !!args.include_variants,
    note: args.note || '',
    iterations: args.iterations || 5000,
  }
  if (routed.sessionId) payload.sessionId = routed.sessionId
  if (routed.instanceId) payload.instanceId = routed.instanceId
  const r = await gatewayPost(binding.client, '/loop', payload, T.loop)
  const lt = leasedText(r)
  if (lt) return { text: lt }
  if (!r || r.ok !== true)
    return toolError('backend_error', {
      message: 'LOOP ' + op + ' 失败 · ' + text(r.error || r.raw || 'unknown'),
      next_action: '用 blender_op action=loop op=status 检查会话',
    })
  return { text: loopResultText(op, r.result) }
}
