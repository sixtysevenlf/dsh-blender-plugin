/**
 * The host's single Gateway HTTP client.
 *
 * Every Gateway request from tools, TUI, DNN, headless receipts, the virtual-gui
 * panel and plugin lifecycle goes through this module: plain JSON, NDJSON streams
 * and binary frame/view responses, with caller headers, lease holder, timeouts,
 * abort handling, requestId propagation and Result/Failure decoding in one place.
 * External model downloads are not Gateway HTTP and stay in the DNN download module.
 */
import { randomUUID } from 'node:crypto'
import { ABORT_HINT, HOLDER } from '../constants.js'
import { asRecord, isRecord } from '../contracts/dynamic.js'
import {
  callerHeaders,
  execSignal,
  delegationHeader,
  recordAttemptRequestId,
} from '../contracts/exec-context.js'
import { failure, isFailureCode } from '#shared/protocol/failure.js'
import type { Failure } from '#shared/protocol/failure.js'
import { sanitizeRaw } from '#shared/observability/redact.js'
import { parseBackendBody } from './payload.js'

export type HealthPayload = Record<string, unknown>
export type GatewayResult<T> = { ok: true; value: T } | { ok: false; failure: Failure }

export type HealthProbeReason =
  'timeout' | 'connect' | 'http_status' | 'malformed' | 'unknown_occupant'

export interface HealthProbeSuccess {
  ok: true
  payload: HealthPayload
  status: number
  contentType?: string
  durationMs: number
  requestId: string
}

export interface HealthProbeFailure {
  ok: false
  reason: HealthProbeReason
  httpStatus?: number
  contentType?: string
  rawExcerpt?: string
  parseError?: string
  error?: string
  durationMs: number
  requestId: string
}

export type HealthProbeResult = HealthProbeSuccess | HealthProbeFailure

export interface GatewayRequest {
  method: 'GET' | 'POST'
  path: string
  body?: unknown
  timeoutMs?: number
  /** port-switch host-scoped switch actions: injects only X-DSH-Host-Id, never caller headers. */
  hostScope?: { hostId: string }
}

export interface BinaryResponse {
  status: number
  headers: Record<string, string>
  bytes: Uint8Array
}

export interface GatewayClient {
  health(signal?: AbortSignal): Promise<HealthPayload | null>
  probeHealth?(signal?: AbortSignal): Promise<HealthProbeResult>
  requestJson<T>(req: GatewayRequest, signal?: AbortSignal): Promise<GatewayResult<T>>
  requestNdjson<T>(
    req: GatewayRequest,
    onEvent: (event: T) => void,
    signal?: AbortSignal,
  ): Promise<GatewayResult<void>>
  requestBytes(req: GatewayRequest, signal?: AbortSignal): Promise<GatewayResult<BinaryResponse>>
}

export interface GatewayClientDeps {
  baseUrl: string
  fetch?: typeof fetch
  now?: () => number
  healthTimeoutMs?: number
}

const DEFAULT_TIMEOUT_MS = 20000
const HEALTH_TIMEOUT_MS = 1500

