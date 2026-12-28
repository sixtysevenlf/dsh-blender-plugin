import {
  isValidRequestId,
  normalizeRequestId,
  normalizeObservationContext,
} from '#shared/observability/context.js'
import { sanitizeTraceback } from '#shared/observability/redact.js'
import type { EventLogger, LogFields, ObservationContext } from '#shared/observability/types.js'
import type { CallerIdentity } from '../core/sessions/types.js'

export type HttpOutcome = 'success' | 'http_error' | 'business_error' | 'stream_failed' | 'aborted'

export interface InFlightObservation {
  requestId: string
  method: string
  route: string
  startedAt: number
  lastProgressAt: number
  streaming: boolean
  hbMs: number | null
}

export interface FinalHttpObservation {
  requestId: string
  method: string
  route: string
  status: number | null
  outcome: HttpOutcome
  durationMs: number
  errorCode?: string
  startedAt: number
  lastProgressAt: number
  streaming: boolean
  hbMs: number | null
  caller: ObservationContext
  reason?: string
}

export interface ObservationRegistry {
  register(entry: InFlightObservation): void
  remove(requestId: string): void
  snapshot(): InFlightObservation[]
}

export function createObservationRegistry(options?: {
  onChange?: (entries: InFlightObservation[]) => void
}): ObservationRegistry {
  const entries = new Map<string, InFlightObservation>()
  const notify = (): void => {
    try {
      options?.onChange?.([...entries.values()].map((e) => ({ ...e })))
    } catch {
      /* observation metrics hooks must not throw */
    }
  }
  return {
    register: (entry) => {
      entries.set(entry.requestId, { ...entry })
      notify()
    },
    remove: (requestId) => {
      entries.delete(requestId)
      notify()
    },
    snapshot: () =>
      [...entries.values()]
        .map((entry) => ({ ...entry }))
        .sort((a, b) => a.startedAt - b.startedAt || a.requestId.localeCompare(b.requestId)),
  }
}

const KNOWN_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])

export function normalizeHttpMethod(value: unknown): string {
  const method = typeof value === 'string' ? value.toUpperCase() : ''
  return KNOWN_METHODS.has(method) ? method : 'OTHER'
}

export function resolveRequestId(headerValue: unknown): string {
  if (isValidRequestId(headerValue)) return headerValue
  return normalizeRequestId(undefined)
}

export interface CreateHttpObservationOptions {
  requestId: string
  method: string
  route: string
  logger?: EventLogger
  registry?: ObservationRegistry
  onFinalize?: (obs: FinalHttpObservation) => void
  now?: () => number
  caller?: CallerIdentity | null
  callerSnapshot?: object
  path?: string
}

export interface HttpObservation {
  readonly requestId: string
  readonly method: string
  readonly route: string
  readonly startedAt: number
  setRoute(route: string): void
  attachResponse(res: unknown): boolean
  isResponseAttached(): boolean
  recordResponse(code: number, body: unknown): void
  startStream(hbMs: number): void
  markStreamProgress(): void
  recordStreamResult(body: unknown): void
  markStreamFailure(error: unknown, errorCode?: string): void
  markAborted(): void
  hasResponded(): boolean
  isFinalized(): boolean
  finalize(): boolean
  finishDetached(): boolean
  logEvent(level: 'debug' | 'info' | 'warn' | 'error', event: string, fields?: LogFields): void
  currentStatus(): number | null
  currentOutcome(): HttpOutcome | null
  snapshot(): FinalHttpObservation
}

function errorCodeOf(body: unknown): string | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined
  const record = body as Record<string, unknown>
  if (typeof record.code === 'string' && record.code) return record.code.slice(0, 128)
  if (record.ok === false && typeof record.error === 'string' && record.error)
    return record.error.slice(0, 128)
  return undefined
}

function bodyIsFailure(body: unknown): boolean {
  return (
    !!body &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    (body as Record<string, unknown>).ok === false
  )
}

function callerContext(
  caller: CallerIdentity | null,
  snapshot: object | undefined,
): ObservationContext {
  const values: Record<string, unknown> = {}
  if (snapshot) {
    const raw = snapshot as Record<string, unknown>
    values.hostId = raw.hostId
    values.sessionId = raw.dshSessionId
    values.agentId = raw.agentId
    values.agentRole = raw.agentRole
    values.parentAgentId = raw.parentAgentId
    values.callId = raw.callId
    values.turnId = raw.turnId
  }
  if (caller) {
    values.hostId = caller.hostId
    values.sessionId = caller.dshSessionId
    values.agentId = caller.agentId
    values.agentRole = caller.role
    values.parentAgentId = caller.parentAgentId
    values.callId = caller.callId
    values.turnId = caller.turnId
  }
  return normalizeObservationContext(values)
}

