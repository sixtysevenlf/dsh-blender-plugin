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
import { bindingControlFor } from './gateway-binding.js'
import type { GatewayClient } from '../gateway-client/index.js'
import { parseOccupancySnapshot, portSwitchContextFor, runPortSwitch } from './port-switch.js'

interface WebRpcFailure {
  ok: false
  error: { code: string; message: string; details: Record<string, unknown> }
}

interface WebRpcSuccess {
  ok: true
  value: unknown
}

type WebOp =
  | 'host-state'
  | 'scene-items'
  | 'selection-latest'
  | 'selection-consume'
  | 'gateway-port-get'
  | 'gateway-port-set'

const WEB_OPS: Record<WebOp, true> = {
  'host-state': true,
  'scene-items': true,
  'selection-latest': true,
  'selection-consume': true,
  'gateway-port-get': true,
  'gateway-port-set': true,
}

const PORT_SET_FIELDS = ['port', 'confirm', 'revision'] as const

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
):
  | {
      ok: true
      query?: string
      forward?: Record<string, unknown>
      portSet?: { port: number; confirm?: boolean; revision?: string }
    }
  | WebRpcFailure {
  if (op === 'host-state' || op === 'selection-latest' || op === 'gateway-port-get') {
    const extra = extraKey(body, [])
    if (extra) return invalidField(extra, 'unexpected field')
    return { ok: true }
  }
  if (op === 'gateway-port-set') {
    const extra = extraKey(body, PORT_SET_FIELDS)
    if (extra) return invalidField(extra, 'unexpected field')
    if (
      typeof body.port !== 'number' ||
      !Number.isInteger(body.port) ||
      body.port < 1 ||
      body.port > 65535
    ) {
      return invalidField('port', 'port must be an integer between 1 and 65535')
    }
    if (body.confirm !== undefined && typeof body.confirm !== 'boolean') {
      return invalidField('confirm', 'confirm must be a boolean')
    }
    if (
      body.revision !== undefined &&
      (typeof body.revision !== 'string' || body.revision.trim().length === 0)
    ) {
      return invalidField('revision', 'revision must be a non-empty string')
    }
    return {
      ok: true,
      portSet: {
        port: body.port,
        ...(body.confirm === undefined ? {} : { confirm: body.confirm }),
        ...(body.revision === undefined ? {} : { revision: body.revision }),
      },
    }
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

async function queryOccupancyForPortGet(
  client: GatewayClient,
  hostId: string,
): Promise<
  | {
      ok: true
      occupancy: Record<string, unknown>
    }
  | {
      ok: false
      code: string
      message: string
    }
> {
  try {
    const result = await client.requestJson<Record<string, unknown>>({
      method: 'POST',
      path: '/lease',
      hostScope: { hostId },
      timeoutMs: 10_000,
      body: { action: 'switch_occupancy' },
    })
    if (!result.ok) {
      const failure = asRecord(result.failure)
      return {
        ok: false,
        code: text(failure.code) || 'gateway_unreachable',
        message: text(failure.root_cause) || text(failure.error) || 'Gateway request failed',
      }
    }
    const body = asRecord(result.value)
    if (body.ok !== true) {
      return {
        ok: false,
        code: text(body.code) || 'gateway_unreachable',
        message: text(body.root_cause) || text(body.error) || 'Gateway request failed',
      }
    }
    const occupancy = parseOccupancySnapshot(body.occupancy)
    if (!occupancy) {
      return {
        ok: false,
        code: 'gateway_unreachable',
        message: 'switch_occupancy returned an invalid snapshot',
      }
    }
    return { ok: true, occupancy: occupancy as unknown as Record<string, unknown> }
  } catch (error) {
    return {
      ok: false,
      code: 'gateway_unreachable',
      message: text(error instanceof Error ? error.message : error) || 'gateway_unreachable',
    }
  }
}

async function portGetRpc(binding: GatewayBinding): Promise<WebRpcSuccess | WebRpcFailure> {
  const context = portSwitchContextFor(binding)
  if (!context) {
    return rpcFailure('gateway_unreachable', 'host port-switch context is unavailable', {
      operation: 'gateway-port-get',
      targetPort: null,
      cause: 'missing_port_switch_context',
    })
  }
  const effective = context.effectivePort
  const base = {
    effectivePort: effective.port,
    source: effective.source,
    locked: effective.locked,
  }
  const control = bindingControlFor(binding)
  const switching =
    control?.switching() ??
    (context.inFlight
      ? {
          phase: context.inFlight.phase,
          startedAt: context.inFlight.startedAt,
          targetPort: context.inFlight.targetPort,
        }
      : null)
  if (switching) {
    return {
      ok: true,
      value: {
        ...base,
        gateway: { status: 'switching', port: effective.port, hostId: context.hostId },
      },
    }
  }
  const raw = control ? control.rawClient() : binding.client
  const occupancy = await queryOccupancyForPortGet(raw, context.hostId)
  if (occupancy.ok) {
    return {
      ok: true,
      value: {
        ...base,
        gateway: {
          status: 'ready',
          port: binding.endpoint().port,
          hostId: context.hostId,
        },
        occupancy: occupancy.occupancy,
      },
    }
  }
  if (occupancy.code === 'switch_in_progress') {
    return {
      ok: true,
      value: {
        ...base,
        gateway: { status: 'switching', port: binding.endpoint().port, hostId: context.hostId },
      },
    }
  }
  return rpcFailure('gateway_unreachable', occupancy.message, {
    operation: 'gateway-port-get',
    targetPort: null,
    cause: occupancy.message,
  })
}

async function portSetRpc(
  binding: GatewayBinding,
  payload: { port: number; confirm?: boolean; revision?: string },
): Promise<WebRpcSuccess | WebRpcFailure> {
  const result = await runPortSwitch(binding, payload)
  if (result.ok) return { ok: true, value: result.value }
  return rpcFailure(result.code, result.message, result.details)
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
  if (op === 'gateway-port-get') {
    return await portGetRpc(binding)
  }
  if (op === 'gateway-port-set') {
    const portSet = validated.ok && 'portSet' in validated ? validated.portSet : null
    if (!portSet) return invalidField('port', 'port is required')
    return await portSetRpc(binding, portSet)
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
