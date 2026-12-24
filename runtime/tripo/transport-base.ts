import { TRIPO_BASE_URL } from './capabilities.generated.js'
import { redactTripoText, TripoModuleError } from './errors.js'
import type { TripoJson, TripoRegion } from './types.js'
import {
  isRecord,
  invalidConfiguration,
  abortedError,
  defaultSleep,
  resolveTripoRetryConfig,
  headerValue,
  parseRetryAfterHeader,
  isFormData,
  isBlob,
  mergeHeaders,
  extractWhitelist,
  normalizeUpstreamCode,
  isSuccessCode,
  classifyBusinessError,
} from './transport-core.js'
import type {
  FetchFn,
  FetchInit,
  TripoSafetyClass,
  ResolvedTripoRetryConfig,
  TripoSleep,
  TripoTransportOptions,
  TripoRequestBody,
  TripoRequestOptions,
  AttemptResult,
  Failure,
  ClassifiedResponse,
} from './transport-core.js'

export class TripoTransportBase {
  readonly region: TripoRegion
  readonly retry: ResolvedTripoRetryConfig
  protected readonly apiKey: string
  protected readonly fetchImpl: FetchFn
  protected readonly sleepImpl: TripoSleep
  protected readonly nowImpl: () => number
  protected readonly randomImpl: () => number
  protected readonly signal?: AbortSignal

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

  protected buildUrl(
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

  protected timeoutFor(options: TripoRequestOptions): number {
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

  protected buildHeaders(options: TripoRequestOptions, body: unknown): Record<string, string> {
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

  protected serializeBody(body: TripoRequestBody | undefined): FetchInit['body'] {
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

  protected prepareFetch(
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

  protected async performAttempt(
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

  protected computeBackoff(attemptIndex: number): number {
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

  protected async throwOrRetry(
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

  protected makeError(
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

  protected classifyMalformed(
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

  protected retryAfterHeaderFor(status: number, headers: AttemptResult['headers']): number | null {
    return status === 429 || status === 503
      ? parseRetryAfterHeader(headerValue(headers, 'retry-after'), this.nowImpl)
      : null
  }

  protected classifyParsedEnvelope(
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

  protected classifyNonEnvelopeHttpError(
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

  protected classifyResponse(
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
}
