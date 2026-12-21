/** preset 执行层：参数收敛（含 data JSON 解析）→ POST /preset → 文本渲染。 */
import { T } from '../../constants.js'
import { ensureGateway } from '../shared/gateway.js'
import { gatewayPost } from '../../gateway-client/index.js'
import { leasedText } from '../../gateway-client/payload.js'
import { asRecord, text } from '../../contracts/dynamic.js'
import { redactSecrets, toolError } from '../errors.js'
import { formatPreset } from './preset-response.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

export async function executePreset(
  binding: GatewayBinding,
  args: Record<string, unknown>,
  routed: { sessionId?: string; instanceId?: string } = {},
): Promise<unknown> {
  const unavailable = await ensureGateway(
    binding,
    'backend_unreachable',
    '确认 DSH Gateway 在运行（宿主自动启动），再重试；Gateway 只有一份，不要另起后端。',
  )
  if (unavailable) return unavailable
  const op = text(args.op) || 'list'
  const built = buildPresetArgs(args)
  if ('error' in built) return built.error
  const body: Record<string, unknown> = {
    op: op,
    args: built.args,
    write_scope: text(args.write_scope).trim() || 'exclusive',
  }
  if (routed.sessionId) body.sessionId = routed.sessionId
  if (routed.instanceId) body.instanceId = routed.instanceId
  const r = await gatewayPost(binding.client, '/preset', body, T.preset)
  const lt = leasedText(r)
  if (lt) return { text: lt }
  if (!r || r.ok !== true)
    return toolError('backend_error', {
      message: 'PRESET ' + op + ' 失败 · ' + redactSecrets(text(r.error || r.raw || 'unknown')),
      next_action: '核对 preset 数据与 op',
    })
  return { text: formatPreset(op, asRecord(r.result)) }
}

function splitList(v: unknown): string[] {
  return String(v)
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
}

export function buildPresetArgs(
  args: Record<string, unknown>,
): { args: Record<string, unknown> } | { error: unknown } {
  const a: Record<string, unknown> = {}
  if (text(args.name)) a.name = text(args.name)
  if (text(args.kind)) a.kind = text(args.kind)
  if (text(args.note)) a.note = text(args.note)
  if (text(args.path)) a.path = text(args.path)
  if (text(args.tags)) a.tags = splitList(args.tags)
  if (text(args.names)) a.names = splitList(args.names)
  if (text(args.targets)) a.targets = splitList(args.targets)
  if (args.data !== undefined && args.data !== null) {
    let parsed: unknown = args.data
    if (typeof args.data === 'string') {
      try {
        parsed = JSON.parse(args.data)
      } catch (e: unknown) {
        return {
          error: toolError('invalid_params', {
            message:
              'data 不是合法 JSON: ' + (e instanceof Error ? e.message.slice(0, 120) : 'unknown'),
            next_action: '传 JSON 对象或对象字符串，例如 data={"k":1}',
          }),
        }
      }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        error: toolError('invalid_params', {
          message: 'data 必须是 JSON 对象，不能是数组或标量',
          next_action: '传 JSON 对象或对象字符串，例如 data={"k":1}',
        }),
      }
    }
    a.data = { ...(parsed as Record<string, unknown>) }
  }
  if (args.overwrite === false) a.overwrite = false
  return { args: a }
}
