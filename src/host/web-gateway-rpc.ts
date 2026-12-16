/**
 * Owner-only restricted `web` endpoint for the browser surface.
 *
 * Operations are a fixed whitelist proxied to the current Gateway binding.
 * The handler never accepts arbitrary URLs or methods and never exposes the
 * Gateway client directly. Host binding switching failures pass through as
 * `switch_in_progress` and are not remapped to `gateway_unreachable`.
 */
import { asRecord, isRecord, text } from '../contracts/dynamic.js'
import type { GatewayBinding } from './gateway-binding.js'

interface WebRpcFailure {
  ok: false
  error: { code: string; message: string; details: Record<string, unknown> }
}

interface WebRpcSuccess {
  ok: true
  value: unknown
}

type WebOp = 'host-state' | 'scene-items' | 'selection-latest' | 'selection-consume'

const WEB_OPS: Record<WebOp, true> = {
  'host-state': true,
  'scene-items': true,
  'selection-latest': true,
  'selection-consume': true,
}

const CONSUME_FIELDS = ['seq', 'ok', 'how', 'reason'] as const

const ENVELOPE_KEYS = new Set([
  'ok',
  'code',
  'error',
  'hint',
  'stage',
  'http',
  'retryable',
  'root_cause',
  'fix',
  'transport',
])

function plainDetails(value: unknown): Record<string, unknown> {
  return isRecord(value) ? { ...value } : {}
}

function rpcFailure(
  code: string,
  message: string,
  details: Record<string, unknown> = {},
): WebRpcFailure {
  return { ok: false, error: { code, message, details: plainDetails(details) } }
}

function ownerPeer(peer: unknown): boolean {
  const principal = asRecord(peer).principal
  return asRecord(principal).kind === 'owner'
}

function extraKey(body: Record<string, unknown>, allowed: readonly string[]): string | null {
  for (const key of Object.keys(body)) {
    if (key === 'op') continue
    if (allowed.indexOf(key) < 0) return key
  }
  return null
}

function invalidField(field: string, reason: string): WebRpcFailure {
  return rpcFailure('invalid_params', 'invalid ' + field + ': ' + reason, { field, reason })
}

function validatePayload(
  op: WebOp,
  body: Record<string, unknown>,
): { ok: true; query?: string; forward?: Record<string, unknown> } | WebRpcFailure {
  if (op === 'host-state' || op === 'selection-latest') {
    const extra = extraKey(body, [])
    if (extra) return invalidField(extra, 'unexpected field')
    return { ok: true }
  }
  if (op === 'scene-items') {
    const extra = extraKey(body, ['q'])
    if (extra) return invalidField(extra, 'unexpected field')
    if (typeof body.q !== 'string') return invalidField('q', 'q must be a string')
    return { ok: true, query: body.q }
  }
  const extra = extraKey(body, CONSUME_FIELDS)
  if (extra) return invalidField(extra, 'unexpected field')
  const forward: Record<string, unknown> = {}
  if (Object.prototype.hasOwnProperty.call(body, 'seq')) {
    if (typeof body.seq !== 'number' || !Number.isInteger(body.seq)) {
      return invalidField('seq', 'seq must be an integer')
    }
    forward.seq = body.seq
  }
  if (Object.prototype.hasOwnProperty.call(body, 'ok')) {
    if (typeof body.ok !== 'boolean') return invalidField('ok', 'ok must be a boolean')
    forward.ok = body.ok
  }
  for (const key of ['how', 'reason'] as const) {
    if (!Object.prototype.hasOwnProperty.call(body, key)) continue
    if (typeof body[key] !== 'string') return invalidField(key, key + ' must be a string')
    forward[key] = body[key]
  }
  return { ok: true, forward }
}

