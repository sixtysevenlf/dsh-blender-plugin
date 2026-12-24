import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TripoTransport,
  createTripoTransport,
  supportedTripoRegions,
} from '../../../../runtime/tripo/transport.js'
import {
  TripoModuleError,
  isTripoModuleError,
  toTripoErrorData,
} from '../../../../runtime/tripo/errors.js'
import type { TripoRetryConfig } from '../../../../runtime/tripo/transport.js'

const KEY = 'ov-regression-secret-key-123456'

type FetchMock = ReturnType<typeof vi.fn>

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function textResponse(
  body: string,
  status: number,
  headers: Record<string, string> = {},
): Response {
  return new Response(body, { status, headers })
}

function makeTransport(options: {
  fetch: FetchMock
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  retry?: TripoRetryConfig
  signal?: AbortSignal
}): TripoTransport {
  const input: Record<string, unknown> = {
    region: 'ov',
    apiKey: KEY,
    fetch: options.fetch as unknown as typeof fetch,
    retry: options.retry,
    signal: options.signal,
  }
  if (options.sleep !== undefined) input.sleep = options.sleep
  return createTripoTransport(input as never)
}

async function rejectError(promise: Promise<unknown>): Promise<TripoModuleError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(TripoModuleError)
    return error as TripoModuleError
  }
  throw new Error('expected a rejected TripoModuleError')
}

function capturedCall(
  fetchMock: FetchMock,
  index = 0,
): { url: string; init: Record<string, unknown> } {
  const call = fetchMock.mock.calls[index] as [string, Record<string, unknown>]
  return { url: call[0], init: call[1] }
}

