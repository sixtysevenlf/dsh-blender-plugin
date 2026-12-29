/** txn 执行层：参数收敛 → POST /txn → 文本渲染。 */
import { T } from '../../constants.js'
import { ensureGateway } from '../shared/gateway.js'
import { gatewayPost } from '../../gateway-client/index.js'
import { leasedText } from '../../gateway-client/payload.js'
import { asRecord, text } from '../../contracts/dynamic.js'
import { toolError } from '../errors.js'
import { gatewayFailure } from '../shared/session.js'
import { isFailureCode } from '#shared/protocol/failure.js'
import { formatTxn } from './txn-response.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

export async function executeTxn(
  binding: GatewayBinding,
  args: Record<string, unknown>,
): Promise<unknown> {
  const unavailable = await ensureGateway(
    binding,
    'backend_unreachable',
    '先让用户打开 Blender 并连接（blender_session action=attach），再重试。',
  )
  if (unavailable) return unavailable
  const op = text(args.op) || 'list'
  const a = buildTxnArgs(args)
  const body: Record<string, unknown> = { op: op, args: a, write_scope: 'exclusive' }
  const sessionId = text(args.session_id).trim()
  if (sessionId) body.sessionId = sessionId
  const r = await gatewayPost(binding.client, '/txn', body, T.txn)
  const lt = leasedText(r)
  if (lt) return { text: lt }
  if (!r || r.ok !== true) {
    const candidate = String(r?.code || r?.error || '')
    if (isFailureCode(candidate)) return gatewayFailure(r, 'TXN ' + op)
    return toolError('backend_error', {
      message: 'TXN ' + op + ' 失败 · ' + text(r?.error || r?.raw || 'unknown'),
      next_action: '用 blender_session action=txn op=list 查看快照',
      evidence: asRecord(r?.evidence),
      requestId: text(r?.requestId) || undefined,
      addonRequestId: text(r?.addonRequestId) || undefined,
      jobId: text(r?.jobId) || undefined,
    })
  }
  return { text: formatTxn(op, asRecord(r.result)) }
}

function buildTxnArgs(args: Record<string, unknown>): Record<string, unknown> {
  const a: Record<string, unknown> = {}
  if (args.label) a.label = text(args.label)
  if (args.note) a.note = text(args.note)
  if (args.keep) a.keep = Number(args.keep)
  if (args.into) a.into = text(args.into)
  if (typeof args.backup === 'boolean') a.backup = args.backup
  if (args.objects)
    a.objects = text(args.objects)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  return a
}