function nextRequestId(): string {
  return 'req-' + randomUUID()
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function abortError(cause: unknown): Error {
  return new Error(ABORT_HINT, { cause })
}

function annotateFailure(
  base: Failure,
  requestId: string,
  extra: Record<string, unknown> = {},
): Failure {
  const evidence = isRecord(base.evidence) ? { ...base.evidence } : {}
  evidence.requestId = requestId
  for (const key of [
    'addonRequestId',
    'jobId',
    'httpStatus',
    'contentType',
    'rawExcerpt',
    'parseError',
  ]) {
    if (extra[key] !== undefined && evidence[key] === undefined) evidence[key] = extra[key]
  }
  return { ...base, ...extra, requestId, evidence }
}

function timeoutFailure(timeoutMs: number, requestId: string): Failure {
  const base = failure('gateway_unreachable', {
    root_cause: 'Gateway 请求在 ' + String(timeoutMs) + 'ms 后超时',
    error: 'timeout',
    transport: true,
    timeoutMs,
  })
  return annotateFailure(base, requestId, { timeoutMs })
}

function transportFailure(error: unknown, requestId: string): Failure {
  const message = errorMessage(error)
  const base = failure('gateway_unreachable', {
    root_cause: 'Gateway 连接失败：' + message,
    error: message,
    transport: true,
  })
  return annotateFailure(base, requestId)
}

function responseContext(
  status: number,
  text: string,
  contentType: string,
): Record<string, unknown> {
  const rawExcerpt = sanitizeRaw(text)
  return { httpStatus: status, http: status, contentType, rawExcerpt, raw: rawExcerpt }
}

function malformedResponseFailure(
  detail: string,
  requestId: string,
  status: number,
  text: string,
  contentType: string,
): Failure {
  const context = responseContext(status, text, contentType)
  const summary = `Gateway HTTP ${String(status)} 响应无法解析：${detail}`
  const base = failure(
    'backend_error',
    { root_cause: summary, error: 'invalid_response', ...context, parseError: detail },
    { http: status, legacyAliases: true },
  )
  return annotateFailure(base, requestId, { ...context, parseError: detail })
}

function emptyBodyFailure(requestId: string, status: number, contentType: string): Failure {
  const base = failure(
    'backend_error',
    {
      root_cause: 'Gateway 返回了空响应体',
      error: 'empty_response',
      httpStatus: status,
      http: status,
      contentType,
      parseError: 'empty body',
    },
    { http: status, legacyAliases: true },
  )
  return annotateFailure(base, requestId, {
    httpStatus: status,
    contentType,
    parseError: 'empty body',
  })
}

function failureFromBody(
  status: number,
  text: string,
  requestId: string,
  contentType: string,
  parsedInput?: Record<string, unknown>,
): Failure {
  const parsed = parsedInput ?? parseBackendBody(text)
  const hasEnvelopeCode = typeof parsed.code === 'string' || typeof parsed.error === 'string'
  if (parsed.parseError && !hasEnvelopeCode) {
    return malformedResponseFailure(String(parsed.parseError), requestId, status, text, contentType)
  }
  const rawCode =
    typeof parsed.code === 'string'
      ? parsed.code
      : typeof parsed.error === 'string'
        ? parsed.error
        : ''
  const code = rawCode && isFailureCode(rawCode) ? rawCode : 'backend_error'
  const rootCause =
    typeof parsed.root_cause === 'string'
      ? parsed.root_cause
      : typeof parsed.error === 'string'
        ? parsed.error
        : 'Gateway HTTP ' + String(status)
  const base = failure(
    code,
    { ...parsed, root_cause: rootCause, httpStatus: status, contentType },
    { http: status, legacyAliases: true },
  )
  return annotateFailure(base, requestId, responseContext(status, text, contentType))
}

function requestHeaders(req: GatewayRequest, requestId: string): Record<string, string> {
  if (req.hostScope) {
    return {
      ...(req.body !== undefined ? { 'content-type': 'application/json' } : {}),
      'x-dsh-host-id': req.hostScope.hostId,
      'x-request-id': requestId,
    }
  }
  return {
    ...(req.body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...callerHeaders(),
    'x-request-id': requestId,
  }
}

function requestBody(req: GatewayRequest, withHolder = true): string | undefined {
  if (req.body === undefined) return undefined
  const body = asRecord(req.body)
  // Host-scoped switch actions carry no caller/lease identity.
  return JSON.stringify(withHolder && !req.hostScope ? { ...body, holder: HOLDER } : body)
}

interface RequestContext {
  timeoutMs: number
  signal?: AbortSignal
  external?: AbortSignal
  caller?: AbortSignal
  fired(): boolean
  done(): void
}

/** Timer and signal live for the whole request, including body/stream reads. */
function startRequest(req: GatewayRequest, callerSignal?: AbortSignal): RequestContext {
  const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const own = new AbortController()
  let fired = false
  const timer = setTimeout(() => {
    fired = true
    own.abort()
  }, timeoutMs)
  const external = execSignal()
  const signals = [external, callerSignal, own.signal].filter(
    (value): value is AbortSignal => value instanceof AbortSignal,
  )
  return {
    timeoutMs,
    signal: signals.length > 0 ? AbortSignal.any(signals) : undefined,
    external,
    caller: callerSignal,
    fired: () => fired,
    done: () => clearTimeout(timer),
  }
}

/** True when the caller (not our timeout) cancelled: cancellation is not a Failure. */
function callerAborted(ctx: RequestContext): boolean {
  return Boolean(ctx.caller?.aborted || ctx.external?.aborted)
}

function lowerHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value
  })
  return out
}

