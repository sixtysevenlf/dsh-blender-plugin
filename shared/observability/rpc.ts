/** Shared RPC observation wrapper: no src/ or runtime/ business imports. */
import { randomUUID } from 'node:crypto'
import { clipText } from './bound.js'
import { redactText } from './redact.js'
import type { EventLogger, LogFields } from './types.js'

export type RpcHandler = (
  endpoint: string,
  payload: unknown,
  signal?: unknown,
  peer?: unknown,
) => unknown | Promise<unknown>

export interface RpcDiagnosticsOptions {
  channel: '/dsh-blender' | '/dsh-blender-runtime' | string
  logger?: EventLogger
  now?: () => number
  classify: (endpoint: unknown, payload: unknown) => { endpoint: string; op: string }
  nextRequestId?: () => string
}

export type HostRpcEndpoint =
  'virtual-gui' | 'dnn' | 'web' | 'permission' | 'ui-event' | 'runtime' | 'other'

const HOST_RPC_ENDPOINTS = new Set([
  'virtual-gui',
  'dnn',
  'web',
  'permission',
  'ui-event',
  'runtime',
])
const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/

const NOOP_LOGGER: EventLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => NOOP_LOGGER,
  whenReady: async () => true,
  flush: async () => true,
  close: async () => {},
  status: () => ({
    service: 'host',
    ready: false,
    degraded: true,
    dir: null,
    file: null,
    level: 'info',
    maxBytes: 0,
    keep: 0,
    lastError: null,
  }),
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function safeString(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  try {
    return String(value)
  } catch {
    return ''
  }
}

function safeRequestId(next: (() => string) | undefined): string {
  const candidate = (() => {
    try {
      return typeof next === 'function' ? safeString(next()) : ''
    } catch {
      return ''
    }
  })()
  if (REQUEST_ID_RE.test(candidate)) return candidate
  return 'req-' + randomUUID()
}

function bounded(value: unknown, max = 128): string {
  const redacted = redactText(safeString(value))
  return clipText(redacted, max).value
}

function safeLog(
  logger: EventLogger | undefined,
  level: 'info' | 'warn' | 'error',
  event: string,
  fields: LogFields,
): void {
  try {
    const target = logger ?? NOOP_LOGGER
    target[level](event, fields)
  } catch {
    /* diagnostics must never break the RPC path */
  }
}

function classifyForLog(
  options: RpcDiagnosticsOptions,
  endpoint: unknown,
  payload: unknown,
): { endpoint: string; op: string } {
  let classified: { endpoint: string; op: string }
  try {
    classified = options.classify(endpoint, payload)
  } catch {
    classified = { endpoint: 'other', op: 'unknown' }
  }
  const endpointName =
    typeof classified.endpoint === 'string' && HOST_RPC_ENDPOINTS.has(classified.endpoint)
      ? classified.endpoint
      : 'other'
  const opName =
    typeof classified.op === 'string' && classified.op.trim()
      ? bounded(classified.op, 128)
      : 'unknown'
  return { endpoint: endpointName, op: opName }
}

function clockFor(options: RpcDiagnosticsOptions): { started: number; durationMs(): number } {
  const now = options.now ?? (() => Date.now())
  const startedWall = Date.now()
  let base = 0
  try {
    base = now()
  } catch {
    base = 0
  }
  return {
    started: startedWall,
    durationMs: () => {
      try {
        const current = now()
        const delta = Number.isFinite(base) && Number.isFinite(current) ? current - base : 0
        return Math.max(0, Math.round(delta))
      } catch {
        return Math.max(0, Date.now() - startedWall)
      }
    },
  }
}

function failureFields(
  result: Record<string, unknown>,
  requestId: string,
): { fields: LogFields; response: unknown } {
  const error = isRecord(result.error) ? result.error : {}
  const code =
    typeof error.code === 'string' && error.code
      ? bounded(error.code, 128)
      : typeof result.code === 'string' && result.code
        ? bounded(result.code, 128)
        : 'rpc_failed'
  const message = bounded(
    typeof error.message === 'string'
      ? error.message
      : typeof result.message === 'string'
        ? result.message
        : safeString(result.error),
    512,
  )
  const fields: LogFields = {
    outcome: 'failure',
    errorCode: code,
    ...(message ? { message } : {}),
  }
  if (!isRecord(result.error)) return { fields, response: result }
  const details = isRecord(result.error.details) ? { ...result.error.details } : {}
  details.requestId = requestId
  return {
    fields,
    response: { ...result, error: { ...result.error, details } },
  }
}

export function withRpcDiagnostics(
  handler: RpcHandler,
  options: RpcDiagnosticsOptions,
): RpcHandler {
  return async (endpoint, payload, signal, peer) => {
    const requestId = safeRequestId(options.nextRequestId)
    const clock = clockFor(options)
    const classified = classifyForLog(options, endpoint, payload)
    const baseFields: LogFields = {
      channel: options.channel,
      endpoint: classified.endpoint,
      op: classified.op,
      requestId,
    }
    let result: unknown
    try {
      result = await handler(endpoint, payload, signal, peer)
    } catch (error) {
      const message = bounded(error instanceof Error ? error.message : safeString(error), 512)
      safeLog(options.logger, 'error', 'host_rpc_completed', {
        ...baseFields,
        outcome: 'exception',
        durationMs: clock.durationMs(),
        errorCode: 'internal_error',
        message,
      })
      return {
        ok: false,
        error: {
          code: 'internal_error',
          message: 'internal RPC error',
          details: { requestId },
        },
      }
    }
    if (isRecord(result) && result.ok === false) {
      const { fields, response } = failureFields(result, requestId)
      safeLog(options.logger, 'warn', 'host_rpc_completed', {
        ...baseFields,
        ...fields,
        durationMs: clock.durationMs(),
      })
      return response
    }
    safeLog(options.logger, 'info', 'host_rpc_completed', {
      ...baseFields,
      outcome: 'success',
      durationMs: clock.durationMs(),
    })
    return result
  }
}

export interface RegistrationFailureInput {
  logger?: EventLogger
  channel: string
  stage: 'resolve' | 'register' | 'unavailable'
  error?: unknown
  errorName?: string
  message?: string
}

export function logRpcRegistrationFailure(input: RegistrationFailureInput): void {
  const error = input.error
  const errorName = bounded(
    input.errorName ||
      (error && typeof error === 'object' && 'name' in error
        ? safeString((error as { name?: unknown }).name)
        : '') ||
      'Error',
    128,
  )
  const message = bounded(
    input.message ||
      (error instanceof Error
        ? error.message
        : error && typeof error === 'object' && 'message' in error
          ? safeString((error as { message?: unknown }).message)
          : safeString(error)) ||
      'registration failed',
    512,
  )
  safeLog(input.logger, 'error', 'host_rpc_registration_failed', {
    service: 'host',
    channel: bounded(input.channel, 128),
    stage: input.stage,
    errorName,
    message,
  })
}

export function classifyHostRpcEndpoint(
  endpoint: unknown,
  payload: unknown,
): { endpoint: HostRpcEndpoint; op: string } {
  const ep = typeof endpoint === 'string' && HOST_RPC_ENDPOINTS.has(endpoint) ? endpoint : 'other'
  const body = isRecord(payload) ? payload : {}
  const rawOp =
    typeof body.op === 'string' && body.op.trim()
      ? body.op
      : typeof body.method === 'string' && body.method.trim()
        ? body.method
        : 'unknown'
  const op = rawOp === 'unknown' ? 'unknown' : bounded(rawOp, 128)
  return { endpoint: ep as HostRpcEndpoint, op }
}