function hangingFetch(started: () => void): FetchMock {
  return vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
    started()
    return new Promise<Response>((_resolve, reject) => {
      const onAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      if (init?.signal?.aborted) onAbort()
      else init?.signal?.addEventListener('abort', onAbort, { once: true })
    })
  })
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Tripo transport defensive boundaries', () => {
  it('validates constructor, request, stream and presigned upload option inputs', async () => {
    const fetchMock = vi.fn()
    for (const invalid of [null, 'not-options']) {
      let error: unknown
      try {
        createTripoTransport(invalid as never)
      } catch (caught) {
        error = caught
      }
      expect(error).toBeInstanceOf(TripoModuleError)
      expect((error as TripoModuleError).code).toBe('tripo_invalid_configuration')
      expect((error as TripoModuleError).details).toMatchObject({ field: 'options' })
    }
    for (const apiKey of ['   ', 'line1\nline2']) {
      let error: unknown
      try {
        createTripoTransport({
          region: 'ov',
          apiKey,
          fetch: fetchMock as unknown as typeof fetch,
        })
      } catch (caught) {
        error = caught
      }
      expect(error).toBeInstanceOf(TripoModuleError)
      expect((error as TripoModuleError).details).toMatchObject({ field: 'apiKey' })
    }

    const transport = makeTransport({ fetch: fetchMock })
    expect(await rejectError(transport.requestJson(null as never))).toMatchObject({
      code: 'tripo_invalid_configuration',
      details: { field: 'options' },
    })
    expect(await rejectError(transport.requestStream({ path: '/x' } as never))).toMatchObject({
      code: 'tripo_invalid_configuration',
      details: { field: 'options' },
    })
    expect(
      await rejectError(transport.uploadPresigned({ format: '', body: new Uint8Array() } as never)),
    ).toMatchObject({
      code: 'tripo_invalid_configuration',
      details: { field: 'options' },
    })

    for (const [url, field] of [
      ['', 'url'],
      ['not a url', 'url'],
      ['ftp://storage.example/upload', 'url'],
    ] as const) {
      const error = await rejectError(transport.putObject(url, new Uint8Array([1])))
      expect(error.code).toBe('tripo_invalid_configuration')
      expect(error.details).toMatchObject({ field })
    }
    const invalidTimeout = await rejectError(
      transport.putObject('https://storage.example/x', new Uint8Array([1]), { timeoutMs: 0 }),
    )
    expect(invalidTimeout).toMatchObject({
      code: 'tripo_invalid_configuration',
      details: { field: 'timeoutMs' },
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(supportedTripoRegions()).toEqual(['ov'])
  })

  it('accepts a positive per-call timeout and plain header records', async () => {
    const fetchMock = vi.fn(async () => ({
      status: 200,
      headers: { 'X-Request-Id': 'req_plain_header' },
      text: async () => JSON.stringify({ code: 0, status: 'success', data: { balance: 3 } }),
    }))
    const transport = makeTransport({ fetch: fetchMock })
    const result = await transport.requestJson<{ balance: number }>({
      method: 'GET',
      path: '/account/balance',
      safetyClass: 'safe-read',
      timeoutMs: 25,
    })
    expect(result).toEqual({ balance: 3 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const init = capturedCall(fetchMock).init
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`)

    const errorFetch = vi.fn(async () => ({
      status: 400,
      headers: { 'request-id': 'req_lower_header' },
      text: async () => JSON.stringify({ code: 1004, status: 'error', message: 'bad input' }),
    }))
    const error = await rejectError(
      makeTransport({ fetch: errorFetch }).requestJson({
        method: 'GET',
        path: '/account/balance',
        safetyClass: 'safe-read',
      }),
    )
    expect(error.requestId).toBe('req_lower_header')
    expect(errorFetch).toHaveBeenCalledTimes(1)
  })

  it('covers default sleep retry, sleep aborts/failures and externally aborted fetches', async () => {
    const preAborted = new AbortController()
    preAborted.abort()
    const noFetch = vi.fn()
    const preError = await rejectError(
      makeTransport({ fetch: noFetch }).requestJson({
        method: 'GET',
        path: '/account/balance',
        safetyClass: 'safe-read',
        signal: preAborted.signal,
      }),
    )
    expect(preError).toMatchObject({
      code: 'tripo_upstream_unavailable',
      retryable: false,
      details: { attempts: 0, aborted: true },
    })
    expect(noFetch).not.toHaveBeenCalled()

    let calls = 0
    const retryFetch = vi.fn(async () => {
      calls += 1
      if (calls === 1) {
        return jsonResponse({ code: 1008, status: 'error', message: 'busy' }, 503)
      }
      return jsonResponse({ code: 0, status: 'success', data: { balance: 9 } })
    })
    const retried = await makeTransport({
      fetch: retryFetch,
      retry: { retryBaseMs: 1, maxAttempts: 2 },
    }).requestJson<{ balance: number }>({
      method: 'GET',
      path: '/account/balance',
      safetyClass: 'safe-read',
    })
    expect(retried).toEqual({ balance: 9 })
    expect(retryFetch).toHaveBeenCalledTimes(2)

    const abortController = new AbortController()
    const abortFetch = vi.fn(async () =>
      jsonResponse({ code: 1008, status: 'error', message: 'busy' }, 503),
    )
    const abortPromise = makeTransport({
      fetch: abortFetch,
      retry: { retryBaseMs: 200, maxAttempts: 2 },
      signal: abortController.signal,
    }).requestJson({
      method: 'GET',
      path: '/account/balance',
      safetyClass: 'safe-read',
    })
    const abortSettled = abortPromise.catch((error: unknown) => error)
    await new Promise((resolve) => setTimeout(resolve, 20))
    abortController.abort()
    const abortError = await abortSettled
    expect(abortError).toBeInstanceOf(TripoModuleError)
    expect((abortError as TripoModuleError).details).toMatchObject({ aborted: true, attempts: 0 })
    expect(abortFetch).toHaveBeenCalledTimes(1)

    const sleepFailure = vi.fn(async () => {
      throw new Error('sleep interrupted')
    })
    const sleepFetch = vi.fn(async () =>
      jsonResponse({ code: 1008, status: 'error', message: 'busy' }, 503),
    )
    const sleepError = await rejectError(
      makeTransport({ fetch: sleepFetch, sleep: sleepFailure }).requestJson({
        method: 'GET',
        path: '/account/balance',
        safetyClass: 'safe-read',
      }),
    )
    expect(sleepError).toMatchObject({
      code: 'tripo_upstream_unavailable',
      retryable: false,
      details: { attempts: 0, aborted: true },
    })
    expect(sleepFetch).toHaveBeenCalledTimes(1)
    expect(sleepFailure).toHaveBeenCalledTimes(1)

    const fetchAbort = new AbortController()
    let startedResolve!: () => void
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve
    })
    const externalFetch = hangingFetch(startedResolve)
    const externalPromise = makeTransport({ fetch: externalFetch }).requestJson({
      method: 'GET',
      path: '/account/balance',
      safetyClass: 'safe-read',
      signal: fetchAbort.signal,
    })
    const externalSettled = externalPromise.catch((error: unknown) => error)
    await started
    fetchAbort.abort()
    const externalError = await externalSettled
    expect(externalError).toBeInstanceOf(TripoModuleError)
    expect((externalError as TripoModuleError).code).toBe('tripo_upstream_unavailable')
    expect((externalError as TripoModuleError).details).toMatchObject({ aborted: true })
    expect(externalFetch).toHaveBeenCalledTimes(1)
  })

  it('normalizes abnormal upstream envelopes, redirects and malformed bodies', async () => {
    const numericStringFetch = vi.fn(async (url: string) => {
      if (url.includes('/balance')) {
        return jsonResponse({ code: '1008', message: 'busy' }, 503)
      }
      if (url.includes('/usage')) {
        return jsonResponse({ code: 'custom_code', message: 'custom failure' }, 400)
      }
      return jsonResponse({ code: '   ', message: 'blank code' }, 400)
    })
    const numericError = await rejectError(
      makeTransport({ fetch: numericStringFetch, retry: { maxAttempts: 1 } }).requestJson({
        method: 'GET',
        path: '/account/balance',
        safetyClass: 'safe-read',
      }),
    )
    expect(numericError.upstreamCode).toBe(1008)
    expect(numericError.code).toBe('tripo_upstream_unavailable')
    expect(numericError.retryable).toBe(true)
    const customError = await rejectError(
      makeTransport({ fetch: numericStringFetch, retry: { maxAttempts: 1 } }).requestJson({
        method: 'GET',
        path: '/account/usage',
        safetyClass: 'safe-read',
      }),
    )
    expect(customError.upstreamCode).toBe('custom_code')
    expect(customError.code).toBe('tripo_invalid_request')
    const blankError = await rejectError(
      makeTransport({ fetch: numericStringFetch, retry: { maxAttempts: 1 } }).requestJson({
        method: 'GET',
        path: '/account/other',
        safetyClass: 'safe-read',
      }),
    )
    expect(blankError.upstreamCode).toBeUndefined()
    expect(blankError.code).toBe('tripo_invalid_request')

    const expiredFetch = vi.fn(async () =>
      jsonResponse(
        {
          code: 2001,
          status: 'error',
          message: 'task gone',
          data: { status: 'failed', files_expired: true },
        },
        404,
      ),
    )
    const expired = await rejectError(
      makeTransport({ fetch: expiredFetch, retry: { maxAttempts: 1 } }).requestJson({
        method: 'GET',
        path: '/tasks/c0ffee00-0000-4000-8000-000000000001',
        safetyClass: 'safe-read',
      }),
    )
    expect(expired.code).toBe('tripo_task_not_found')
    expect(expired.details).toMatchObject({ filesExpired: true, attempts: 1 })

    for (const [status, safetyClass, expectedCode] of [
      [408, 'safe-read', 'tripo_upstream_unavailable'],
      [425, 'billable-submit', 'tripo_submission_uncertain'],
    ] as const) {
      const transientFetch = vi.fn(async () =>
        jsonResponse({ code: 1000, status: 'error', message: 'timeout' }, status),
      )
      const transient = await rejectError(
        makeTransport({ fetch: transientFetch, retry: { maxAttempts: 1 } }).requestJson({
          method: 'POST',
          path: '/generation/text-to-model',
          safetyClass,
        }),
      )
      expect(transient.code).toBe(expectedCode)
      expect(transientFetch).toHaveBeenCalledTimes(1)
    }

    const redirectFetch = vi.fn(async () => textResponse('', 302))
    const redirect = await rejectError(
      makeTransport({ fetch: redirectFetch, retry: { maxAttempts: 1 } }).requestJson({
        method: 'GET',
        path: '/account/balance',
        safetyClass: 'safe-read',
      }),
    )
    expect(redirect).toMatchObject({
      code: 'tripo_upstream_unavailable',
      retryable: false,
      httpStatus: 302,
    })

    const twoXxBusinessFetch = vi.fn(async () =>
      jsonResponse({ code: 9999, status: 'error', message: 'odd business error' }, 200),
    )
    const twoXxBusiness = await rejectError(
      makeTransport({ fetch: twoXxBusinessFetch, retry: { maxAttempts: 1 } }).requestJson({
        method: 'GET',
        path: '/account/balance',
        safetyClass: 'safe-read',
      }),
    )
    expect(twoXxBusiness).toMatchObject({
      code: 'tripo_invalid_request',
      upstreamCode: 9999,
      retryable: false,
    })

    const nonEnvelopeFetch = vi.fn(async () => textResponse('not-json', 502))
    const nonEnvelope = await rejectError(
      makeTransport({ fetch: nonEnvelopeFetch, retry: { maxAttempts: 1 } }).requestJson({
        method: 'GET',
        path: '/account/balance',
        safetyClass: 'safe-read',
      }),
    )
    expect(nonEnvelope).toMatchObject({
      code: 'tripo_upstream_unavailable',
      httpStatus: 502,
      details: { attempts: 1, httpStatus: 502 },
    })

    const arrayFetch = vi.fn(async () => jsonResponse([], 200))
    const arrayError = await rejectError(
      makeTransport({ fetch: arrayFetch, retry: { maxAttempts: 1 } }).requestJson({
        method: 'GET',
        path: '/account/balance',
        safetyClass: 'safe-read',
      }),
    )
    expect(arrayError.code).toBe('tripo_upstream_unavailable')
    expect(arrayError.details).toMatchObject({ attempts: 1 })

    const missingDataFetch = vi.fn(async () => jsonResponse({ code: 0, status: 'success' }, 200))
    const missingData = await rejectError(
      makeTransport({ fetch: missingDataFetch, retry: { maxAttempts: 1 } }).requestJson({
        method: 'GET',
        path: '/account/balance',
        safetyClass: 'safe-read',
      }),
    )
    expect(missingData.code).toBe('tripo_upstream_unavailable')
    expect(missingData.details).toMatchObject({ attempts: 1 })

    const noContentFetch = vi.fn(async () =>
      jsonResponse({ code: 0, status: 'success', data: null }, 200),
    )
    await expect(
      makeTransport({ fetch: noContentFetch }).requestNoContent({
        method: 'GET',
        path: '/account/balance',
        safetyClass: 'safe-read',
      }),
    ).resolves.toBeUndefined()
    expect(noContentFetch).toHaveBeenCalledTimes(1)
  })

  it('covers streaming form-data, retries, response body failures and abort boundaries', async () => {
    const formFetch = vi.fn(
      async () =>
        new Response('data: {"type":"progress"}\n\n', {
          status: 200,
          headers: { 'x-request-id': 'req_stream_form' },
        }),
    )
    const form = new FormData()
    form.set('file', new Blob(['x']), 'x.png')
    const formHandle = await makeTransport({ fetch: formFetch }).requestStream({
      method: 'POST',
      path: '/files',
      body: form,
      headers: { 'Content-Type': 'multipart/form-data' },
      safetyClass: 'token-upload',
    })
    const formInit = capturedCall(formFetch).init
    const formHeaders = formInit.headers as Record<string, string>
    expect(Object.keys(formHeaders).some((key) => key.toLowerCase() === 'content-type')).toBe(false)
    expect(formHeaders.Authorization).toBe(`Bearer ${KEY}`)
    expect(formInit.body).toBe(form)
    expect(formHandle.requestId).toBe('req_stream_form')
    formHandle.close()

    let streamCalls = 0
    const retryFetch = vi.fn(async () => {
      streamCalls += 1
      if (streamCalls === 1) throw new Error('socket closed')
      return new Response('data: {"type":"progress"}\n\n', { status: 200 })
    })
    const streamSleep = vi.fn(async () => {})
    const retriedHandle = await makeTransport({
      fetch: retryFetch,
      sleep: streamSleep,
      retry: { maxAttempts: 2 },
    }).requestStream({
      method: 'POST',
      path: '/files',
      body: { content: 'hi', stream: true },
      safetyClass: 'safe-read',
    })
    expect(retryFetch).toHaveBeenCalledTimes(2)
    expect(streamSleep).toHaveBeenCalledTimes(1)
    retriedHandle.close()

    const abortController = new AbortController()
    let streamStartedResolve!: () => void
    const streamStarted = new Promise<void>((resolve) => {
      streamStartedResolve = resolve
    })
    const abortFetch = hangingFetch(streamStartedResolve)
    const abortPromise = makeTransport({ fetch: abortFetch }).requestStream({
      method: 'POST',
      path: '/files',
      body: { content: 'hi', stream: true },
      safetyClass: 'safe-read',
      signal: abortController.signal,
    })
    const abortSettled = abortPromise.catch((error: unknown) => error)
    await streamStarted
    abortController.abort()
    const abortError = await abortSettled
    expect(abortError).toBeInstanceOf(TripoModuleError)
    expect((abortError as TripoModuleError).details).toMatchObject({ aborted: true })
    expect(abortFetch).toHaveBeenCalledTimes(1)

    let nonOkCalls = 0
    const nonOkFetch = vi.fn(async () => {
      nonOkCalls += 1
      if (nonOkCalls === 1) {
        return jsonResponse({ code: 1008, status: 'error', message: 'busy' }, 503)
      }
      return new Response('data: {"type":"progress"}\n\n', { status: 200 })
    })
    const nonOkSleep = vi.fn(async () => {})
    const nonOkHandle = await makeTransport({
      fetch: nonOkFetch,
      sleep: nonOkSleep,
      retry: { maxAttempts: 2 },
    }).requestStream({
      method: 'POST',
      path: '/files',
      body: { content: 'hi', stream: true },
      safetyClass: 'safe-read',
    })
    expect(nonOkFetch).toHaveBeenCalledTimes(2)
    expect(nonOkSleep).toHaveBeenCalledTimes(1)
    nonOkHandle.close()

    let textFailureCalls = 0
    const textFailureFetch = vi.fn(async () => {
      textFailureCalls += 1
      if (textFailureCalls === 1) {
        return {
          status: 500,
          headers: new Headers(),
          text: async () => {
            throw new Error('body read failed')
          },
        } as unknown as Response
      }
      return new Response('data: {"type":"progress"}\n\n', { status: 200 })
    })
    const textFailureSleep = vi.fn(async () => {})
    const textFailureHandle = await makeTransport({
      fetch: textFailureFetch,
      sleep: textFailureSleep,
      retry: { maxAttempts: 2 },
    }).requestStream({
      method: 'POST',
      path: '/files',
      body: { content: 'hi', stream: true },
      safetyClass: 'safe-read',
    })
    expect(textFailureFetch).toHaveBeenCalledTimes(2)
    expect(textFailureSleep).toHaveBeenCalledTimes(1)
    textFailureHandle.close()
  })

  it('covers presigned upload malformed responses, aborts, PUT status mappings and timeouts', async () => {
    const validPresign = {
      presigned_url: 'https://storage.example/put',
      file_token: 'file_token_1',
    }
    const malformedFetch = vi.fn(async () =>
      jsonResponse({
        code: 0,
        status: 'success',
        data: { ...validPresign, presigned_url: 'ftp://storage.example/put' },
      }),
    )
    const malformedError = await rejectError(
      makeTransport({ fetch: malformedFetch, retry: { maxAttempts: 1 } }).uploadPresigned({
        format: 'png',
        body: new Uint8Array([1, 2]),
      }),
    )
    expect(malformedError.code).toBe('tripo_upstream_unavailable')
    expect(malformedError.retryable).toBe(true)
    expect(malformedFetch).toHaveBeenCalledTimes(1)

    const abortController = new AbortController()
    let presignStartedResolve!: () => void
    const presignStarted = new Promise<void>((resolve) => {
      presignStartedResolve = resolve
    })
    const abortFetch = hangingFetch(presignStartedResolve)
    const abortPromise = makeTransport({ fetch: abortFetch }).uploadPresigned({
      format: 'png',
      body: new Uint8Array([1, 2]),
      signal: abortController.signal,
    })
    const abortSettled = abortPromise.catch((error: unknown) => error)
    await presignStarted
    abortController.abort()
    const abortError = await abortSettled
    expect(abortError).toBeInstanceOf(TripoModuleError)
    expect((abortError as TripoModuleError).details).toMatchObject({ aborted: true })
    expect(abortFetch).toHaveBeenCalledTimes(1)

    for (const [status, expectedCode, expectedRetryable] of [
      [429, 'tripo_rate_limited', true],
      [418, 'tripo_invalid_request', false],
    ] as const) {
      let call = 0
      const statusFetch = vi.fn(async () => {
        call += 1
        if (call === 1) return jsonResponse({ code: 0, status: 'success', data: validPresign })
        return textResponse('', status)
      })
      const statusError = await rejectError(
        makeTransport({ fetch: statusFetch, retry: { maxAttempts: 1 } }).uploadPresigned({
          format: 'png',
          body: new Uint8Array([1, 2]),
        }),
      )
      expect(statusError.code).toBe(expectedCode)
      expect(statusError.retryable).toBe(expectedRetryable)
      expect(statusError.httpStatus).toBe(status)
      expect(statusFetch).toHaveBeenCalledTimes(2)
    }

    const putAbortController = new AbortController()
    let putStartedResolve!: () => void
    const putStarted = new Promise<void>((resolve) => {
      putStartedResolve = resolve
    })
    const putAbortFetch = hangingFetch(putStartedResolve)
    const putAbortPromise = makeTransport({ fetch: putAbortFetch }).putObject(
      'https://storage.example/upload',
      new Uint8Array([1]),
      { signal: putAbortController.signal },
    )
    const putAbortSettled = putAbortPromise.catch((error: unknown) => error)
    await putStarted
    putAbortController.abort()
    const putAbortError = await putAbortSettled
    expect(putAbortError).toBeInstanceOf(TripoModuleError)
    expect((putAbortError as TripoModuleError).details).toMatchObject({ aborted: true })
    expect(putAbortFetch).toHaveBeenCalledTimes(1)

    vi.useFakeTimers()
    let putTimeoutStartedResolve!: () => void
    const putTimeoutStarted = new Promise<void>((resolve) => {
      putTimeoutStartedResolve = resolve
    })
    const putTimeoutFetch = hangingFetch(putTimeoutStartedResolve)
    const timeoutTransport = makeTransport({
      fetch: putTimeoutFetch,
      retry: { fileTimeoutMs: 5, maxAttempts: 1 },
    })
    const timeoutPromise = timeoutTransport.putObject(
      'https://storage.example/upload',
      new Uint8Array([1]),
    )
    const timeoutSettled = timeoutPromise.catch((error: unknown) => error)
    await putTimeoutStarted
    await vi.advanceTimersByTimeAsync(5)
    const timeoutError = await timeoutSettled
    expect(timeoutError).toBeInstanceOf(TripoModuleError)
    expect((timeoutError as TripoModuleError).code).toBe('tripo_upstream_unavailable')
    expect((timeoutError as TripoModuleError).message).toBe('Presigned upload timed out')
    expect((timeoutError as TripoModuleError).details).toMatchObject({ attempts: 1 })
    expect(putTimeoutFetch).toHaveBeenCalledTimes(1)
  })

  it('recognizes Tripo errors and normalizes non-module errors', () => {
    const error = new TripoModuleError({ code: 'tripo_invalid_request', message: 'bad' })
    expect(isTripoModuleError(error)).toBe(true)
    expect(isTripoModuleError(new Error('plain'))).toBe(false)
    expect(toTripoErrorData(new Error('plain failure'), ['beta-secret'])).toEqual({
      code: 'tripo_upstream_unavailable',
      message: 'plain failure',
      retryable: true,
    })
    expect(toTripoErrorData('plain string value')).toEqual({
      code: 'tripo_upstream_unavailable',
      message: 'plain string value',
      retryable: true,
    })
  })
})