function callerLogFields(caller: ObservationContext): LogFields {
  const fields: LogFields = {}
  for (const key of [
    'hostId',
    'sessionId',
    'agentId',
    'agentRole',
    'parentAgentId',
    'callId',
    'turnId',
  ] as const) {
    const value = caller[key]
    if (value) fields[key] = value
  }
  return fields
}

interface ObserveState {
  requestId: string
  method: string
  route: string
  startedAt: number
  lastProgressAt: number
  now: () => number
  logger?: EventLogger
  registry?: ObservationRegistry
  onFinalize?: (obs: FinalHttpObservation) => void
  caller: ObservationContext
  path?: string
  status: number | null
  responded: boolean
  streaming: boolean
  hbMs: number | null
  streamFailure: boolean
  aborted: boolean
  business: boolean
  errorCode?: string
  reason?: string
  finalized: boolean
  attached: boolean
}

function currentOutcome(state: ObserveState): HttpOutcome {
  if (state.aborted) return 'aborted'
  if (state.streamFailure) return 'stream_failed'
  if (state.status !== null && state.status >= 400) return 'http_error'
  if (state.business) return 'business_error'
  return 'success'
}

function finalObservation(state: ObserveState): FinalHttpObservation {
  const outcome = currentOutcome(state)
  const reason =
    state.reason ??
    (outcome === 'stream_failed' ? 'stream_failed' : outcome === 'aborted' ? 'aborted' : undefined)
  const final: FinalHttpObservation = {
    requestId: state.requestId,
    method: state.method,
    route: state.route,
    status: state.status,
    outcome,
    durationMs: Math.max(0, Math.round(state.now() - state.startedAt)),
    startedAt: state.startedAt,
    lastProgressAt: state.lastProgressAt,
    streaming: state.streaming,
    hbMs: state.hbMs,
    caller: state.caller,
    ...(state.errorCode ? { errorCode: state.errorCode } : {}),
    ...(reason ? { reason } : {}),
  }
  return final
}

function logCompleted(state: ObserveState, final: FinalHttpObservation): void {
  if (!state.logger) return
  const fields: LogFields = {
    requestId: final.requestId,
    method: final.method,
    route: final.route,
    status: final.status,
    outcome: final.outcome,
    durationMs: final.durationMs,
    ...(final.errorCode ? { errorCode: final.errorCode } : {}),
    ...(final.reason ? { reason: final.reason } : {}),
    ...callerLogFields(final.caller),
  }
  if (state.path) fields.path = state.path.slice(0, 256)
  const level =
    final.outcome === 'success'
      ? 'info'
      : final.outcome === 'http_error' && final.status !== null && final.status < 500
        ? 'warn'
        : final.outcome === 'business_error'
          ? 'warn'
          : 'error'
  try {
    state.logger[level]('http_request_completed', fields)
  } catch {
    /* logging must never affect requests */
  }
}

function finalizeState(state: ObserveState): boolean {
  if (state.finalized) return false
  state.finalized = true
  const final = finalObservation(state)
  state.registry?.remove(state.requestId)
  if (final.outcome === 'aborted' && state.logger) {
    try {
      state.logger.error('http_aborted', {
        requestId: final.requestId,
        route: final.route,
        method: final.method,
        durationMs: final.durationMs,
        ...(final.status !== null ? { status: final.status } : {}),
        ...callerLogFields(final.caller),
      })
    } catch {
      /* ignore */
    }
  }
  logCompleted(state, final)
  try {
    state.onFinalize?.(final)
  } catch {
    /* observation hook must never throw */
  }
  return true
}

function onResponseFinish(state: ObserveState, res: unknown): void {
  const r = res as { writableFinished?: boolean; writableEnded?: boolean }
  if (!r || r.writableFinished === true || r.writableEnded === true) {
    finalizeState(state)
    return
  }
  state.aborted = true
  finalizeState(state)
}

function attachToResponse(state: ObserveState, res: unknown): boolean {
  const r = res as {
    once?: (name: string, listener: () => void) => unknown
    on?: (name: string, listener: () => void) => unknown
  }
  if (!r || typeof r.once !== 'function') return false
  let finished = false
  r.once('finish', () => {
    finished = true
    finalizeState(state)
  })
  r.once('close', () => {
    if (!finished) onResponseFinish(state, res)
  })
  r.once('error', () => {
    if (finished) return
    if (state.streaming) state.streamFailure = true
    else state.aborted = true
    finalizeState(state)
  })
  return true
}

