import { isFileToken } from './capabilities.js'
import { redactTripoText } from './errors.js'
import { TripoTransportBase } from './transport-base.js'
import {
  isRecord,
  invalidConfiguration,
  abortedError,
  validatePositiveFinite,
  headerValue,
  parseRetryAfterHeader,
  isFormData,
  isBlob,
  mergeHeaders,
  streamRequestFailure,
  classifyBusinessError,
} from './transport-core.js'
import type {
  FetchInit,
  FetchResponse,
  AttemptResult,
  Failure,
  StreamAttemptContext,
  TripoRequestOptions,
  TripoTransportOptions,
  TripoStreamHandle,
  TripoPutOptions,
  TripoPresignedUploadOptions,
  TripoPresignedUploadResult,
} from './transport-core.js'

export class TripoTransport extends TripoTransportBase {
  constructor(options: TripoTransportOptions) {
    super(options)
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
