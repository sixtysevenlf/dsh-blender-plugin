/** Host-side RPC diagnostics wrapper, ui-event receiver, and runtime surface loader. */
import { randomUUID } from 'node:crypto'
import {
  classifyHostRpcEndpoint,
  logRpcRegistrationFailure,
  withRpcDiagnostics,
  type HostRpcEndpoint,
  type RpcHandler,
} from '#shared/observability/rpc.js'
import { clipText } from '#shared/observability/bound.js'
import { redactText, sanitizeTraceback } from '#shared/observability/redact.js'
import type { EventLogger } from '#shared/observability/types.js'
import { isRecord } from '../contracts/dynamic.js'

export const UI_EVENT_MAX_BYTES = 16384
export const UI_EVENT_MAX_ACCEPTED = 20
export const UI_EVENT_WINDOW_MS = 10000
export const RUNTIME_RPC_CHANNEL = '/dsh-blender-runtime'
export const HOST_RPC_CHANNEL = '/dsh-blender'

const PHASES = new Set(['render', 'event', 'rpc', 'unhandled', 'promise'])
const ALLOWED_FIELDS = new Set([
  'view',
  'action',
  'phase',
  'errorName',
  'message',
  'stack',
  'clientRequestId',
])
const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/
const ALLOWED_ENDPOINTS = new Set([
  'virtual-gui',
  'dnn',
  'web',
  'permission',
  'ui-event',
  'runtime',
  'other',
])

interface RpcFailure {
  ok: false
  error: { code: string; message: string; details: Record<string, unknown> }
}

interface RpcSuccess<T = unknown> {
  ok: true
  value: T
}

export interface HostDiagnosticsOptions {
  logger?: EventLogger
  now?: () => number
  nextRequestId?: () => string
  classify?: (endpoint: unknown, payload: unknown) => { endpoint: string; op: string }
}

export type UiEventOptions = HostDiagnosticsOptions

function failure(code: string, message: string, details: Record<string, unknown> = {}): RpcFailure {
  return { ok: false, error: { code, message, details: { ...details } } }
}

function boundedText(value: string, max: number): string {
  return clipText(redactText(value), max).value
}

function safeGeneratedRequestId(option?: () => string): string {
  const candidate = (() => {
    try {
      return typeof option === 'function' ? String(option() ?? '') : ''
    } catch {
      return ''
    }
  })()
  if (REQUEST_ID_RE.test(candidate)) return candidate
  return 'req-' + randomUUID()
}

function ownerPeer(peer: unknown): boolean {
  const principal = isRecord(peer) ? peer.principal : undefined
  return isRecord(principal) && principal.kind === 'owner'
}

interface ValidatedUiEvent {
  view: string
  action: string
  phase: string
  errorName: string
  message: string
  stack: string
  clientRequestId?: string
}

function validateFieldString(
  payload: Record<string, unknown>,
  key: string,
  max: number,
  allowEmpty: boolean,
): string | null {
  const value = payload[key]
  if (typeof value !== 'string') return null
  if (!allowEmpty && value.length === 0) return null
  if (value.length > max) return null
  return value
}

function validateUiEventPayload(
  payload: unknown,
): { ok: true; value: ValidatedUiEvent } | { ok: false; failure: RpcFailure } {
  if (!isRecord(payload))
    return { ok: false, failure: failure('invalid_params', 'ui-event payload must be an object') }
  for (const key of Object.keys(payload)) {
    if (!ALLOWED_FIELDS.has(key)) {
      return {
        ok: false,
        failure: failure('invalid_params', 'ui-event has unknown field: ' + boundedText(key, 64)),
      }
    }
  }
  const view = validateFieldString(payload, 'view', 128, false)
  const action = validateFieldString(payload, 'action', 128, false)
  const errorName = validateFieldString(payload, 'errorName', 128, false)
  const message = validateFieldString(payload, 'message', 2048, true)
  const phase = validateFieldString(payload, 'phase', 64, false)
  if (view === null || action === null || errorName === null || message === null) {
    return {
      ok: false,
      failure: failure('invalid_params', 'ui-event has missing or invalid fields'),
    }
  }
  if (phase === null || !PHASES.has(phase)) {
    return { ok: false, failure: failure('invalid_params', 'ui-event phase is invalid') }
  }
  let stack = ''
  if (payload.stack !== undefined) {
    if (typeof payload.stack !== 'string' || payload.stack.length > 4000) {
      return { ok: false, failure: failure('invalid_params', 'ui-event stack is invalid') }
    }
    stack = payload.stack
  }
  let clientRequestId: string | undefined
  if (payload.clientRequestId !== undefined) {
    if (
      typeof payload.clientRequestId !== 'string' ||
      !REQUEST_ID_RE.test(payload.clientRequestId)
    ) {
      return {
        ok: false,
        failure: failure('invalid_params', 'ui-event clientRequestId is invalid'),
      }
    }
    clientRequestId = payload.clientRequestId
  }
  return {
    ok: true,
    value: {
      view: boundedText(view, 128),
      action: boundedText(action, 128),
      phase,
      errorName: boundedText(errorName, 128),
      message: boundedText(message, 2048),
      stack: sanitizeTraceback(stack, 4000),
      clientRequestId,
    },
  }
}

interface RateState {
  accepted: number[]
}
const limiterByOptions = new WeakMap<object, RateState>()
const defaultLimiter: RateState = { accepted: [] }