function switchInProgressDetails(failure: Record<string, unknown>): Record<string, unknown> {
  const evidence = asRecord(failure.evidence)
  const source = Object.prototype.hasOwnProperty.call(evidence, 'phase') ? evidence : failure
  const details: Record<string, unknown> = {}
  const phase = text(source.phase)
  if (phase) details.phase = phase
  const startedAt = source.startedAt
  if (typeof startedAt === 'number' && Number.isFinite(startedAt)) details.startedAt = startedAt
  const targetPort = source.targetPort
  if (typeof targetPort === 'number' && Number.isFinite(targetPort)) details.targetPort = targetPort
  return details
}

function gatewayBusinessDetails(
  failure: Record<string, unknown>,
  code: string,
  status: number,
  reason: string,
): Record<string, unknown> {
  const extras: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(failure)) {
    if (ENVELOPE_KEYS.has(key)) continue
    extras[key] = value
  }
  return { ...extras, stage: 'gateway', status, reason, upstreamCode: code }
}

async function proxyWebRequest(
  binding: GatewayBinding,
  req: { method: 'GET' | 'POST'; path: string; body?: unknown },
): Promise<WebRpcSuccess | WebRpcFailure> {
  let result: Awaited<ReturnType<GatewayBinding['client']['requestJson']>>
  try {
    result = (await binding.client.requestJson(req)) as Awaited<
      ReturnType<GatewayBinding['client']['requestJson']>
    >
  } catch (error) {
    const reason = text(error instanceof Error ? error.message : error) || 'gateway_unreachable'
    return rpcFailure('gateway_unreachable', reason, { stage: 'gateway', status: 0, reason })
  }
  if (!result || typeof result !== 'object') {
    return rpcFailure('gateway_unreachable', 'Gateway returned no result', {
      stage: 'gateway',
      status: 0,
      reason: 'empty response',
    })
  }
  if (result.ok === true) return { ok: true, value: result.value }
  const failure = asRecord((result as { failure?: unknown }).failure)
  const code = text(failure.code) || 'gateway_unreachable'
  const reason = text(failure.root_cause) || text(failure.error) || code
  if (code === 'switch_in_progress') {
    return rpcFailure(
      'switch_in_progress',
      reason || 'Gateway port switch is in progress',
      switchInProgressDetails(failure),
    )
  }
  if (code === 'gateway_unreachable' || failure.transport === true) {
    return rpcFailure('gateway_unreachable', reason, {
      stage: 'gateway',
      status: 0,
      reason,
      upstreamCode: code,
    })
  }
  const status = typeof failure.http === 'number' ? failure.http : 0
  return rpcFailure(code, reason, gatewayBusinessDetails(failure, code, status, reason))
}

export async function handleWebGatewayRpc(
  payload: unknown,
  peer: unknown,
  binding: GatewayBinding,
): Promise<WebRpcSuccess | WebRpcFailure> {
  if (!ownerPeer(peer)) {
    return rpcFailure('forbidden', 'web RPC is controlled by the human owner', {
      required: 'owner',
    })
  }
  const body = asRecord(payload)
  const op = text(body.op)
  if (!isWebOp(op)) {
    return rpcFailure('invalid_params', 'unknown web op: ' + (op || '<missing>'), {
      field: 'op',
      reason: 'unknown web op',
    })
  }
  const validated = validatePayload(op, body)
  if ('ok' in validated && validated.ok === false) return validated
  if (op === 'host-state') {
    return await proxyWebRequest(binding, { method: 'GET', path: '/host/state' })
  }
  if (op === 'scene-items') {
    const query = validated.ok && 'query' in validated ? validated.query || '' : ''
    return await proxyWebRequest(binding, {
      method: 'GET',
      path: '/host/scene-items?q=' + encodeURIComponent(query),
    })
  }
  if (op === 'selection-latest') {
    return await proxyWebRequest(binding, { method: 'GET', path: '/host/selection/latest' })
  }
  return await proxyWebRequest(binding, {
    method: 'POST',
    path: '/host/selection/consume',
    body: validated.ok && 'forward' in validated ? validated.forward : {},
  })
}

function isWebOp(value: string): value is WebOp {
  return Object.prototype.hasOwnProperty.call(WEB_OPS, value)
}