function parseJsonResponse(
  status: number,
  text: string,
  contentType: string,
  requestId: string,
): GatewayResult<unknown> {
  if (!text.trim()) return { ok: false, failure: emptyBodyFailure(requestId, status, contentType) }
  const parsed = parseBackendBody(text)
  if (parsed.parseError) {
    return {
      ok: false,
      failure: malformedResponseFailure(
        String(parsed.parseError),
        requestId,
        status,
        text,
        contentType,
      ),
    }
  }
  if (status < 200 || status >= 300) {
    return { ok: false, failure: failureFromBody(status, text, requestId, contentType, parsed) }
  }
  return { ok: true, value: parsed }
}

async function emitNdjson<T>(
  response: Response,
  onEvent: (event: T) => void,
  requestId: string,
): Promise<GatewayResult<void>> {
  const contentType = response.headers.get('content-type') ?? ''
  if (!response.ok) {
    const text = await response.text()
    return { ok: false, failure: failureFromBody(response.status, text, requestId, contentType) }
  }
  if (!response.body) {
    return { ok: false, failure: emptyBodyFailure(requestId, response.status, contentType) }
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let received = 0
  const badLine = (detail: string, raw: string): Failure =>
    malformedResponseFailure(detail, requestId, response.status, raw, contentType)
  const emitLine = (line: string) => {
    const trimmed = line.trim()
    if (!trimmed) return null
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed) as unknown
    } catch {
      return badLine('bad NDJSON line', trimmed)
    }
    if (!isRecord(parsed)) return badLine('not an object', trimmed)
    if (parsed.heartbeat === true) return null
    onEvent(parsed as T)
    return null
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    received += value.length
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() || ''
    for (const line of lines) {
      const lineFailure = emitLine(line)
      if (lineFailure) {
        try {
          await reader.cancel()
        } catch {
          /* the malformed line is the reported failure */
        }
        return { ok: false, failure: lineFailure }
      }
    }
  }
  if (received === 0) {
    return { ok: false, failure: emptyBodyFailure(requestId, response.status, contentType) }
  }
  buffer += decoder.decode()
  const lineFailure = emitLine(buffer)
  if (lineFailure) {
    try {
      await reader.cancel()
    } catch {
      /* the malformed line is the reported failure */
    }
    return { ok: false, failure: lineFailure }
  }
  return { ok: true, value: undefined }
}

type FetchInput = Parameters<typeof fetch>[0]
type Fetcher = (input: FetchInput, init?: RequestInit) => Promise<Response>

interface ClientRuntime {
  baseUrl: string
  doFetch: Fetcher
  now: () => number
  healthTimeoutMs: number
}

