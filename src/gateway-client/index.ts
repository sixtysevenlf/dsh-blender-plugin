/**
 * The host's single Gateway HTTP client.
 *
 * Every Gateway request from tools, TUI, DNN, headless receipts, the virtual-gui
 * panel and plugin lifecycle goes through this module: plain JSON, NDJSON streams
 * and binary frame/view responses, with caller headers, lease holder, timeouts,
 * abort handling and Result/Failure decoding in one place. External model
 * downloads are not Gateway HTTP and stay in the DNN download module.
 */
import { ABORT_HINT, HOLDER, baseUrlForPort } from '../constants.js'
import { asRecord, isRecord } from '../contracts/dynamic.js'
import { callerHeaders, execSignal } from '../host/exec-context.js'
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
  ): Promise<void>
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
  return {
    ...(req.body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...callerHeaders(),
  }
}

function requestBody(req: GatewayRequest): string | undefined {
  if (req.body === undefined) return undefined
  return JSON.stringify({ ...asRecord(req.body), holder: HOLDER })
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

async function emitNdjson<T>(response: Response, onEvent: (event: T) => void): Promise<void> {
  if (!response.ok) {
    const failureBody = failureFromBody(response.status, await response.text())
    throw new Error(String(failureBody.root_cause))
  }
  if (!response.body) throw new Error(String(emptyBodyFailure().root_cause))
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const emitLine = (line: string) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed) as unknown
    } catch {
      throw new Error(String(malformedFailure('bad NDJSON line').root_cause))
    }
    if (!isRecord(parsed)) throw new Error(String(malformedFailure('not an object').root_cause))
    if (parsed.heartbeat === true) return
    onEvent(parsed as T)
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() || ''
    for (const line of lines) emitLine(line)
  }
  buffer += decoder.decode()
  emitLine(buffer)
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
      const response = await doFetch(baseUrl + req.path, {
        method: req.method,
        headers: requestHeaders(req),
        body: requestBody(req),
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
  ): Promise<void> {
    const ctx = startRequest(req, signal)
    try {
      const response = await doFetch(baseUrl + req.path, {
        method: req.method,
        headers: requestHeaders(req),
        body: requestBody(req),
        signal: ctx.signal,
      })
      await emitNdjson(response, onEvent)
    } catch (error) {
      if (callerAborted(ctx)) throw abortError(error)
      if (error instanceof Error && /Gateway 响应无法解析|空响应体/.test(error.message)) throw error
      throw new Error(
        String((ctx.fired() ? timeoutFailure(ctx.timeoutMs) : transportFailure(error)).root_cause),
        { cause: error },
      )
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
      const response = await doFetch(baseUrl + req.path, {
        method: req.method,
        headers: requestHeaders(req),
        body: requestBody(req),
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

const clients = new Map<number, GatewayClient>()

/** One client per port; all host-side callers share the instance. */
export function clientFor(port: number): GatewayClient {
  const existing = clients.get(port)
  if (existing) return existing
  const client = createGatewayClient({ baseUrl: baseUrlForPort(port) })
  clients.set(port, client)
  return client
}

/** Test seam: drop cached clients. */
export function resetClientsForTest(): void {
  clients.clear()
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
  port: number,
  path: string,
  timeoutMs?: number,
): Promise<Record<string, unknown>> {
  return bodyView(await clientFor(port).requestJson({ method: 'GET', path, timeoutMs }))
}

export async function gatewayPost(
  port: number,
  path: string,
  body: unknown,
  timeoutMs?: number,
): Promise<Record<string, unknown>> {
  return bodyView(await clientFor(port).requestJson({ method: 'POST', path, body, timeoutMs }))
}
