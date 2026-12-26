/**
 * The host's single Gateway HTTP client.
 *
 * Every Gateway request from tools, TUI, DNN, headless receipts, the virtual-gui
 * panel and plugin lifecycle goes through this module: plain JSON, NDJSON streams
 * and binary frame/view responses, with caller headers, lease holder, timeouts,
 * abort handling and Result/Failure decoding in one place. External model
 * downloads are not Gateway HTTP and stay in the DNN download module.
 */
import { ABORT_HINT, HOLDER } from '../constants.js'
import { asRecord, isRecord } from '../contracts/dynamic.js'
import { callerHeaders, execSignal, delegationHeader } from '../contracts/exec-context.js'
import { failure, isFailureCode } from '#shared/protocol/failure.js'
import type { Failure } from '#shared/protocol/failure.js'
import { parseBackendBody } from './payload.js'

export type HealthPayload = Record<string, unknown>
export type GatewayResult<T> = { ok: true; value: T } | { ok: false; failure: Failure }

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
}

const DEFAULT_TIMEOUT_MS = 20000
const HEALTH_TIMEOUT_MS = 1500

function abortError(cause: unknown): Error {
  return new Error(ABORT_HINT, { cause })
}

function timeoutFailure(timeoutMs: number): Failure {
  return failure('gateway_unreachable', {
    root_cause: 'Gateway 请求在 ' + String(timeoutMs) + 'ms 后超时',
    error: 'timeout',
    transport: true,
    timeoutMs,
  })
}

function transportFailure(error: unknown): Failure {
  const message = error instanceof Error ? error.message : String(error)
  return failure('gateway_unreachable', {
    root_cause: 'Gateway 连接失败：' + message,
    error: message,
    transport: true,
  })
}

function malformedFailure(detail: string): Failure {
  return failure('backend_error', { root_cause: 'Gateway 响应无法解析：' + detail })
}

function emptyBodyFailure(): Failure {
  return failure('backend_error', { root_cause: 'Gateway 返回了空响应体' })
}

function failureFromBody(status: number, text: string): Failure {
  const parsed = parseBackendBody(text)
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
  return failure(code, { ...parsed, root_cause: rootCause }, { http: status, legacyAliases: true })
}

function requestHeaders(req: GatewayRequest): Record<string, string> {
  if (req.hostScope) {
    return {
      ...(req.body !== undefined ? { 'content-type': 'application/json' } : {}),
      'x-dsh-host-id': req.hostScope.hostId,
    }
  }
  return {
    ...(req.body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...callerHeaders(),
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

function parseJsonResponse(status: number, text: string): GatewayResult<unknown> {
  if (!text.trim()) return { ok: false, failure: emptyBodyFailure() }
  const parsed = parseBackendBody(text)
  if (parsed.parseError) {
    return { ok: false, failure: malformedFailure(String(parsed.parseError)) }
  }
  if (status < 200 || status >= 300) return { ok: false, failure: failureFromBody(status, text) }
  return { ok: true, value: parsed }
}

async function emitNdjson<T>(
  response: Response,
  onEvent: (event: T) => void,
): Promise<GatewayResult<void>> {
  if (!response.ok) {
    return { ok: false, failure: failureFromBody(response.status, await response.text()) }
  }
  if (!response.body) return { ok: false, failure: emptyBodyFailure() }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let received = 0
  const emitLine = (line: string) => {
    const trimmed = line.trim()
    if (!trimmed) return null
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed) as unknown
    } catch {
      return malformedFailure('bad NDJSON line')
    }
    if (!isRecord(parsed)) return malformedFailure('not an object')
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
      const failure = emitLine(line)
      if (failure) {
        try {
          await reader.cancel()
        } catch {
          /* the malformed line is the reported failure */
        }
        return { ok: false, failure }
      }
    }
  }
  if (received === 0) return { ok: false, failure: emptyBodyFailure() }
  buffer += decoder.decode()
  const failure = emitLine(buffer)
  if (failure) {
    try {
      await reader.cancel()
    } catch {
      /* the malformed line is the reported failure */
    }
    return { ok: false, failure }
  }
  return { ok: true, value: undefined }
}

type FetchInput = Parameters<typeof fetch>[0]
type Fetcher = (input: FetchInput, init?: RequestInit) => Promise<Response>

export function createGatewayClient(deps: GatewayClientDeps): GatewayClient {
  const baseUrl = deps.baseUrl
  const doFetch: Fetcher =
    deps.fetch ?? ((input: FetchInput, init?: RequestInit) => fetch(input, init))

  async function health(signal?: AbortSignal): Promise<HealthPayload | null> {
    const own = new AbortController()
    const timer = setTimeout(() => own.abort(), HEALTH_TIMEOUT_MS)
    const merged = signal ? AbortSignal.any([signal, own.signal]) : own.signal
    try {
      const response = await doFetch(baseUrl + '/health', { signal: merged })
      if (!response.ok) return null
      const body: unknown = await response.json()
      return isRecord(body) ? body : null
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  async function requestJson<T>(
    req: GatewayRequest,
    signal?: AbortSignal,
  ): Promise<GatewayResult<T>> {
    const ctx = startRequest(req, signal)
    try {
      const body = requestBody(req)
      const response = await doFetch(baseUrl + req.path, {
        method: req.method,
        headers: {
          ...requestHeaders(req),
          ...(!req.hostScope && delegationHeader(baseUrl, req.method, req.path, body)),
        },
        body,
        signal: ctx.signal,
      })
      const text = await response.text()
      return parseJsonResponse(response.status, text) as GatewayResult<T>
    } catch (error) {
      if (callerAborted(ctx)) throw abortError(error)
      return {
        ok: false,
        failure: ctx.fired() ? timeoutFailure(ctx.timeoutMs) : transportFailure(error),
      }
    } finally {
      ctx.done()
    }
  }

  async function requestNdjson<T>(
    req: GatewayRequest,
    onEvent: (event: T) => void,
    signal?: AbortSignal,
  ): Promise<GatewayResult<void>> {
    const ctx = startRequest(req, signal)
    try {
      const body = requestBody(req)
      const response = await doFetch(baseUrl + req.path, {
        method: req.method,
        headers: {
          ...requestHeaders(req),
          ...(!req.hostScope && delegationHeader(baseUrl, req.method, req.path, body)),
        },
        body,
        signal: ctx.signal,
      })
      return await emitNdjson(response, onEvent)
    } catch (error) {
      if (callerAborted(ctx)) throw abortError(error)
      return {
        ok: false,
        failure: ctx.fired() ? timeoutFailure(ctx.timeoutMs) : transportFailure(error),
      }
    } finally {
      ctx.done()
    }
  }

  async function requestBytes(
    req: GatewayRequest,
    signal?: AbortSignal,
  ): Promise<GatewayResult<BinaryResponse>> {
    const ctx = startRequest(req, signal)
    try {
      // Binary requests have no lease holder. Bind the exact bytes sent.
      const body = requestBody(req, false)
      const response = await doFetch(baseUrl + req.path, {
        method: req.method,
        headers: {
          ...requestHeaders(req),
          ...(!req.hostScope && delegationHeader(baseUrl, req.method, req.path, body)),
        },
        body,
        signal: ctx.signal,
      })
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (!response.ok) {
        return {
          ok: false,
          failure: failureFromBody(response.status, new TextDecoder().decode(bytes)),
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
        failure: ctx.fired() ? timeoutFailure(ctx.timeoutMs) : transportFailure(error),
      }
    } finally {
      ctx.done()
    }
  }

  return { health, requestJson, requestNdjson, requestBytes }
}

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