async function rawHealth(
  runtime: ClientRuntime,
  signal?: AbortSignal,
): Promise<HealthPayload | null> {
  const requestId = nextRequestId()
  recordAttemptRequestId(requestId)
  const own = new AbortController()
  const timer = setTimeout(() => own.abort(), runtime.healthTimeoutMs)
  const merged = signal ? AbortSignal.any([signal, own.signal]) : own.signal
  try {
    const response = await runtime.doFetch(runtime.baseUrl + '/health', {
      headers: requestHeaders({ method: 'GET', path: '/health' }, requestId),
      signal: merged,
    })
    if (!response.ok) return null
    const body: unknown = await response.json()
    return isRecord(body) ? body : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function classifyProbeResponse(
  status: number,
  text: string,
  contentType: string,
  requestId: string,
  durationMs: number,
): HealthProbeResult {
  if (status < 200 || status >= 300) {
    return {
      ok: false,
      reason: 'http_status',
      httpStatus: status,
      contentType,
      rawExcerpt: sanitizeRaw(text),
      durationMs,
      requestId,
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch (error) {
    return {
      ok: false,
      reason: 'malformed',
      httpStatus: status,
      contentType,
      rawExcerpt: sanitizeRaw(text),
      parseError: errorMessage(error),
      durationMs,
      requestId,
    }
  }
  if (!isRecord(parsed)) {
    return {
      ok: false,
      reason: 'malformed',
      httpStatus: status,
      contentType,
      rawExcerpt: sanitizeRaw(text),
      parseError: 'response is not a JSON object',
      durationMs,
      requestId,
    }
  }
  if (parsed.ok !== true) {
    return {
      ok: false,
      reason: 'unknown_occupant',
      httpStatus: status,
      contentType,
      rawExcerpt: sanitizeRaw(text),
      durationMs,
      requestId,
    }
  }
  return { ok: true, payload: parsed, status, contentType, durationMs, requestId }
}

async function typedHealth(
  runtime: ClientRuntime,
  signal?: AbortSignal,
): Promise<HealthProbeResult> {
  const requestId = nextRequestId()
  recordAttemptRequestId(requestId)
  const started = runtime.now()
  const own = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    own.abort()
  }, runtime.healthTimeoutMs)
  const merged = signal ? AbortSignal.any([signal, own.signal]) : own.signal
  try {
    const response = await runtime.doFetch(runtime.baseUrl + '/health', {
      headers: requestHeaders({ method: 'GET', path: '/health' }, requestId),
      signal: merged,
    })
    const contentType = response.headers.get('content-type') ?? ''
    const text = await response.text()
    const durationMs = Math.max(0, runtime.now() - started)
    return classifyProbeResponse(response.status, text, contentType, requestId, durationMs)
  } catch (error) {
    return {
      ok: false,
      reason: timedOut ? 'timeout' : 'connect',
      durationMs: Math.max(0, runtime.now() - started),
      requestId,
      error: errorMessage(error),
    }
  } finally {
    clearTimeout(timer)
  }
}

async function sendJson<T>(
  runtime: ClientRuntime,
  req: GatewayRequest,
  signal?: AbortSignal,
): Promise<GatewayResult<T>> {
  const requestId = nextRequestId()
  recordAttemptRequestId(requestId)
  const ctx = startRequest(req, signal)
  try {
    const body = requestBody(req)
    const response = await runtime.doFetch(runtime.baseUrl + req.path, {
      method: req.method,
      headers: {
        ...requestHeaders(req, requestId),
        ...(!req.hostScope ? delegationHeader(runtime.baseUrl, req.method, req.path, body) : {}),
      },
      body,
      signal: ctx.signal,
    })
    const contentType = response.headers.get('content-type') ?? ''
    const text = await response.text()
    return parseJsonResponse(response.status, text, contentType, requestId) as GatewayResult<T>
  } catch (error) {
    if (callerAborted(ctx)) throw abortError(error)
    return {
      ok: false,
      failure: ctx.fired()
        ? timeoutFailure(ctx.timeoutMs, requestId)
        : transportFailure(error, requestId),
    }
  } finally {
    ctx.done()
  }
}

async function sendNdjson<T>(
  runtime: ClientRuntime,
  req: GatewayRequest,
  onEvent: (event: T) => void,
  signal?: AbortSignal,
): Promise<GatewayResult<void>> {
  const requestId = nextRequestId()
  recordAttemptRequestId(requestId)
  const ctx = startRequest(req, signal)
  try {
    const body = requestBody(req)
    const response = await runtime.doFetch(runtime.baseUrl + req.path, {
      method: req.method,
      headers: {
        ...requestHeaders(req, requestId),
        ...(!req.hostScope ? delegationHeader(runtime.baseUrl, req.method, req.path, body) : {}),
      },
      body,
      signal: ctx.signal,
    })
    return await emitNdjson(response, onEvent, requestId)
  } catch (error) {
    if (callerAborted(ctx)) throw abortError(error)
    return {
      ok: false,
      failure: ctx.fired()
        ? timeoutFailure(ctx.timeoutMs, requestId)
        : transportFailure(error, requestId),
    }
  } finally {
    ctx.done()
  }
}

async function sendBytes(
  runtime: ClientRuntime,
  req: GatewayRequest,
  signal?: AbortSignal,
): Promise<GatewayResult<BinaryResponse>> {
  const requestId = nextRequestId()
  recordAttemptRequestId(requestId)
  const ctx = startRequest(req, signal)
  try {
    // Binary responses (frame/view) are read gates; the lease holder belongs
    // to the JSON/NDJSON write channel only. This keeps the alpha.1 /view body.
    const body = requestBody(req, false)
    const response = await runtime.doFetch(runtime.baseUrl + req.path, {
      method: req.method,
      headers: {
        ...requestHeaders(req, requestId),
        ...(!req.hostScope ? delegationHeader(runtime.baseUrl, req.method, req.path, body) : {}),
      },
      body,
      signal: ctx.signal,
    })
    const contentType = response.headers.get('content-type') ?? ''
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (!response.ok) {
      return {
        ok: false,
        failure: failureFromBody(
          response.status,
          new TextDecoder().decode(bytes),
          requestId,
          contentType,
        ),
      }
    }
    return {
      ok: true,
      value: { status: response.status, headers: lowerHeaders(response.headers), bytes },
    }
  } catch (error) {
    if (callerAborted(ctx)) throw abortError(error)
    return {
      ok: false,
      failure: ctx.fired()
        ? timeoutFailure(ctx.timeoutMs, requestId)
        : transportFailure(error, requestId),
    }
  } finally {
    ctx.done()
  }
}

export function createGatewayClient(deps: GatewayClientDeps): GatewayClient {
  const runtime: ClientRuntime = {
    baseUrl: deps.baseUrl,
    doFetch: deps.fetch ?? ((input, init) => fetch(input, init)),
    now: deps.now ?? (() => Date.now()),
    healthTimeoutMs: deps.healthTimeoutMs ?? HEALTH_TIMEOUT_MS,
  }
  return {
    health: (signal) => rawHealth(runtime, signal),
    probeHealth: (signal) => typedHealth(runtime, signal),
    requestJson: <T>(req: GatewayRequest, signal?: AbortSignal) =>
      sendJson<T>(runtime, req, signal),
    requestNdjson: <T>(req: GatewayRequest, onEvent: (event: T) => void, signal?: AbortSignal) =>
      sendNdjson<T>(runtime, req, onEvent, signal),
    requestBytes: (req: GatewayRequest, signal?: AbortSignal) => sendBytes(runtime, req, signal),
  }
}

/** Typed probe helper: prefer the concrete implementation, wrap legacy stubs best-effort. */
export async function probeGatewayHealth(
  client: GatewayClient,
  signal?: AbortSignal,
): Promise<HealthProbeResult> {
  if (typeof client.probeHealth === 'function') return client.probeHealth(signal)
  const requestId = nextRequestId()
  const started = Date.now()
  try {
    const payload = await client.health(signal)
    const durationMs = Math.max(0, Date.now() - started)
    if (payload) return { ok: true, payload, status: 200, durationMs, requestId }
    return { ok: false, reason: 'connect', durationMs, requestId }
  } catch (error) {
    return {
      ok: false,
      reason: 'connect',
      durationMs: Math.max(0, Date.now() - started),
      requestId,
      error: errorMessage(error),
    }
  }
}

export { probeGatewayHealth as probeHealth }

/**
 * Body view for the model-text path: a successful JSON body, or the decoded
 * Failure shaped as a body record so the existing text projection (leasedText /
 * gatewayFailure / isFailureBody) stays the single reader of that shape.
 */
function bodyView(result: GatewayResult<unknown>): Record<string, unknown> {
  if (result.ok) return asRecord(result.value)
  return { ...result.failure }
}

export async function gatewayJson(
  client: GatewayClient,
  path: string,
  timeoutMs?: number,
): Promise<Record<string, unknown>> {
  return bodyView(await client.requestJson({ method: 'GET', path, timeoutMs }))
}

export async function gatewayPost(
  client: GatewayClient,
  path: string,
  body: unknown,
  timeoutMs?: number,
): Promise<Record<string, unknown>> {
  return bodyView(await client.requestJson({ method: 'POST', path, body, timeoutMs }))
}
