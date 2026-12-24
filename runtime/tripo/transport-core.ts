// The single Tripo v3 REST transport: strict base-URL/auth routing,
// per-attempt timeout, bounded retry/backoff with Retry-After, unified
// {code,status?,data} decoding and stable error normalization.
import { TripoModuleError } from './errors.js'
import type { TripoJson, TripoRegion } from './types.js'

export type FetchFn = typeof globalThis.fetch
export type FetchInit = NonNullable<Parameters<FetchFn>[1]>
export type FetchResponse = Awaited<ReturnType<FetchFn>>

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

export interface AttemptResult {
  ok: boolean
  status?: number
  headers?: FetchResponse['headers']
  text?: string
  failureKind?: 'timeout' | 'network' | 'aborted'
  error?: unknown
}

export interface Failure {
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

export type ClassifiedResponse =
  { ok: true; data: unknown; requestId?: string } | { ok: false; failure: Failure }

export const SUCCESSFUL_429_CODES = new Set([1007, 2000])
export const RETIRED_MODEL_CODE = 2015
export const EXPIRED_OUTPUT_CODE = 2006
export const TASK_NOT_FOUND_CODES = new Set([2001])

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function invalidConfiguration(field: string, message: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_invalid_configuration',
    message,
    details: { field },
  })
}

export function abortedError(safetyClass: TripoSafetyClass): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_upstream_unavailable',
    message: 'Tripo request aborted',
    retryable: false,
    details: { attempts: 0, aborted: true },
    safetyClass,
  })
}

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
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

export function validatePositiveFinite(name: string, value: unknown): number {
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

export function headerValue(headers: unknown, name: string): string | undefined {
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

export function parseRetryAfterHeader(value: string | undefined, now: () => number): number | null {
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

export function isFormData(value: unknown): value is FormData {
  return typeof FormData !== 'undefined' && value instanceof FormData
}

export function isBlob(value: unknown): value is Blob {
  return typeof Blob !== 'undefined' && value instanceof Blob
}

export function mergeHeaders(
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

export function extractWhitelist(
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

export function streamRequestFailure(safetyClass: TripoSafetyClass, timedOut: boolean): Failure {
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

export interface StreamAttemptContext {
  init: FetchInit
  cleanup: () => void
  wasTimedOut: () => boolean
  wasExternal: () => boolean
}

export function normalizeUpstreamCode(value: unknown): string | number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim().length > 0) {
    const trimmed = value.trim()
    return /^-?\d+$/.test(trimmed) ? Number(trimmed) : trimmed
  }
  return undefined
}

export function isSuccessCode(code: string | number | undefined): boolean {
  return code === 0 || code === '0'
}

export type BusinessErrorBase = Omit<Failure, 'code' | 'retryable' | 'autoRetry'>

export function classifyRateLimitedBusinessError(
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

export function classifyTransientBusinessError(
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

export function classifyClientOrRedirectBusinessError(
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

export function classifyBusinessError(input: {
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