function limiterFor(options: UiEventOptions): RateState {
  if (!options || typeof options !== 'object') return defaultLimiter
  let state = limiterByOptions.get(options)
  if (!state) {
    state = { accepted: [] }
    limiterByOptions.set(options, state)
  }
  return state
}

/** Test helper: reset all ui-event rate limiter state. */
export function resetUiEventRateLimitForTests(): void {
  defaultLimiter.accepted.length = 0
}

/** Owner-only browser ui-event receiver; validates, sanitizes, rate-limits and logs. */
export function handleUiDiagnosticsEvent(
  payload: unknown,
  peer: unknown,
  options: UiEventOptions = {},
): RpcSuccess<{ logged: boolean; requestId: string; reason?: string }> | RpcFailure {
  if (!ownerPeer(peer)) {
    return failure('forbidden', 'ui-event is owner-only')
  }
  let json: string
  try {
    const serialized = JSON.stringify(payload)
    if (typeof serialized !== 'string') {
      return failure('invalid_params', 'ui-event payload must be an object')
    }
    json = serialized
  } catch {
    return failure('invalid_params', 'ui-event payload is not serializable')
  }
  if (Buffer.byteLength(json, 'utf8') > UI_EVENT_MAX_BYTES) {
    return failure('invalid_params', 'ui-event payload exceeds 16384 bytes')
  }
  const validated = validateUiEventPayload(payload)
  if (!validated.ok) return validated.failure
  const value = validated.value
  const requestId = value.clientRequestId ?? safeGeneratedRequestId(options.nextRequestId)
  let now = Date.now()
  try {
    const injected = options.now?.()
    if (typeof injected === 'number' && Number.isFinite(injected)) now = injected
  } catch {
    now = Date.now()
  }
  const state = limiterFor(options)
  state.accepted = state.accepted.filter((time) => now - time < UI_EVENT_WINDOW_MS)
  if (state.accepted.length >= UI_EVENT_MAX_ACCEPTED) {
    return {
      ok: true,
      value: { logged: false, reason: 'rate_limited', requestId },
    }
  }
  state.accepted.push(now)
  try {
    const logger = options.logger
    if (logger) {
      logger.error('host_ui_error', {
        service: 'host',
        source: 'web-ui',
        view: value.view,
        action: value.action,
        phase: value.phase,
        errorName: value.errorName,
        message: value.message,
        stack: value.stack,
        requestId,
      })
    }
  } catch {
    /* logging must not break ui-event */
  }
  return { ok: true, value: { logged: true, requestId } }
}

/** Wrap a /dsh-blender handler with the shared diagnostic boundary. */
export function withHostRpcDiagnostics(
  handler: RpcHandler,
  options: HostDiagnosticsOptions = {},
): RpcHandler {
  return withRpcDiagnostics(handler, {
    channel: HOST_RPC_CHANNEL,
    logger: options.logger,
    now: options.now,
    nextRequestId: options.nextRequestId,
    classify: (endpoint, payload) => {
      const raw = options.classify
        ? options.classify(endpoint, payload)
        : classifyHostRpcEndpoint(endpoint, payload)
      const safeEndpoint =
        typeof raw?.endpoint === 'string' && ALLOWED_ENDPOINTS.has(raw.endpoint)
          ? (raw.endpoint as HostRpcEndpoint)
          : 'other'
      const op = typeof raw?.op === 'string' && raw.op.trim() ? boundedText(raw.op, 128) : 'unknown'
      return { endpoint: safeEndpoint, op }
    },
  })
}

export interface RuntimeSurfaceOptions {
  logger?: EventLogger
  now?: () => number
  loader: () => Promise<unknown> | unknown
  runtimeDeps?: Record<string, unknown>
}

/** Load and register the runtime RPC channel, logging resolve/register failures. */
export function registerRuntimeRpcSurface(
  ctx: unknown,
  binding: unknown,
  options: RuntimeSurfaceOptions,
): () => void {
  let disposed = false
  let registration: { dispose?: () => void } | null = null
  const channel = RUNTIME_RPC_CHANNEL
  void (async () => {
    let mod: unknown
    try {
      mod = await options.loader()
    } catch (error) {
      logRpcRegistrationFailure({ logger: options.logger, channel, stage: 'resolve', error })
      return
    }
    if (disposed) return
    if (!isRecord(mod) && typeof mod !== 'function') {
      logRpcRegistrationFailure({
        logger: options.logger,
        channel,
        stage: 'resolve',
        errorName: 'TypeError',
        message: 'runtime RPC module missing registerRuntimeRpc',
      })
      return
    }
    const register = (mod as { registerRuntimeRpc?: unknown }).registerRuntimeRpc
    if (typeof register !== 'function') {
      logRpcRegistrationFailure({
        logger: options.logger,
        channel,
        stage: 'resolve',
        errorName: 'TypeError',
        message: 'runtime RPC module missing registerRuntimeRpc',
      })
      return
    }
    try {
      const deps = {
        ...(options.runtimeDeps ?? {}),
        logger: options.logger,
        rpcNow: options.now,
      }
      const loaded = (register as (c: unknown, b: unknown, d: unknown) => { dispose?: () => void })(
        ctx,
        binding,
        deps,
      )
      if (disposed) {
        try {
          loaded?.dispose?.()
        } catch {
          /* dispose must not throw */
        }
      } else {
        registration = loaded
      }
    } catch (error) {
      logRpcRegistrationFailure({ logger: options.logger, channel, stage: 'register', error })
    }
  })()
  return () => {
    if (disposed) return
    disposed = true
    try {
      registration?.dispose?.()
    } catch {
      /* cleanup must not break shutdown */
    }
  }
}
