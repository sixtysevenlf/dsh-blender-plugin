// The single Tripo v3 REST transport: strict base-URL/auth routing,
// per-attempt timeout, bounded retry/backoff with Retry-After, unified
// {code,status?,data} decoding and stable error normalization.
import { TRIPO_BASE_URL } from './capabilities.generated.js'
import { isFileToken } from './capabilities.js'
import { TripoModuleError, redactTripoText } from './errors.js'
import type { TripoJson, TripoRegion } from './types.js'

type FetchFn = typeof globalThis.fetch
type FetchInit = NonNullable<Parameters<FetchFn>[1]>
type FetchResponse = Awaited<ReturnType<FetchFn>>

export type TripoSafetyClass = 'billable-submit' | 'safe-read' | 'token-upload'
export type TripoTimeoutClass = 'request' | 'file'

export interface TripoRetryConfig {
  requestTimeoutMs?: number
  fileTimeoutMs?: number
  maxAttempts?: number
  retryBaseMs?: number
  retryFactor?: number
  retryMaxDelayMs?: number
  retryAfterMaxMs?: number
}

export interface ResolvedTripoRetryConfig {
  requestTimeoutMs: number
  fileTimeoutMs: number
  maxAttempts: number
  retryBaseMs: number
  retryFactor: number
  retryMaxDelayMs: number
  retryAfterMaxMs: number
}

export const TRIPO_TRANSPORT_DEFAULTS: Readonly<ResolvedTripoRetryConfig> = Object.freeze({
  requestTimeoutMs: 30000,
  fileTimeoutMs: 300000,
  maxAttempts: 3,
  retryBaseMs: 250,
  retryFactor: 2,
  retryMaxDelayMs: 2000,
  retryAfterMaxMs: 5000,
})

export type TripoSleep = (ms: number, signal?: AbortSignal) => Promise<void>

export interface TripoTransportOptions {
  region: TripoRegion
  apiKey: string
  fetch?: FetchFn
  sleep?: TripoSleep
  now?: () => number
  random?: () => number
  signal?: AbortSignal
  retry?: TripoRetryConfig
}

export type TripoRequestBody = TripoJson | FormData | Blob | Uint8Array | URLSearchParams | string

export interface TripoRequestOptions {
  method?: 'GET' | 'POST'
  path: string
  query?: Record<string, string | number | boolean | undefined | null>
  body?: TripoRequestBody
  headers?: Record<string, string>
  safetyClass: TripoSafetyClass
  timeoutClass?: TripoTimeoutClass
  timeoutMs?: number
  signal?: AbortSignal
}

export interface TripoStreamHandle {
  response: FetchResponse
  requestId?: string
  close(): void
}

export interface TripoPutOptions {
  signal?: AbortSignal
  contentType?: string
  timeoutMs?: number
}

export interface TripoPresignedUploadOptions {
  format: string
  body: Blob | Uint8Array | ArrayBuffer
  signal?: AbortSignal
}

export interface TripoPresignedUploadResult {
  fileToken: string
}

interface AttemptResult {
  ok: boolean
  status?: number
  headers?: FetchResponse['headers']
  text?: string
  failureKind?: 'timeout' | 'network' | 'aborted'
  error?: unknown
}

interface Failure {
  code: string
  retryable: boolean
  autoRetry: boolean
  retryAfterMs: number | null
  httpStatus?: number
  upstreamCode?: string | number
  requestId?: string
  message: string
  suggestion?: string
  whitelist: Record<string, TripoJson>
  rawRemoteStatus?: string
  explicitUnaccepted429?: boolean
  billableUncertain?: boolean
}

type ClassifiedResponse =
  { ok: true; data: unknown; requestId?: string } | { ok: false; failure: Failure }

const SUCCESSFUL_429_CODES = new Set([1007, 2000])
const RETIRED_MODEL_CODE = 2015
const EXPIRED_OUTPUT_CODE = 2006
const TASK_NOT_FOUND_CODES = new Set([2001])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function invalidConfiguration(field: string, message: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_invalid_configuration',
    message,
    details: { field },
  })
}

function abortedError(safetyClass: TripoSafetyClass): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_upstream_unavailable',
    message: 'Tripo request aborted',
    retryable: false,
    details: { attempts: 0, aborted: true },
    safetyClass,
  })
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function validatePositiveFinite(name: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw invalidConfiguration(name, `${name} must be a positive finite number`)
  }
  return value
}

export function resolveTripoRetryConfig(
  input: TripoRetryConfig | undefined = {},
): ResolvedTripoRetryConfig {
  const merged: Record<string, unknown> = { ...TRIPO_TRANSPORT_DEFAULTS }
  for (const name of Object.keys(TRIPO_TRANSPORT_DEFAULTS)) {
    const raw = (input as Record<string, unknown> | undefined)?.[name]
    if (raw !== undefined) merged[name] = raw
  }
  for (const name of [
    'requestTimeoutMs',
    'fileTimeoutMs',
    'retryBaseMs',
    'retryFactor',
    'retryMaxDelayMs',
    'retryAfterMaxMs',
  ]) {
    merged[name] = validatePositiveFinite(name, merged[name])
  }
  const maxAttempts = merged.maxAttempts
  if (typeof maxAttempts !== 'number' || !Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw invalidConfiguration('maxAttempts', 'maxAttempts must be a positive integer')
  }
  return merged as unknown as ResolvedTripoRetryConfig
}

function headerValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined
  const getter = (headers as { get?: (key: string) => string | null }).get
  if (typeof getter === 'function') {
    const value = getter.call(headers, name)
    if (typeof value === 'string' && value.length > 0) return value
  }
  const record = headers as Record<string, unknown>
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === name.toLowerCase() && typeof value === 'string') return value
  }
  return undefined
}

function parseRetryAfterHeader(value: string | undefined, now: () => number): number | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text.length === 0) return null
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const seconds = Number(text)
    if (!Number.isFinite(seconds) || seconds < 0) return null
    const ms = Math.round(seconds * 1000)
    return ms > 0 ? ms : null
  }
  const dateMs = Date.parse(text)
  if (!Number.isFinite(dateMs)) return null
  const delta = dateMs - now()
  return delta > 0 ? Math.round(delta) : null
}

function isFormData(value: unknown): value is FormData {
  return typeof FormData !== 'undefined' && value instanceof FormData
}

function isBlob(value: unknown): value is Blob {
  return typeof Blob !== 'undefined' && value instanceof Blob
}

function mergeHeaders(
  base: Record<string, string>,
  extra: Record<string, string> | undefined,
  stripAuthorization: boolean,
): Record<string, string> {
  const out: Record<string, string> = {}
  const put = (key: string, value: string) => {
    for (const existing of Object.keys(out)) {
      if (existing.toLowerCase() === key.toLowerCase()) delete out[existing]
    }
    out[key] = value
  }
  for (const [key, value] of Object.entries(base)) {
    if (stripAuthorization && key.toLowerCase() === 'authorization') continue
    put(key, value)
  }
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (stripAuthorization && key.toLowerCase() === 'authorization') continue
    const lower = key.toLowerCase()
    if (Object.keys(out).some((existing) => existing.toLowerCase() === lower)) continue
    put(key, value)
  }
  return out
}

function extractWhitelist(
  envelope: Record<string, unknown>,
  data: unknown,
): Record<string, TripoJson> {
  const out: Record<string, TripoJson> = {}
  const sources: Array<Record<string, unknown>> = [envelope]
  if (isRecord(data)) sources.push(data)
  for (const source of sources) {
    if (typeof source.suggestion === 'string' && out.suggestion === undefined) {
      out.suggestion = source.suggestion
    }
    if (
      typeof source.progress === 'number' &&
      Number.isFinite(source.progress) &&
      out.progress === undefined
    ) {
      out.progress = source.progress
    }
    if (
      typeof source.credits_consumed === 'number' &&
      Number.isFinite(source.credits_consumed) &&
      out.creditsConsumed === undefined
    ) {
      out.creditsConsumed = source.credits_consumed
    }
    if (typeof source.cost_amount === 'string' && out.costAmount === undefined) {
      out.costAmount = source.cost_amount
    }
    if (typeof source.currency === 'string' && out.currency === undefined) {
      out.currency = source.currency
    }
    if (typeof source.files_expired === 'boolean' && out.filesExpired === undefined) {
      out.filesExpired = source.files_expired
    }
  }
  return out
}

function streamRequestFailure(safetyClass: TripoSafetyClass, timedOut: boolean): Failure {
  const billable = safetyClass === 'billable-submit'
  return {
    code: billable ? 'tripo_submission_uncertain' : 'tripo_upstream_unavailable',
    retryable: !billable,
    autoRetry: !billable,
    retryAfterMs: null,
    message: timedOut ? 'Tripo request timed out' : 'Tripo request failed',
    whitelist: {},
    billableUncertain: billable,
  }
}

interface StreamAttemptContext {
  init: FetchInit
  cleanup: () => void
  wasTimedOut: () => boolean
  wasExternal: () => boolean
}

function normalizeUpstreamCode(value: unknown): string | number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim().length > 0) {
    const trimmed = value.trim()
    return /^-?\d+$/.test(trimmed) ? Number(trimmed) : trimmed
  }
  return undefined
}

function isSuccessCode(code: string | number | undefined): boolean {
  return code === 0 || code === '0'
}

type BusinessErrorBase = Omit<Failure, 'code' | 'retryable' | 'autoRetry'>

function classifyRateLimitedBusinessError(
  base: BusinessErrorBase,
  isBillable: boolean,
  explicitUnaccepted: boolean,
): Failure {
  return {
    ...base,
    code: 'tripo_rate_limited',
    retryable: true,
    autoRetry: !isBillable || explicitUnaccepted,
    explicitUnaccepted429: explicitUnaccepted,
  }
}

function classifyTransientBusinessError(
  base: BusinessErrorBase,
  httpStatus: number,
  codeNumber: number | undefined,
  isBillable: boolean,
): Failure | undefined {
  if (httpStatus === 408 || httpStatus === 425) {
    return {
      ...base,
      code: isBillable ? 'tripo_submission_uncertain' : 'tripo_upstream_unavailable',
      retryable: !isBillable,
      autoRetry: !isBillable,
      billableUncertain: isBillable,
    }
  }
  if (httpStatus >= 500 || codeNumber === 1000 || codeNumber === 1001 || codeNumber === 1008) {
    if (isBillable) {
      return {
        ...base,
        code: 'tripo_submission_uncertain',
        retryable: false,
        autoRetry: false,
        billableUncertain: true,
      }
    }
    return {
      ...base,
      code: 'tripo_upstream_unavailable',
      retryable: true,
      autoRetry: true,
    }
  }
  return undefined
}

