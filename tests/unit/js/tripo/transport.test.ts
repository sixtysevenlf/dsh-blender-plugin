import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TRIPO_TRANSPORT_DEFAULTS,
  TripoTransport,
  createTripoTransport,
  resolveTripoRetryConfig,
} from '../../../../runtime/tripo/transport.js'
import { TripoModuleError, isRetryableTripoCode } from '../../../../runtime/tripo/errors.js'
import type { TripoRetryConfig } from '../../../../runtime/tripo/transport.js'

const KEY = 'ov-test-secret-key-123456'

type FetchMock = ReturnType<typeof vi.fn>
type ResolvedTransport = TripoTransport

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
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  random?: () => number
  retry?: TripoRetryConfig
  signal?: AbortSignal
}): ResolvedTransport {
  return createTripoTransport({
    region: 'ov',
    apiKey: KEY,
    fetch: options.fetch as unknown as typeof fetch,
    sleep: options.sleep ?? (async () => {}),
    now: options.now,
    random: options.random ?? (() => 0.5),
    retry: options.retry,
    signal: options.signal,
  })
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

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Tripo transport configuration and security routing', () => {
  it('uses documented defaults and rejects non-positive retry configuration', () => {
    expect(TRIPO_TRANSPORT_DEFAULTS).toEqual({
      requestTimeoutMs: 30000,
      fileTimeoutMs: 300000,
      maxAttempts: 3,
      retryBaseMs: 250,
      retryFactor: 2,
      retryMaxDelayMs: 2000,
      retryAfterMaxMs: 5000,
    })
    expect(resolveTripoRetryConfig()).toEqual(TRIPO_TRANSPORT_DEFAULTS)
    const fetchMock = vi.fn()
    for (const [field, value] of [
      ['requestTimeoutMs', 0],
      ['requestTimeoutMs', -1],
      ['requestTimeoutMs', Number.NaN],
      ['requestTimeoutMs', Number.POSITIVE_INFINITY],
      ['fileTimeoutMs', 0],
      ['maxAttempts', 0],
      ['maxAttempts', 1.5],
      ['retryBaseMs', 0],
      ['retryFactor', 0],
      ['retryMaxDelayMs', 0],
      ['retryAfterMaxMs', 0],
    ] as Array<[keyof TripoRetryConfig, number]>) {
      let error: unknown
      try {
        createTripoTransport({
          region: 'ov',
          apiKey: KEY,
          fetch: fetchMock as unknown as typeof fetch,
          retry: { [field]: value },
        })
      } catch (caught) {
        error = caught
      }
      expect(error).toBeInstanceOf(TripoModuleError)
      expect((error as TripoModuleError).code).toBe('tripo_invalid_configuration')
      expect((error as TripoModuleError).details).toMatchObject({ field })
    }
    const overridden = createTripoTransport({
      region: 'ov',
      apiKey: KEY,
      fetch: fetchMock as unknown as typeof fetch,
      retry: { requestTimeoutMs: 123, fileTimeoutMs: 456, maxAttempts: 2 },
    })
    expect(overridden.retry).toMatchObject({
      requestTimeoutMs: 123,
      fileTimeoutMs: 456,
      maxAttempts: 2,
      retryBaseMs: 250,
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects unregistered regions and escaping paths with zero HTTP', async () => {
    const fetchMock = vi.fn()
    let regionError: unknown
    try {
      createTripoTransport({
        region: 'cn',
        apiKey: KEY,
        fetch: fetchMock as unknown as typeof fetch,
      })
    } catch (caught) {
      regionError = caught
    }
    expect(regionError).toBeInstanceOf(TripoModuleError)
    expect((regionError as TripoModuleError).code).toBe('tripo_region_unavailable')
    expect(fetchMock).not.toHaveBeenCalled()

    const transport = makeTransport({ fetch: fetchMock })
    for (const path of [
      'https://evil.example/v3/account/balance',
      '//evil.example/x',
      '/../admin',
      'account/balance',
      '/account/balance?x=1',
    ]) {
      const error = await rejectError(
        transport.requestJson({
          method: 'GET',
          path,
          safetyClass: 'safe-read',
        }),
      )
      expect(error.code).toBe('tripo_invalid_configuration')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends Bearer only to the Tripo API, keeps multipart boundary intact and never sends it to presigned storage', async () => {
    const fetchMock = vi.fn(async (url: string, _init: Record<string, unknown>) => {
      if (url.startsWith('https://openapi.tripo3d.ai/')) {
        if (String(url).includes('files')) {
          return jsonResponse({ code: 0, status: 'success', data: { file_token: 'file_uploaded' } })
        }
        return jsonResponse({ code: 0, status: 'success', data: { balance: 1 } })
      }
      return textResponse('', 200)
    })
    const transport = makeTransport({ fetch: fetchMock })
    const balance = await transport.requestJson<{ balance: number }>({
      method: 'GET',
      path: '/account/balance',
      query: { unused: undefined, region: 'ov', page: 2 },
      safetyClass: 'safe-read',
    })
    expect(balance).toEqual({ balance: 1 })
    const balanceCall = capturedCall(fetchMock, 0)
    expect(balanceCall.url).toBe('https://openapi.tripo3d.ai/v3/account/balance?region=ov&page=2')
    expect(balanceCall.init.method).toBe('GET')
    expect(balanceCall.init.redirect).toBe('manual')
    expect((balanceCall.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`)

    const form = new FormData()
    form.set('file', new Blob([new Uint8Array([1, 2, 3])]), 'a.png')
    const uploaded = await transport.requestJson<{ file_token: string }>({
      method: 'POST',
      path: '/files',
      body: form,
      headers: { 'Content-Type': 'multipart/form-data', Authorization: 'Bearer attacker' },
      safetyClass: 'token-upload',
    })
    expect(uploaded.file_token).toBe('file_uploaded')
    const filesCall = capturedCall(fetchMock, 1)
    expect(filesCall.url).toBe('https://openapi.tripo3d.ai/v3/files')
    expect(filesCall.init.body).toBe(form)
    const filesHeaders = filesCall.init.headers as Record<string, string>
    expect(filesHeaders.Authorization).toBe(`Bearer ${KEY}`)
    expect(Object.keys(filesHeaders).some((key) => key.toLowerCase() === 'content-type')).toBe(
      false,
    )

    await transport.putObject('https://storage.example/upload?sig=abc', new Uint8Array([9, 8]))
    const putCall = capturedCall(fetchMock, 2)
    expect(putCall.url).toBe('https://storage.example/upload?sig=abc')
    expect(putCall.init.method).toBe('PUT')
    const putHeaders = putCall.init.headers as Record<string, string>
    expect(putHeaders.Authorization).toBeUndefined()
    expect(JSON.stringify(putHeaders)).not.toContain('Bearer')
    expect(JSON.stringify(putHeaders)).not.toContain(KEY)
    expect(putHeaders['Content-Type']).toBe('application/octet-stream')
  })

  it('serializes JSON bodies and exposes a streaming response handle with file timeout class', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: Record<string, unknown>) => {
      return new Response('data: {"type":"progress"}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'x-request-id': 'req_stream' },
      })
    })
    const transport = makeTransport({ fetch: fetchMock })
    const handle = await transport.requestStream({
      method: 'POST',
      path: `/mesh/segment-mask/sessions/${'550e8400-e29b-41d4-a716-446655440000'}/messages`,
      body: { content: 'split body', stream: true },
      safetyClass: 'billable-submit',
    })
    const call = capturedCall(fetchMock, 0)
    expect(call.url).toBe(
      'https://openapi.tripo3d.ai/v3/mesh/segment-mask/sessions/550e8400-e29b-41d4-a716-446655440000/messages',
    )
    expect(call.init.body).toBe(JSON.stringify({ content: 'split body', stream: true }))
    expect((call.init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
    expect((call.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`)
    expect(handle.requestId).toBe('req_stream')
    expect(await handle.response.text()).toContain('progress')
    handle.close()
  })
})

describe('Tripo transport retry, backoff and timeouts', () => {
  it('computes bounded exponential backoff with ±20% jitter and cap', async () => {
    const fetchMock = vi.fn(async () => {
      return jsonResponse(
        { code: 1008, status: 'error', message: 'Service temporarily unavailable' },
        503,
      )
    })
    const delays: number[] = []
    const transport = makeTransport({
      fetch: fetchMock,
      sleep: async (ms) => {
        delays.push(ms)
      },
      random: () => 0.5,
    })
    const error = await rejectError(
      transport.requestJson({
        method: 'GET',
        path: '/account/usage/history',
        safetyClass: 'safe-read',
      }),
    )
    expect(error.code).toBe('tripo_upstream_unavailable')
    expect(error.retryable).toBe(true)
    expect(error.details).toMatchObject({ attempts: 3, httpStatus: 503 })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(delays).toEqual([250, 500])

    const lowDelays: number[] = []
    const lowFetch = vi.fn(async () => {
      return jsonResponse(
        { code: 1008, status: 'error', message: 'Service temporarily unavailable' },
        503,
      )
    })
    await rejectError(
      makeTransport({
        fetch: lowFetch,
        sleep: async (ms) => {
          lowDelays.push(ms)
        },
        random: () => 0,
        retry: { maxAttempts: 3 },
      }).requestJson({ method: 'GET', path: '/account/balance', safetyClass: 'safe-read' }),
    )
    expect(lowDelays).toEqual([200, 400])

    const highDelays: number[] = []
    const highFetch = vi.fn(async () => {
      return jsonResponse(
        { code: 1008, status: 'error', message: 'Service temporarily unavailable' },
        503,
      )
    })
    const highTransport = makeTransport({
      fetch: highFetch,
      sleep: async (ms) => {
        highDelays.push(ms)
      },
      random: () => 1,
      retry: { maxAttempts: 5 },
    })
    const highError = await rejectError(
      highTransport.requestJson({
        method: 'GET',
        path: '/account/balance',
        safetyClass: 'safe-read',
      }),
    )
    expect(highError.details).toMatchObject({ attempts: 5 })
    expect(highFetch).toHaveBeenCalledTimes(5)
    // base 250,500,1000,2000 * 1.2, then clamped to retryMaxDelayMs=2000
    expect(highDelays).toEqual([300, 600, 1200, 2000])

    const customDelays: number[] = []
    const customFetch = vi.fn(async () => {
      return jsonResponse(
        { code: 1008, status: 'error', message: 'Service temporarily unavailable' },
        503,
      )
    })
    await rejectError(
      makeTransport({
        fetch: customFetch,
        sleep: async (ms) => {
          customDelays.push(ms)
        },
        random: () => 1,
        retry: { maxAttempts: 4, retryMaxDelayMs: 1000 },
      }).requestJson({ method: 'GET', path: '/account/balance', safetyClass: 'safe-read' }),
    )
    expect(customDelays).toEqual([300, 600, 1000])
    expect(customFetch).toHaveBeenCalledTimes(4)
  })

  it('retries safe-read network errors, 429 and 503 within the shared budget and maps exhausted codes', async () => {
    const networkDelays: number[] = []
    const networkFetch = vi.fn(async () => {
      throw new Error('socket hang up')
    })
    const networkError = await rejectError(
      makeTransport({
        fetch: networkFetch,
        sleep: async (ms) => {
          networkDelays.push(ms)
        },
      }).requestJson({ method: 'GET', path: '/account/balance', safetyClass: 'safe-read' }),
    )
    expect(networkError.code).toBe('tripo_upstream_unavailable')
    expect(networkError.retryable).toBe(true)
    expect(networkError.details).toMatchObject({ attempts: 3 })
    expect(networkFetch).toHaveBeenCalledTimes(3)
    expect(networkDelays).toEqual([250, 500])

    for (const [status, body, expectedCode] of [
      [429, { code: 1007, message: 'Rate limit exceeded' }, 'tripo_rate_limited'],
      [
        503,
        { code: 1008, message: 'Service temporarily unavailable' },
        'tripo_upstream_unavailable',
      ],
    ] as Array<[number, Record<string, unknown>, string]>) {
      const fetchMock = vi.fn(async () => jsonResponse(body, status))
      const sleep = vi.fn(async () => {})
      const error = await rejectError(
        makeTransport({ fetch: fetchMock, sleep }).requestJson({
          method: 'GET',
          path: '/tasks/550e8400-e29b-41d4-a716-446655440000',
          safetyClass: 'safe-read',
        }),
      )
      expect(error.code).toBe(expectedCode)
      expect(error.retryable).toBe(true)
      expect(isRetryableTripoCode(error.code)).toBe(true)
      expect(error.details).toMatchObject({ attempts: 3 })
      expect(fetchMock).toHaveBeenCalledTimes(3)
      expect(sleep).toHaveBeenCalledTimes(2)
      expect(sleep).toHaveBeenNthCalledWith(1, 250, undefined)
      expect(sleep).toHaveBeenNthCalledWith(2, 500, undefined)

      const tokenFetch = vi.fn(async () => jsonResponse(body, status))
      const tokenSleep = vi.fn(async () => {})
      const tokenError = await rejectError(
        makeTransport({ fetch: tokenFetch, sleep: tokenSleep }).requestJson({
          method: 'POST',
          path: '/files/presign',
          body: { file_name: 'a.glb', file_type: 'glb', file_size: 1024 },
          safetyClass: 'token-upload',
        }),
      )
      expect(tokenError.code).toBe(expectedCode)
      expect(tokenError.retryable).toBe(true)
      expect(tokenError.details).toMatchObject({ attempts: 3 })
      expect(tokenFetch).toHaveBeenCalledTimes(3)
      expect(tokenSleep).toHaveBeenCalledTimes(2)
    }
  })

  it('honors Retry-After seconds and HTTP-date, and refuses to resend past the cap', async () => {
    const timeouts: number[] = []
    let call = 0
    const fetchMock = vi.fn(async () => {
      call += 1
      if (call === 1) {
        return jsonResponse({ code: 1007, message: 'Rate limit exceeded' }, 429, {
          'Retry-After': '2',
        })
      }
      return jsonResponse({ code: 0, status: 'success', data: { ok: true } })
    })
    const result = await makeTransport({
      fetch: fetchMock,
      sleep: async (ms) => {
        timeouts.push(ms)
      },
      random: () => 0.5,
    }).requestJson({ method: 'GET', path: '/tasks/x', safetyClass: 'safe-read' })
    expect(result).toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(timeouts).toEqual([2000])

    const now = Date.UTC(2026, 0, 1, 0, 0, 0)
    const dateDelays: number[] = []
    let dateCall = 0
    const dateFetch = vi.fn(async () => {
      dateCall += 1
      if (dateCall === 1) {
        return jsonResponse({ code: 1008, message: 'Service temporarily unavailable' }, 503, {
          'Retry-After': new Date(now + 3000).toUTCString(),
        })
      }
      return jsonResponse({ code: 0, status: 'success', data: { ok: true } })
    })
    await makeTransport({
      fetch: dateFetch,
      now: () => now,
      sleep: async (ms) => {
        dateDelays.push(ms)
      },
    }).requestJson({ method: 'GET', path: '/account/balance', safetyClass: 'safe-read' })
    expect(dateDelays).toEqual([3000])

    for (const [status, body, expectedCode] of [
      [429, { code: 1007, message: 'Rate limit exceeded' }, 'tripo_rate_limited'],
      [
        503,
        { code: 1008, message: 'Service temporarily unavailable' },
        'tripo_upstream_unavailable',
      ],
    ] as Array<[number, Record<string, unknown>, string]>) {
      const overFetch = vi.fn(async () => jsonResponse(body, status, { 'Retry-After': '6' }))
      const overSleep = vi.fn(async () => {})
      const error = await rejectError(
        makeTransport({ fetch: overFetch, sleep: overSleep }).requestJson({
          method: 'GET',
          path: '/account/balance',
          safetyClass: 'safe-read',
        }),
      )
      expect(error.code).toBe(expectedCode)
      expect(error.retryable).toBe(true)
      expect(error.details).toMatchObject({ retryAfterMs: 6000, attempts: 1 })
      expect(overFetch).toHaveBeenCalledTimes(1)
      expect(overSleep).not.toHaveBeenCalled()
    }

    for (const retryAfter of ['not-a-date', new Date(now - 5000).toUTCString(), '0', '0.1']) {
      const delays: number[] = []
      let retryCall = 0
      const retryFetch = vi.fn(async () => {
        retryCall += 1
        if (retryCall === 1) {
          return jsonResponse({ code: 1007, message: 'Rate limit exceeded' }, 429, {
            'Retry-After': retryAfter,
          })
        }
        return jsonResponse({ code: 0, status: 'success', data: { ok: true } })
      })
      await makeTransport({
        fetch: retryFetch,
        now: () => now,
        sleep: async (ms) => {
          delays.push(ms)
        },
        random: () => 0.5,
      }).requestJson({ method: 'GET', path: '/account/balance', safetyClass: 'safe-read' })
      expect(delays).toEqual([250])
    }
  })

  it('applies exact 30000ms request and 300000ms file timeouts by default', async () => {
    vi.useFakeTimers()
    const hangingFetch = vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        if (init?.signal?.aborted) onAbort()
        else init?.signal?.addEventListener('abort', onAbort, { once: true })
      })
    })
    const transport = makeTransport({ fetch: hangingFetch, retry: { maxAttempts: 1 } })
    const requestPromise = transport.requestJson({
      method: 'GET',
      path: '/account/balance',
      safetyClass: 'safe-read',
    })
    const requestError = requestPromise.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(29999)
    let requestSettled = false
    void requestPromise.then(
      () => {
        requestSettled = true
      },
      () => {
        requestSettled = true
      },
    )
    await Promise.resolve()
    expect(requestSettled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    const timeoutError = await requestError
    expect(timeoutError).toBeInstanceOf(TripoModuleError)
    expect((timeoutError as TripoModuleError).code).toBe('tripo_upstream_unavailable')
    expect((timeoutError as TripoModuleError).details).toMatchObject({ attempts: 1 })
    expect(hangingFetch).toHaveBeenCalledTimes(1)

    hangingFetch.mockClear()
    const maskPromise = transport.requestStream({
      method: 'POST',
      path: `/mesh/segment-mask/sessions/${'550e8400-e29b-41d4-a716-446655440000'}/messages`,
      body: { content: 'hi', stream: true },
      safetyClass: 'billable-submit',
    })
    const maskError = maskPromise.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(299999)
    let maskSettled = false
    void maskPromise.then(
      () => {
        maskSettled = true
      },
      () => {
        maskSettled = true
      },
    )
    await Promise.resolve()
    expect(maskSettled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    const maskTimeout = await maskError
    expect(maskTimeout).toBeInstanceOf(TripoModuleError)
    expect((maskTimeout as TripoModuleError).code).toBe('tripo_submission_uncertain')
    expect(hangingFetch).toHaveBeenCalledTimes(1)
  })

  it('uses request timeout 30s and file timeout 5m defaults with positive overrides', async () => {
    vi.useFakeTimers()
    let fetchCall = 0
    const hangingFetch = vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      fetchCall += 1
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        if (init?.signal?.aborted) onAbort()
        else init?.signal?.addEventListener('abort', onAbort, { once: true })
      })
    })
    const transport = makeTransport({
      fetch: hangingFetch,
      retry: { maxAttempts: 1, requestTimeoutMs: 100, fileTimeoutMs: 200 },
    })
    const requestPromise = transport.requestJson({
      method: 'GET',
      path: '/account/balance',
      safetyClass: 'safe-read',
    })
    const requestError = requestPromise.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(99)
    expect(fetchCall).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    const err = await requestError
    expect(err).toBeInstanceOf(TripoModuleError)
    expect((err as TripoModuleError).code).toBe('tripo_upstream_unavailable')
    expect(hangingFetch).toHaveBeenCalledTimes(1)

    fetchCall = 0
    const fileTransport = makeTransport({
      fetch: hangingFetch,
      retry: { maxAttempts: 1, requestTimeoutMs: 100, fileTimeoutMs: 200 },
    })
    const filePromise = fileTransport.requestJson({
      method: 'POST',
      path: '/files',
      body: new FormData(),
      safetyClass: 'token-upload',
    })
    const fileError = filePromise.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(199)
    expect(fetchCall).toBe(1)
    let settled = false
    void filePromise.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    await Promise.resolve()
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    const timeoutError = await fileError
    expect(timeoutError).toBeInstanceOf(TripoModuleError)
    expect((timeoutError as TripoModuleError).code).toBe('tripo_upstream_unavailable')
    expect((timeoutError as TripoModuleError).details).toMatchObject({ attempts: 1 })

    // Mask-style billable-submit stream send uses fileTimeoutMs (200), not requestTimeoutMs (100).
    fetchCall = 0
    hangingFetch.mockClear()
    const maskTransport = makeTransport({
      fetch: hangingFetch,
      retry: { maxAttempts: 1, requestTimeoutMs: 100, fileTimeoutMs: 200 },
    })
    const maskPromise = maskTransport.requestStream({
      method: 'POST',
      path: `/mesh/segment-mask/sessions/${'550e8400-e29b-41d4-a716-446655440000'}/messages`,
      body: { content: 'hi', stream: true },
      safetyClass: 'billable-submit',
    })
    const maskError = maskPromise.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(150)
    let maskSettled = false
    void maskPromise.then(
      () => {
        maskSettled = true
      },
      () => {
        maskSettled = true
      },
    )
    await Promise.resolve()
    expect(maskSettled).toBe(false)
    await vi.advanceTimersByTimeAsync(50)
    const maskTimeout = await maskError
    expect(maskTimeout).toBeInstanceOf(TripoModuleError)
    expect((maskTimeout as TripoModuleError).code).toBe('tripo_submission_uncertain')
    expect(hangingFetch).toHaveBeenCalledTimes(1)
  })

  it('respects per-call timeout override validation', async () => {
    const fetchMock = vi.fn()
    const transport = makeTransport({ fetch: fetchMock })
    const error = await rejectError(
      transport.requestJson({
        method: 'GET',
        path: '/account/balance',
        safetyClass: 'safe-read',
        timeoutMs: 0,
      }),
    )
    expect(error.code).toBe('tripo_invalid_configuration')
    expect(error.details).toMatchObject({ field: 'timeoutMs' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('Tripo transport billable-submit, response decoding and redaction', () => {
  it('never replays billable-submit timeout/network/5xx and preserves structured details', async () => {
    for (const [label, fakeFetch] of [
      [
        'network',
        vi.fn(async () => {
          throw new Error('connection reset')
        }),
      ],
      [
        '5xx',
        vi.fn(async () =>
          jsonResponse(
            {
              code: 1000,
              status: 'error',
              message: `server failed Bearer leaked-token key=${KEY}`,
              request_id: 'req_500',
              suggestion: 'retry later',
              data: {
                status: 'failed',
                progress: 40,
                credits_consumed: 30,
                cost_amount: '0.30',
                currency: 'USD',
              },
            },
            500,
            { 'x-request-id': 'req_header', 'x-secret-header': 'header-secret' },
          ),
        ),
      ],
    ] as Array<[string, FetchMock]>) {
      const sleep = vi.fn(async () => {})
      const transport = makeTransport({ fetch: fakeFetch, sleep })
      const error = await rejectError(
        transport.requestJson({
          method: 'POST',
          path: '/generation/text-to-model',
          body: { prompt: 'cat', model: 'v3.5-20261108' },
          safetyClass: 'billable-submit',
        }),
      )
      expect(error.code, label).toBe('tripo_submission_uncertain')
      expect(error.retryable).toBe(false)
      expect(error.safetyClass).toBe('billable-submit')
      expect(error.details).toMatchObject({ attempts: 1 })
      expect(fakeFetch).toHaveBeenCalledTimes(1)
      expect(sleep).not.toHaveBeenCalled()
      if (label === '5xx') {
        expect(error.requestId).toBe('req_500')
        expect(error.upstreamCode).toBe(1000)
        expect(error.details).toMatchObject({
          progress: 40,
          creditsConsumed: 30,
          costAmount: '0.30',
          currency: 'USD',
          suggestion: 'retry later',
          httpStatus: 500,
        })
        expect(error.rawRemoteStatus).toBe('failed')
        expect(error.message).not.toContain(KEY)
        expect(error.message).not.toContain('leaked-token')
        expect(JSON.stringify(error.details)).not.toContain('header-secret')
        expect(error.message).not.toContain('header-secret')
      }
    }
  })

  it('retries billable-submit only on explicit unaccepted 429 codes and stops at the budget', async () => {
    const delays: number[] = []
    const fetchMock = vi.fn(async () => {
      if (fetchMock.mock.calls.length === 1) {
        return jsonResponse({ code: 1007, message: 'Rate limit exceeded' }, 429)
      }
      if (fetchMock.mock.calls.length === 2) {
        return jsonResponse(
          { code: 2000, message: 'You have exceeded the limit of generation' },
          429,
        )
      }
      return jsonResponse({ code: 0, status: 'success', data: { task_id: 't1' } })
    })
    const transport = makeTransport({
      fetch: fetchMock,
      sleep: async (ms) => {
        delays.push(ms)
      },
    })
    const result = await transport.requestJson({
      method: 'POST',
      path: '/generation/text-to-model',
      body: { prompt: 'cat', model: 'v3.5-20261108' },
      safetyClass: 'billable-submit',
    })
    expect(result).toEqual({ task_id: 't1' })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(delays).toEqual([250, 500])

    const exhaustedFetch = vi.fn(async () =>
      jsonResponse({ code: 1007, message: 'Rate limit exceeded' }, 429),
    )
    const exhaustedSleep = vi.fn(async () => {})
    const exhausted = await rejectError(
      makeTransport({ fetch: exhaustedFetch, sleep: exhaustedSleep }).requestJson({
        method: 'POST',
        path: '/generation/text-to-model',
        safetyClass: 'billable-submit',
      }),
    )
    expect(exhausted.code).toBe('tripo_rate_limited')
    expect(exhausted.retryable).toBe(true)
    expect(exhausted.details).toMatchObject({ attempts: 3, httpStatus: 429 })
    expect(exhaustedFetch).toHaveBeenCalledTimes(3)
    expect(exhaustedSleep).toHaveBeenCalledTimes(2)

    // Explicit 429 with Retry-After above the cap is not resent.
    const capFetch = vi.fn(async () =>
      jsonResponse({ code: 1007, message: 'Rate limit exceeded' }, 429, { 'Retry-After': '6' }),
    )
    const capSleep = vi.fn(async () => {})
    const capError = await rejectError(
      makeTransport({ fetch: capFetch, sleep: capSleep }).requestJson({
        method: 'POST',
        path: '/generation/text-to-model',
        safetyClass: 'billable-submit',
      }),
    )
    expect(capError.code).toBe('tripo_rate_limited')
    expect(capError.retryable).toBe(true)
    expect(capError.details).toMatchObject({ retryAfterMs: 6000, attempts: 1 })
    expect(capFetch).toHaveBeenCalledTimes(1)
    expect(capSleep).not.toHaveBeenCalled()

    // A 429 without an explicit unaccepted code is not replayed automatically.
    const implicitFetch = vi.fn(async () => jsonResponse({ code: 9999, message: 'busy' }, 429))
    const implicitSleep = vi.fn(async () => {})
    const implicit = await rejectError(
      makeTransport({ fetch: implicitFetch, sleep: implicitSleep }).requestJson({
        method: 'POST',
        path: '/generation/text-to-model',
        safetyClass: 'billable-submit',
      }),
    )
    expect(implicit.code).toBe('tripo_rate_limited')
    expect(implicit.retryable).toBe(true)
    expect(implicit.details).toMatchObject({ attempts: 1 })
    expect(implicitFetch).toHaveBeenCalledTimes(1)
    expect(implicitSleep).not.toHaveBeenCalled()

    // 4xx business rejection is a definite failure and never replayed.
    const invalidFetch = vi.fn(async () =>
      jsonResponse(
        { code: 1004, status: 'error', message: 'bad prompt', request_id: 'req_bad' },
        400,
      ),
    )
    const invalid = await rejectError(
      makeTransport({ fetch: invalidFetch }).requestJson({
        method: 'POST',
        path: '/generation/text-to-model',
        safetyClass: 'billable-submit',
      }),
    )
    expect(invalid.code).toBe('tripo_invalid_request')
    expect(invalid.retryable).toBe(false)
    expect(invalid.requestId).toBe('req_bad')
    expect(invalid.upstreamCode).toBe(1004)
    expect(invalid.details).toMatchObject({ attempts: 1, httpStatus: 400 })
    expect(invalidFetch).toHaveBeenCalledTimes(1)
  })

  it('decodes success envelopes and normalizes official error codes with redaction', async () => {
    const okFetch = vi.fn(async () =>
      jsonResponse({ code: 0, status: 'success', data: { balance: 12.5, currency: 'USD' } }),
    )
    expect(
      await makeTransport({ fetch: okFetch }).requestJson({
        method: 'GET',
        path: '/account/balance',
        safetyClass: 'safe-read',
      }),
    ).toEqual({ balance: 12.5, currency: 'USD' })

    const errorFetch = vi.fn(async () =>
      jsonResponse(
        {
          code: 1004,
          status: 'error',
          message: `bad Bearer abc.def key=${KEY} sk-secret-value`,
          suggestion: 'fix it',
          request_id: 'req_body',
          data: {
            status: 'failed',
            progress: 50,
            credits_consumed: 12.5,
            cost_amount: '0.125',
            currency: 'USD',
          },
        },
        400,
        { 'x-request-id': 'req_header', 'x-secret-header': 'header-secret' },
      ),
    )
    const error = await rejectError(
      makeTransport({ fetch: errorFetch }).requestJson({
        method: 'GET',
        path: '/tasks/550e8400-e29b-41d4-a716-446655440000',
        safetyClass: 'safe-read',
      }),
    )
    expect(error.code).toBe('tripo_invalid_request')
    expect(error.retryable).toBe(false)
    expect(error.requestId).toBe('req_body')
    expect(error.upstreamCode).toBe(1004)
    expect(error.rawRemoteStatus).toBe('failed')
    expect(error.safetyClass).toBe('safe-read')
    expect(error.httpStatus).toBe(400)
    expect(error.details).toMatchObject({
      progress: 50,
      creditsConsumed: 12.5,
      costAmount: '0.125',
      currency: 'USD',
      suggestion: 'fix it',
      attempts: 1,
      httpStatus: 400,
    })
    expect(error.message).not.toContain(KEY)
    expect(error.message).not.toContain('abc.def')
    expect(error.message).not.toContain('sk-secret-value')
    expect(JSON.stringify(error.details)).not.toContain(KEY)
    expect(JSON.stringify(error.details)).not.toContain('header-secret')
    expect(JSON.stringify(error)).not.toContain('header-secret')
    expect(errorFetch).toHaveBeenCalledTimes(1)

    const mappings: Array<[number, Record<string, unknown>, string, boolean]> = [
      [401, { code: 2, message: 'Authentication required' }, 'tripo_auth_invalid', false],
      [403, { code: 2010, message: 'Insufficient balance' }, 'tripo_insufficient_balance', false],
      [
        400,
        { code: 2006, message: 'Task output files have expired' },
        'tripo_output_expired',
        false,
      ],
      [404, { code: 2001, message: 'The task is not found' }, 'tripo_task_not_found', false],
      [400, { code: 2015, message: 'deprecated' }, 'tripo_model_unsupported', false],
      [
        200,
        { code: 2010, status: 'error', message: 'Insufficient balance' },
        'tripo_insufficient_balance',
        false,
      ],
    ]
    for (const [status, body, expectedCode, retryable] of mappings) {
      const mappingFetch = vi.fn(async () =>
        jsonResponse(body, status, { 'x-request-id': 'req_header_only' }),
      )
      const mappingTransport = makeTransport({ fetch: mappingFetch, retry: { maxAttempts: 1 } })
      const mappingError = await rejectError(
        mappingTransport.requestJson({
          method: 'GET',
          path: '/account/balance',
          safetyClass: 'safe-read',
        }),
      )
      expect(mappingError.code).toBe(expectedCode)
      expect(mappingError.retryable).toBe(retryable)
      expect(mappingError.requestId).toBe('req_header_only')
      expect(mappingFetch).toHaveBeenCalledTimes(1)
    }
  })

  it('treats malformed 2xx as uncertain for submit and retryable upstream failure for safe reads', async () => {
    const safeFetch = vi.fn(async () => textResponse('not-json', 200))
    const safeError = await rejectError(
      makeTransport({ fetch: safeFetch, sleep: async () => {} }).requestJson({
        method: 'GET',
        path: '/account/balance',
        safetyClass: 'safe-read',
      }),
    )
    expect(safeError.code).toBe('tripo_upstream_unavailable')
    expect(safeError.retryable).toBe(true)
    expect(safeError.details).toMatchObject({ attempts: 3 })
    expect(safeFetch).toHaveBeenCalledTimes(3)

    const submitFetch = vi.fn(async () => jsonResponse({ code: 0, status: 'success' }, 200))
    const submitError = await rejectError(
      makeTransport({ fetch: submitFetch }).requestJson({
        method: 'POST',
        path: '/generation/text-to-model',
        safetyClass: 'billable-submit',
      }),
    )
    expect(submitError.code).toBe('tripo_submission_uncertain')
    expect(submitError.retryable).toBe(false)
    expect(submitError.details).toMatchObject({ attempts: 1 })
    expect(submitFetch).toHaveBeenCalledTimes(1)
  })

  it('retries presigned PUT transient failures without Authorization and preserves 403 status', async () => {
    let putCalls = 0
    const delays: number[] = []
    const fetchMock = vi.fn(async (_url: string, _init: Record<string, unknown>) => {
      putCalls += 1
      if (putCalls === 1) return textResponse('slow down', 503)
      return textResponse('', 200)
    })
    const transport = makeTransport({
      fetch: fetchMock,
      sleep: async (ms) => {
        delays.push(ms)
      },
    })
    await transport.putObject('https://storage.example/put', new Blob(['abc']))
    expect(putCalls).toBe(2)
    expect(delays).toEqual([250])
    const firstInit = capturedCall(fetchMock, 0).init
    expect((firstInit.headers as Record<string, string>).Authorization).toBeUndefined()

    const forbiddenFetch = vi.fn(async () => textResponse('expired', 403))
    const forbidden = await rejectError(
      makeTransport({ fetch: forbiddenFetch, retry: { maxAttempts: 1 } }).putObject(
        'https://storage.example/put?signature=secret-url-signature',
        new Uint8Array([1]),
      ),
    )
    expect(forbidden.httpStatus).toBe(403)
    expect(forbidden.message).not.toContain('secret-url-signature')
    expect(JSON.stringify(forbidden.details)).not.toContain('secret-url-signature')
    expect(forbidden.retryable).toBe(false)
  })
})