function recordBody(state: ObserveState, code: number, body: unknown): void {
  state.status = code
  state.responded = true
  state.lastProgressAt = state.now()
  const codeValue = errorCodeOf(body)
  if (codeValue) state.errorCode = codeValue
  if (code >= 400) {
    state.business = false
  } else if (bodyIsFailure(body)) {
    state.business = true
  } else {
    state.business = false
  }
}

function logEventState(
  state: ObserveState,
  level: 'debug' | 'info' | 'warn' | 'error',
  event: string,
  fields: LogFields = {},
): void {
  if (!state.logger) return
  try {
    state.logger[level](event, {
      requestId: state.requestId,
      route: state.route,
      method: state.method,
      ...callerLogFields(state.caller),
      ...fields,
    })
  } catch {
    /* ignore */
  }
}

function initialState(options: CreateHttpObservationOptions): ObserveState {
  const now = options.now ?? (() => Date.now())
  const startedAt = now()
  return {
    requestId: options.requestId,
    method: normalizeHttpMethod(options.method),
    route: options.route,
    startedAt,
    lastProgressAt: startedAt,
    now,
    logger: options.logger,
    registry: options.registry,
    onFinalize: options.onFinalize,
    caller: callerContext(options.caller ?? null, options.callerSnapshot),
    path: options.path,
    status: null,
    responded: false,
    streaming: false,
    hbMs: null,
    streamFailure: false,
    aborted: false,
    business: false,
    finalized: false,
    attached: false,
  }
}

export function createHttpObservation(options: CreateHttpObservationOptions): HttpObservation {
  const state = initialState(options)
  const touchRegistry = (): void => {
    options.registry?.register({
      requestId: state.requestId,
      method: state.method,
      route: state.route,
      startedAt: state.startedAt,
      lastProgressAt: state.lastProgressAt,
      streaming: state.streaming,
      hbMs: state.hbMs,
    })
  }
  touchRegistry()
  return {
    get requestId() {
      return state.requestId
    },
    get method() {
      return state.method
    },
    get route() {
      return state.route
    },
    get startedAt() {
      return state.startedAt
    },
    setRoute: (route) => {
      state.route = route
      touchRegistry()
    },
    attachResponse: (res) => {
      const ok = attachToResponse(state, res)
      state.attached = ok
      return ok
    },
    isResponseAttached: () => state.attached,
    recordResponse: (code, body) => {
      if (state.responded) return
      recordBody(state, code, body)
      touchRegistry()
    },
    startStream: (hbMs) => {
      state.streaming = true
      state.hbMs = hbMs
      state.status = 200
      state.responded = true
      state.lastProgressAt = state.now()
      touchRegistry()
    },
    markStreamProgress: () => {
      state.lastProgressAt = state.now()
      touchRegistry()
    },
    recordStreamResult: (body) => {
      state.status = 200
      state.responded = true
      state.lastProgressAt = state.now()
      if (bodyIsFailure(body)) {
        state.business = true
        const code = errorCodeOf(body)
        if (code) state.errorCode = code
      } else {
        state.business = false
      }
      touchRegistry()
    },
    markStreamFailure: (_error, errorCode) => {
      state.streaming = true
      state.status = 200
      state.streamFailure = true
      state.responded = true
      state.lastProgressAt = state.now()
      if (errorCode) state.errorCode = errorCode
      touchRegistry()
    },
    markAborted: () => {
      state.aborted = true
      touchRegistry()
    },
    hasResponded: () => state.responded,
    isFinalized: () => state.finalized,
    finalize: () => finalizeState(state),
    finishDetached: () => finalizeState(state),
    logEvent: (level, event, fields) => logEventState(state, level, event, fields),
    currentStatus: () => state.status,
    currentOutcome: () => (state.finalized ? currentOutcome(state) : null),
    snapshot: () => finalObservation(state),
  }
}

export function safeTraceback(error: unknown, max = 4000): string {
  if (error instanceof Error) return sanitizeTraceback(error.stack || error.message, max)
  return sanitizeTraceback(String(error), max)
}

export function safeErrorMessage(error: unknown, max = 512): string {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  return raw.slice(0, max)
}

export function logAbortedEvent(obs: HttpObservation, extra: LogFields = {}): void {
  obs.logEvent('error', 'http_aborted', {
    outcome: 'aborted',
    ...extra,
  })
}