function classifyClientOrRedirectBusinessError(
  base: BusinessErrorBase,
  httpStatus: number,
  upstreamCode: string | number | undefined,
): Failure | undefined {
  if (upstreamCode === 4001 || (httpStatus >= 400 && httpStatus <= 499)) {
    const notFound =
      upstreamCode === 2001 ||
      TASK_NOT_FOUND_CODES.has(Number(upstreamCode)) ||
      (httpStatus === 404 && upstreamCode !== 4001 && upstreamCode !== 2)
    return {
      ...base,
      code: notFound ? 'tripo_task_not_found' : 'tripo_invalid_request',
      retryable: false,
      autoRetry: false,
    }
  }
  if (httpStatus >= 300 && httpStatus < 400) {
    return {
      ...base,
      code: 'tripo_upstream_unavailable',
      retryable: false,
      autoRetry: false,
    }
  }
  return undefined
}

function classifyBusinessError(input: {
  httpStatus: number
  upstreamCode?: string | number
  message: string
  requestId?: string
  suggestion?: string
  whitelist: Record<string, TripoJson>
  rawRemoteStatus?: string
  retryAfterMs: number | null
  safetyClass: TripoSafetyClass
}): Failure {
  const { httpStatus, upstreamCode, message, safetyClass } = input
  const base: BusinessErrorBase = {
    requestId: input.requestId,
    suggestion: input.suggestion,
    whitelist: input.whitelist,
    rawRemoteStatus: input.rawRemoteStatus,
    retryAfterMs: input.retryAfterMs,
    httpStatus,
    upstreamCode,
    message: message || 'Tripo request failed',
  }
  const codeNumber = typeof upstreamCode === 'number' ? upstreamCode : undefined
  const isBillable = safetyClass === 'billable-submit'
  const rateLimited =
    httpStatus === 429 ||
    (upstreamCode !== undefined && SUCCESSFUL_429_CODES.has(Number(upstreamCode)))
  if (rateLimited) {
    const explicitUnaccepted =
      codeNumber !== undefined
        ? SUCCESSFUL_429_CODES.has(codeNumber)
        : upstreamCode !== undefined && SUCCESSFUL_429_CODES.has(Number(upstreamCode))
    return classifyRateLimitedBusinessError(base, isBillable, explicitUnaccepted)
  }
  const transient = classifyTransientBusinessError(base, httpStatus, codeNumber, isBillable)
  if (transient) return transient
  if (upstreamCode === 2 || upstreamCode === 1002 || httpStatus === 401) {
    return { ...base, code: 'tripo_auth_invalid', retryable: false, autoRetry: false }
  }
  if (upstreamCode === 2010 || (httpStatus === 403 && /insufficient balance/i.test(message))) {
    return { ...base, code: 'tripo_insufficient_balance', retryable: false, autoRetry: false }
  }
  if (httpStatus === 403) {
    return { ...base, code: 'tripo_auth_invalid', retryable: false, autoRetry: false }
  }
  if (upstreamCode === EXPIRED_OUTPUT_CODE) {
    return { ...base, code: 'tripo_output_expired', retryable: false, autoRetry: false }
  }
  if (upstreamCode === RETIRED_MODEL_CODE) {
    return { ...base, code: 'tripo_model_unsupported', retryable: false, autoRetry: false }
  }
  const clientOrRedirect = classifyClientOrRedirectBusinessError(base, httpStatus, upstreamCode)
  if (clientOrRedirect) return clientOrRedirect
  // A non-zero business code on a 2xx response: definite rejection, never
  // guessed as a local business code; upstreamCode is preserved.
  return { ...base, code: 'tripo_invalid_request', retryable: false, autoRetry: false }
}

export class TripoTransport {
  readonly region: TripoRegion
  readonly retry: ResolvedTripoRetryConfig
  private readonly apiKey: string
  private readonly fetchImpl: FetchFn
  private readonly sleepImpl: TripoSleep
  private readonly nowImpl: () => number
  private readonly randomImpl: () => number
  private readonly signal?: AbortSignal

  constructor(options: TripoTransportOptions) {
    if (!isRecord(options)) {
      throw invalidConfiguration('options', 'transport options are required')
    }
    if (options.region !== 'ov') {
      throw new TripoModuleError({
        code: 'tripo_region_unavailable',
        message: `Tripo region ${String(options.region)} is not registered`,
        details: { region: String(options.region) },
      })
    }
    if (
      typeof options.apiKey !== 'string' ||
      options.apiKey.trim().length === 0 ||
      /[\r\n]/.test(options.apiKey)
    ) {
      throw invalidConfiguration('apiKey', 'apiKey must be a non-empty single-line string')
    }
    this.region = options.region
    this.apiKey = options.apiKey.trim()
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.sleepImpl = options.sleep ?? defaultSleep
    this.nowImpl = options.now ?? Date.now
    this.randomImpl = options.random ?? Math.random
    this.signal = options.signal
    this.retry = resolveTripoRetryConfig(options.retry)
  }

  private buildUrl(
    path: string,
    query?: Record<string, string | number | boolean | undefined | null>,
  ): string {
    if (
      typeof path !== 'string' ||
      !path.startsWith('/') ||
      path.startsWith('//') ||
      path.includes('?') ||
      path.includes('#') ||
      /^[a-z][a-z0-9+.-]*:/i.test(path)
    ) {
      throw invalidConfiguration('path', 'path must be a relative API path beginning with /')
    }
    const base = new URL(TRIPO_BASE_URL)
    const resolved = new URL(TRIPO_BASE_URL.replace(/\/$/, '') + path)
    if (
      resolved.origin !== base.origin ||
      !resolved.pathname.startsWith(base.pathname.replace(/\/$/, '') + '/')
    ) {
      throw invalidConfiguration('path', 'path escapes the Tripo API base URL')
    }
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value === undefined || value === null) continue
      resolved.searchParams.set(key, String(value))
    }
    return resolved.toString()
  }

  private timeoutFor(options: TripoRequestOptions): number {
    if (options.timeoutMs !== undefined) {
      if (
        typeof options.timeoutMs !== 'number' ||
        !Number.isFinite(options.timeoutMs) ||
        options.timeoutMs <= 0
      ) {
        throw invalidConfiguration('timeoutMs', 'timeoutMs must be a positive finite number')
      }
      return options.timeoutMs
    }
    const fileUpload =
      options.timeoutClass === 'file' ||
      (options.timeoutClass === undefined &&
        options.safetyClass === 'token-upload' &&
        (options.path === '/files' || isFormData(options.body)))
    return fileUpload ? this.retry.fileTimeoutMs : this.retry.requestTimeoutMs
  }

  private buildHeaders(options: TripoRequestOptions, body: unknown): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'application/json' }
    headers.Authorization = `Bearer ${this.apiKey}`
    if (
      body !== undefined &&
      body !== null &&
      !isFormData(body) &&
      !isBlob(body) &&
      !(body instanceof URLSearchParams) &&
      !(body instanceof Uint8Array)
    ) {
      headers['Content-Type'] = 'application/json'
    }
    const merged = mergeHeaders(headers, options.headers, false)
    // Authorization is owned by the transport; never let caller headers override it.
    for (const key of Object.keys(merged)) {
      if (key.toLowerCase() === 'authorization') delete merged[key]
    }
    merged.Authorization = `Bearer ${this.apiKey}`
    return merged
  }

  private serializeBody(body: TripoRequestBody | undefined): FetchInit['body'] {
    if (body === undefined || body === null) return undefined
    if (
      isFormData(body) ||
      isBlob(body) ||
      body instanceof URLSearchParams ||
      body instanceof Uint8Array ||
      typeof body === 'string'
    ) {
      return body as unknown as FetchInit['body']
    }
    return JSON.stringify(body)
  }

  private prepareFetch(
    options: TripoRequestOptions,
    url: string,
    headers: Record<string, string>,
  ): {
    init: FetchInit
    cleanup: () => void
    didTimeout: () => boolean
    externalAborted: () => boolean
  } {
    const controller = new AbortController()
    let timedOut = false
    let external = false
    const externalSignal = options.signal ?? this.signal
    const onExternalAbort = () => {
      external = true
      controller.abort()
    }
    if (externalSignal?.aborted) {
      external = true
      controller.abort()
    } else {
      externalSignal?.addEventListener('abort', onExternalAbort, { once: true })
    }
    const timer = setTimeout(() => {
      if (!controller.signal.aborted) {
        timedOut = true
        controller.abort()
      }
    }, this.timeoutFor(options))
    const body = this.serializeBody(options.body)
    // A caller-provided Content-Type for FormData would omit the boundary, so
    // strip any Content-Type unless it belongs to our JSON/string body.
    if (isFormData(options.body)) {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'content-type') delete headers[key]
      }
    }
    const init: FetchInit = {
      method: options.method ?? 'POST',
      headers,
      body,
      signal: controller.signal,
      redirect: 'manual',
    }
    return {
      init,
      cleanup: () => {
        clearTimeout(timer)
        externalSignal?.removeEventListener('abort', onExternalAbort)
      },
      didTimeout: () => timedOut,
      externalAborted: () => external,
    }
  }

  private async performAttempt(
    url: string,
    options: TripoRequestOptions,
    readText: boolean,
  ): Promise<AttemptResult> {
    const headers = this.buildHeaders(options, options.body)
    const prepared = this.prepareFetch(options, url, headers)
    try {
      const response = await this.fetchImpl(url, prepared.init)
      const status = Number(response.status)
      const responseHeaders = response.headers
      let text: string | undefined
      if (readText) {
        text = await response.text()
      }
      return { ok: true, status, headers: responseHeaders, text }
    } catch (error) {
      if (prepared.externalAborted()) return { ok: false, failureKind: 'aborted', error }
      if (prepared.didTimeout()) return { ok: false, failureKind: 'timeout', error }
      return { ok: false, failureKind: 'network', error }
    } finally {
      prepared.cleanup()
    }
  }

  private computeBackoff(attemptIndex: number): number {
    const base = Math.min(
      this.retry.retryMaxDelayMs,
      this.retry.retryBaseMs * Math.pow(this.retry.retryFactor, attemptIndex - 1),
    )
    const rawRandom = this.randomImpl()
    const random = Number.isFinite(rawRandom) ? Math.min(1, Math.max(0, rawRandom)) : 0.5
    const jitter = 1 + (random * 2 - 1) * 0.2
    const delayed = Math.round(base * jitter)
    return Math.min(this.retry.retryMaxDelayMs, Math.max(0, delayed))
  }

  private async throwOrRetry(
    failure: Failure,
    attempt: number,
    options: TripoRequestOptions,
    safetyClass: TripoSafetyClass,
  ): Promise<void> {
    const attempts = attempt
    if (failure.httpStatus === 429 || failure.httpStatus === 503) {
      // Retry-After above the cap must never be shortened into an early resend.
      if (failure.retryAfterMs !== null && failure.retryAfterMs > this.retry.retryAfterMaxMs) {
        if (failure.httpStatus === 429) {
          throw this.makeError(failure, safetyClass, {
            code: 'tripo_rate_limited',
            retryable: true,
            attempts,
            retryAfterMs: failure.retryAfterMs,
          })
        }
        if (failure.autoRetry) {
          throw this.makeError(failure, safetyClass, {
            code: 'tripo_upstream_unavailable',
            retryable: true,
            attempts,
            retryAfterMs: failure.retryAfterMs,
          })
        }
      }
    }
    if (!failure.autoRetry || attempt >= this.retry.maxAttempts) {
      throw this.makeError(failure, safetyClass, {
        code: failure.code,
        retryable: failure.retryable,
        attempts,
        ...(failure.retryAfterMs !== null && failure.retryAfterMs > this.retry.retryAfterMaxMs
          ? { retryAfterMs: failure.retryAfterMs }
          : {}),
      })
    }
    const backoff = this.computeBackoff(attempt)
    const retryAfter = failure.retryAfterMs
    const delay = retryAfter !== null && retryAfter > 0 ? Math.max(backoff, retryAfter) : backoff
    const externalSignal = options.signal ?? this.signal
    if (externalSignal?.aborted) throw abortedError(safetyClass)
    try {
      await this.sleepImpl(delay, externalSignal)
    } catch {
      throw abortedError(safetyClass)
    }
    if (externalSignal?.aborted) throw abortedError(safetyClass)
  }

  private makeError(
    failure: Failure,
    safetyClass: TripoSafetyClass,
    meta: {
      code: string
      retryable: boolean
      attempts: number
      retryAfterMs?: number
    },
  ): TripoModuleError {
    const details: Record<string, TripoJson> = {
      ...failure.whitelist,
      attempts: meta.attempts,
    }
    if (failure.httpStatus !== undefined) details.httpStatus = failure.httpStatus
    if (meta.retryAfterMs !== undefined) details.retryAfterMs = meta.retryAfterMs
    if (failure.suggestion !== undefined && details.suggestion === undefined) {
      details.suggestion = failure.suggestion
    }
    return new TripoModuleError({
      code: meta.code,
      message: failure.message,
      retryable: meta.retryable,
      requestId: failure.requestId ? redactTripoText(failure.requestId, [this.apiKey]) : undefined,
      upstreamCode: failure.upstreamCode,
      details,
      secrets: [this.apiKey],
      rawRemoteStatus: failure.rawRemoteStatus,
      safetyClass,
      httpStatus: failure.httpStatus,
    })
  }

  private classifyMalformed(
    safetyClass: TripoSafetyClass,
    httpStatus: number,
    requestId?: string,
  ): Failure {
    if (safetyClass === 'billable-submit') {
      return {
        code: 'tripo_submission_uncertain',
        retryable: false,
        autoRetry: false,
        retryAfterMs: null,
        httpStatus,
        requestId,
        message: 'Tripo response could not be decoded',
        whitelist: {},
        billableUncertain: true,
      }
    }
    return {
      code: 'tripo_upstream_unavailable',
      retryable: true,
      autoRetry: true,
      retryAfterMs: null,
      httpStatus,
      requestId,
      message: 'Tripo response could not be decoded',
      whitelist: {},
    }
  }

  private retryAfterHeaderFor(status: number, headers: AttemptResult['headers']): number | null {
    return status === 429 || status === 503
      ? parseRetryAfterHeader(headerValue(headers, 'retry-after'), this.nowImpl)
      : null
  }

  private classifyParsedEnvelope(
    parsed: Record<string, unknown>,
    status: number,
    headerRequestId: string | undefined,
    headers: AttemptResult['headers'],
    safetyClass: TripoSafetyClass,
  ): ClassifiedResponse {
    const code = normalizeUpstreamCode(parsed.code)
    const statusField = typeof parsed.status === 'string' ? parsed.status : undefined
    const bodyRequestId = typeof parsed.request_id === 'string' ? parsed.request_id : undefined
    const requestId = bodyRequestId ?? headerRequestId
    const data = parsed.data
    const message =
      typeof parsed.message === 'string'
        ? parsed.message
        : typeof parsed.msg === 'string'
          ? parsed.msg
          : `HTTP ${status}`
    const suggestion = typeof parsed.suggestion === 'string' ? parsed.suggestion : undefined
    const whitelist = extractWhitelist(parsed, data)
    const rawRemoteStatus =
      isRecord(data) && typeof data.status === 'string' ? data.status : undefined
    const isHttpSuccess = status >= 200 && status < 300
    if (
      isHttpSuccess &&
      isSuccessCode(code) &&
      statusField !== 'error' &&
      Object.prototype.hasOwnProperty.call(parsed, 'data')
    ) {
      return { ok: true, data, requestId }
    }
    if (isHttpSuccess && isSuccessCode(code) && statusField !== 'error') {
      return { ok: false, failure: this.classifyMalformed(safetyClass, status, requestId) }
    }
    const retryAfterMs = this.retryAfterHeaderFor(status, headers)
    if (isHttpSuccess && code === undefined && statusField !== 'error') {
      return { ok: false, failure: this.classifyMalformed(safetyClass, status, requestId) }
    }
    return {
      ok: false,
      failure: classifyBusinessError({
        httpStatus: status,
        upstreamCode: code,
        message,
        requestId,
        suggestion,
        whitelist,
        rawRemoteStatus,
        retryAfterMs,
        safetyClass,
      }),
    }
  }

  private classifyNonEnvelopeHttpError(
    status: number,
    headers: AttemptResult['headers'],
    headerRequestId: string | undefined,
    safetyClass: TripoSafetyClass,
  ): ClassifiedResponse {
    return {
      ok: false,
      failure: classifyBusinessError({
        httpStatus: status,
        upstreamCode: undefined,
        message: `HTTP ${status}`,
        requestId: headerRequestId,
        whitelist: {},
        retryAfterMs: this.retryAfterHeaderFor(status, headers),
        safetyClass,
      }),
    }
  }

  private classifyResponse(
    result: AttemptResult,
    safetyClass: TripoSafetyClass,
  ): ClassifiedResponse {
    const status = result.status ?? 0
    const text = result.text ?? ''
    const headers = result.headers
    const headerRequestId =
      headerValue(headers, 'x-request-id') ?? headerValue(headers, 'request-id')
    let parsed: unknown
    try {
      parsed = text.trim().length === 0 ? undefined : JSON.parse(text)
    } catch {
      if (status >= 200 && status < 300) {
        return { ok: false, failure: this.classifyMalformed(safetyClass, status, headerRequestId) }
      }
      parsed = undefined
    }
    if (isRecord(parsed)) {
      return this.classifyParsedEnvelope(parsed, status, headerRequestId, headers, safetyClass)
    }
    if (status < 200 || status >= 300) {
      return this.classifyNonEnvelopeHttpError(status, headers, headerRequestId, safetyClass)
    }
    return { ok: false, failure: this.classifyMalformed(safetyClass, status, headerRequestId) }
  }

  async requestJson<T = TripoJson>(options: TripoRequestOptions): Promise<T> {
    if (!isRecord(options) || typeof options.path !== 'string' || !options.safetyClass) {
      throw invalidConfiguration(
        'options',
        'request options with path and safetyClass are required',
      )
    }
    const url = this.buildUrl(options.path, options.query)
    this.timeoutFor(options)
    const safetyClass = options.safetyClass
    let attempt = 0
    for (;;) {
      attempt += 1
      if ((options.signal ?? this.signal)?.aborted) throw abortedError(safetyClass)
      const result = await this.performAttempt(url, options, true)
      let failure: Failure
      if (result.ok) {
        const classified = this.classifyResponse(result, safetyClass)
        if (classified.ok) return classified.data as T
        failure = classified.failure
      } else if (result.failureKind === 'aborted') {
        throw abortedError(safetyClass)
      } else if (result.failureKind === 'timeout' || result.failureKind === 'network') {
        const billable = safetyClass === 'billable-submit'
        failure = {
          code: billable ? 'tripo_submission_uncertain' : 'tripo_upstream_unavailable',
          retryable: !billable,
          autoRetry: !billable,
          retryAfterMs: null,
          message:
            result.failureKind === 'timeout' ? 'Tripo request timed out' : 'Tripo request failed',
          whitelist: {},
          billableUncertain: billable,
        }
      } else {
        failure = this.classifyMalformed(safetyClass, result.status ?? 0)
      }
      await this.throwOrRetry(failure, attempt, options, safetyClass)
    }
  }

  async requestNoContent(options: TripoRequestOptions): Promise<void> {
    await this.requestJson<null>(options)
  }

  /**
   * Opens a streaming response (SSE) with the same auth/timeout/retry rules.
   * The caller owns the returned handle and must call close() when finished;
   * the per-attempt timeout covers the whole stream until close().
   */
  private prepareStreamAttempt(
    options: TripoRequestOptions,
    timeoutMs: number,
  ): StreamAttemptContext {
    const headers = this.buildHeaders(options, options.body)
    if (isFormData(options.body)) {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'content-type') delete headers[key]
      }
    }
    const controller = new AbortController()
    let timedOut = false
    let external = false
    const externalSignal = options.signal ?? this.signal
    const onExternalAbort = () => {
      external = true
      controller.abort()
    }
    if (externalSignal?.aborted) {
      external = true
      controller.abort()
    } else {
      externalSignal?.addEventListener('abort', onExternalAbort, { once: true })
    }
    const timer = setTimeout(() => {
      if (!controller.signal.aborted) {
        timedOut = true
        controller.abort()
      }
    }, timeoutMs)
    const cleanup = () => {
      clearTimeout(timer)
      externalSignal?.removeEventListener('abort', onExternalAbort)
    }
    const init: FetchInit = {
      method: options.method ?? 'POST',
      headers,
      body: this.serializeBody(options.body),
      signal: controller.signal,
      redirect: 'manual',
    }
    return {
      init,
      cleanup,
      wasTimedOut: () => timedOut,
      wasExternal: () => external,
    }
  }

  async requestStream(options: TripoRequestOptions): Promise<TripoStreamHandle> {
    if (!isRecord(options) || typeof options.path !== 'string' || !options.safetyClass) {
      throw invalidConfiguration(
        'options',
        'request options with path and safetyClass are required',
      )
    }
    const url = this.buildUrl(options.path, options.query)
    const safetyClass = options.safetyClass
    const timeoutMs = this.timeoutFor({
      ...options,
      timeoutClass: options.timeoutClass ?? 'file',
    })
    let attempt = 0
    for (;;) {
      attempt += 1
      if ((options.signal ?? this.signal)?.aborted) throw abortedError(safetyClass)
      const prepared = this.prepareStreamAttempt(options, timeoutMs)
      let response: FetchResponse | undefined
      try {
        response = await this.fetchImpl(url, prepared.init)
      } catch {
        prepared.cleanup()
        if (prepared.wasExternal()) throw abortedError(safetyClass)
        const failure = streamRequestFailure(safetyClass, prepared.wasTimedOut())
        await this.throwOrRetry(failure, attempt, options, safetyClass)
        continue
      }
      if (response.status >= 200 && response.status < 300) {
        const requestId =
          headerValue(response.headers, 'x-request-id') ??
          headerValue(response.headers, 'request-id')
        return {
          response,
          requestId: requestId ? redactTripoText(requestId, [this.apiKey]) : undefined,
          close: prepared.cleanup,
        }
      }
      let text: string
      try {
        text = await response.text()
      } catch {
        prepared.cleanup()
        if (prepared.wasExternal()) throw abortedError(safetyClass)
        const failure = streamRequestFailure(safetyClass, prepared.wasTimedOut())
        await this.throwOrRetry(failure, attempt, options, safetyClass)
        continue
      }
      prepared.cleanup()
      const classified = this.classifyResponse(
        { ok: true, status: response.status, headers: response.headers, text },
        safetyClass,
      )
      if (classified.ok) {
        throw invalidConfiguration('stream', 'expected streaming response, got JSON envelope')
      }
      await this.throwOrRetry(classified.failure, attempt, options, safetyClass)
    }
  }

  private async performPutAttempt(
    url: string,
    body: Blob | Uint8Array | ArrayBuffer,
    opts: { contentType?: string; timeoutMs: number; signal?: AbortSignal },
  ): Promise<AttemptResult> {
    const controller = new AbortController()
    let timedOut = false
    let external = false
    const externalSignal = opts.signal ?? this.signal
    const onExternalAbort = () => {
      external = true
      controller.abort()
    }
    if (externalSignal?.aborted) {
      external = true
      controller.abort()
    } else {
      externalSignal?.addEventListener('abort', onExternalAbort, { once: true })
    }
    const timer = setTimeout(() => {
      if (!controller.signal.aborted) {
        timedOut = true
        controller.abort()
      }
    }, opts.timeoutMs)
    try {
      const headers = mergeHeaders(
        { 'Content-Type': opts.contentType ?? 'application/octet-stream' },
        undefined,
        true,
      )
      const init: FetchInit = {
        method: 'PUT',
        headers,
        body: body as unknown as FetchInit['body'],
        signal: controller.signal,
        redirect: 'manual',
      }
      const response = await this.fetchImpl(url, init)
      const status = response.status
      await response.text()
      return { ok: true, status, headers: response.headers }
    } catch (error) {
      if (external) return { ok: false, failureKind: 'aborted', error }
      return { ok: false, failureKind: timedOut ? 'timeout' : 'network', error }
    } finally {
      clearTimeout(timer)
      externalSignal?.removeEventListener('abort', onExternalAbort)
    }
  }

  private assertPresignedUrl(url: unknown): string {
    if (typeof url !== 'string' || url.length === 0 || url.length > 8192) {
      throw invalidConfiguration('url', 'presigned upload URL is invalid')
    }
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw invalidConfiguration('url', 'presigned upload URL is invalid')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw invalidConfiguration('url', 'presigned upload URL must use http(s)')
    }
    return url
  }

  /**
   * Uploads to a presigned storage URL without the Tripo Authorization header.
   * Retries only safe token-upload failures within the shared budget.
   */
  async putObject(
    url: string,
    body: Blob | Uint8Array | ArrayBuffer,
    opts: TripoPutOptions = {},
  ): Promise<void> {
    this.assertPresignedUrl(url)
    if (opts.timeoutMs !== undefined) {
      validatePositiveFinite('timeoutMs', opts.timeoutMs)
    }
    const timeoutMs = opts.timeoutMs ?? this.retry.fileTimeoutMs
    let attempt = 0
    for (;;) {
      attempt += 1
      if ((opts.signal ?? this.signal)?.aborted) throw abortedError('token-upload')
      const result = await this.performPutAttempt(url, body, {
        contentType: opts.contentType,
        timeoutMs,
        signal: opts.signal,
      })
      if (result.ok) {
        const status = result.status ?? 0
        if (status >= 200 && status < 300) return
        const retryAfterMs =
          status === 429 || status === 503
            ? parseRetryAfterHeader(headerValue(result.headers, 'retry-after'), this.nowImpl)
            : null
        const failure = classifyBusinessError({
          httpStatus: status,
          upstreamCode: undefined,
          message:
            status === 403
              ? 'Presigned upload URL was rejected'
              : `Presigned upload failed with HTTP ${status}`,
          whitelist: {},
          retryAfterMs,
          safetyClass: 'token-upload',
        })
        await this.throwOrRetry(
          failure,
          attempt,
          {
            path: '/',
            safetyClass: 'token-upload',
            signal: opts.signal,
          },
          'token-upload',
        )
        continue
      }
      if (result.failureKind === 'aborted') throw abortedError('token-upload')
      const failure: Failure = {
        code: 'tripo_upstream_unavailable',
        retryable: true,
        autoRetry: true,
        retryAfterMs: null,
        message:
          result.failureKind === 'timeout'
            ? 'Presigned upload timed out'
            : 'Presigned upload failed',
        whitelist: {},
      }
      await this.throwOrRetry(
        failure,
        attempt,
        { path: '/', safetyClass: 'token-upload', signal: opts.signal },
        'token-upload',
      )
    }
  }

  /**
   * Runs the format-matrix presign branch with one shared maxAttempts budget covering
   * every presign + storage PUT cycle (including the first). Failed cycles'
   * URLs/tokens live only in local variables and are never returned or logged.
   */
  private parsePresignedResponse(
    data: unknown,
  ): { presignedUrl: string; fileToken: string } | null {
    if (
      !isRecord(data) ||
      typeof data.presigned_url !== 'string' ||
      !isFileToken(data.file_token)
    ) {
      return null
    }
    try {
      return {
        presignedUrl: this.assertPresignedUrl(data.presigned_url),
        fileToken: data.file_token,
      }
    } catch {
      return null
    }
  }

  private async presignForUpload(
    presignOptions: TripoRequestOptions,
  ): Promise<
    | { kind: 'ok'; presignedUrl: string; fileToken: string }
    | { kind: 'failure'; failure: Failure }
    | { kind: 'aborted' }
  > {
    const presignUrl = this.buildUrl('/files/presign')
    const presignResult = await this.performAttempt(presignUrl, presignOptions, true)
    if (!presignResult.ok) {
      if (presignResult.failureKind === 'aborted') return { kind: 'aborted' }
      return {
        kind: 'failure',
        failure: {
          code: 'tripo_upstream_unavailable',
          retryable: true,
          autoRetry: true,
          retryAfterMs: null,
          message:
            presignResult.failureKind === 'timeout'
              ? 'Tripo presign request timed out'
              : 'Tripo presign request failed',
          whitelist: {},
        },
      }
    }
    const classified = this.classifyResponse(presignResult, 'token-upload')
    if (!classified.ok) return { kind: 'failure', failure: classified.failure }
    const parsed = this.parsePresignedResponse(classified.data)
    if (parsed) {
      return { kind: 'ok', presignedUrl: parsed.presignedUrl, fileToken: parsed.fileToken }
    }
    return {
      kind: 'failure',
      failure: {
        code: 'tripo_upstream_unavailable',
        retryable: true,
        autoRetry: true,
        retryAfterMs: null,
        httpStatus: presignResult.status,
        requestId: classified.requestId,
        message: 'Tripo presign response is malformed',
        whitelist: {},
      },
    }
  }

  private putStatusFailure(status: number, retryAfterMs: number | null): Failure {
    if (status === 403 || status === 404 || status === 410) {
      return {
        code: 'tripo_upstream_unavailable',
        retryable: true,
        autoRetry: true,
        retryAfterMs,
        httpStatus: status,
        message: 'Presigned upload URL expired',
        whitelist: {},
      }
    }
    if (status === 429) {
      return {
        code: 'tripo_rate_limited',
        retryable: true,
        autoRetry: true,
        retryAfterMs,
        httpStatus: status,
        message: 'Presigned upload rate limited',
        whitelist: {},
      }
    }
    if (status >= 500 || status === 503) {
      return {
        code: 'tripo_upstream_unavailable',
        retryable: true,
        autoRetry: true,
        retryAfterMs,
        httpStatus: status,
        message: 'Presigned upload service unavailable',
        whitelist: {},
      }
    }
    return {
      code: 'tripo_invalid_request',
      retryable: false,
      autoRetry: false,
      retryAfterMs,
      httpStatus: status,
      message: `Presigned upload failed with HTTP ${status}`,
      whitelist: {},
    }
  }

  private classifyPutAttempt(
    putResult: AttemptResult,
  ): { kind: 'aborted' } | { kind: 'failure'; failure: Failure } {
    if (putResult.ok) {
      const status = putResult.status ?? 0
      const retryAfterMs = this.retryAfterHeaderFor(status, putResult.headers)
      return { kind: 'failure', failure: this.putStatusFailure(status, retryAfterMs) }
    }
    if (putResult.failureKind === 'aborted') return { kind: 'aborted' }
    return {
      kind: 'failure',
      failure: {
        code: 'tripo_upstream_unavailable',
        retryable: true,
        autoRetry: true,
        retryAfterMs: null,
        message:
          putResult.failureKind === 'timeout'
            ? 'Presigned upload timed out'
            : 'Presigned upload failed',
        whitelist: {},
      },
    }
  }

  async uploadPresigned(options: TripoPresignedUploadOptions): Promise<TripoPresignedUploadResult> {
    if (
      !isRecord(options) ||
      typeof options.format !== 'string' ||
      options.format.length === 0 ||
      !(
        isBlob(options.body) ||
        options.body instanceof Uint8Array ||
        options.body instanceof ArrayBuffer
      )
    ) {
      throw invalidConfiguration('options', 'presigned upload requires format and file body')
    }
    const presignOptions: TripoRequestOptions = {
      method: 'POST',
      path: '/files/presign',
      body: { format: options.format },
      safetyClass: 'token-upload',
      timeoutClass: 'request',
      signal: options.signal,
    }
    let attempt = 0
    for (;;) {
      attempt += 1
      if ((options.signal ?? this.signal)?.aborted) throw abortedError('token-upload')
      const presign = await this.presignForUpload(presignOptions)
      if (presign.kind === 'aborted') throw abortedError('token-upload')
      if (presign.kind === 'failure') {
        await this.throwOrRetry(presign.failure, attempt, presignOptions, 'token-upload')
        continue
      }
      const putResult = await this.performPutAttempt(presign.presignedUrl, options.body, {
        contentType: 'application/octet-stream',
        timeoutMs: this.retry.fileTimeoutMs,
        signal: options.signal,
      })
      if (putResult.ok && (putResult.status ?? 0) >= 200 && (putResult.status ?? 0) < 300) {
        return { fileToken: presign.fileToken }
      }
      const putOutcome = this.classifyPutAttempt(putResult)
      if (putOutcome.kind === 'aborted') throw abortedError('token-upload')
      await this.throwOrRetry(putOutcome.failure, attempt, presignOptions, 'token-upload')
    }
  }
}

export function createTripoTransport(options: TripoTransportOptions): TripoTransport {
  return new TripoTransport(options)
}

export function supportedTripoRegions(): readonly TripoRegion[] {
  return ['ov']
}
