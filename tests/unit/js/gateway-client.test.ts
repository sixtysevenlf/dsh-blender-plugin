import { describe, expect, it } from 'vitest'
import { ABORT_HINT, HOLDER } from '../../../src/constants.js'
import { EXEC_CTX } from '../../../src/host/exec-context.js'
import { createGatewayClient, type GatewayClient } from '../../../src/gateway-client/index.js'

function clientWith(doFetch: typeof fetch): GatewayClient {
  return createGatewayClient({ baseUrl: 'http://gateway.test', fetch: doFetch })
}

function jsonResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'application/json' } })
}

describe('gateway-client JSON', () => {
  it('decodes a 2xx JSON body', async () => {
    const client = clientWith(async () => jsonResponse('{"ok":true,"value":7}'))
    const result = await client.requestJson<{ ok: boolean; value: number }>({
      method: 'GET',
      path: '/x',
    })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.value).toBe(7)
  })

  it('turns non-2xx into a Failure with the registered code', async () => {
    const client = clientWith(async () =>
      jsonResponse('{"error":"leased","hint":"写通道被占用"}', 409),
    )
    const result = await client.requestJson({ method: 'POST', path: '/lease', body: {} })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failure.code).toBe('leased')
      expect(result.failure.http).toBe(409)
      expect(String(result.failure.hint)).toContain('写通道')
    }
  })

  it('turns an empty body into a Failure', async () => {
    const client = clientWith(async () => new Response('', { status: 200 }))
    const result = await client.requestJson({ method: 'GET', path: '/x' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(String(result.failure.root_cause)).toContain('空响应体')
  })

  it('turns a malformed body into a Failure', async () => {
    const client = clientWith(async () => new Response('not-json', { status: 200 }))
    const result = await client.requestJson({ method: 'GET', path: '/x' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(String(result.failure.root_cause)).toContain('无法解析')
  })

  it('sends caller headers and the lease holder on every POST', async () => {
    let headers: Record<string, string> = {}
    let body = ''
    const client = clientWith(async (_input, init) => {
      headers = init?.headers as Record<string, string>
      body = String(init?.body ?? '')
      return jsonResponse('{"ok":true}')
    })
    const caller = {
      hostId: 'host-a',
      dshSessionId: 'dsh-1',
      agentId: 'agent-main',
      role: 'main' as const,
    }
    const result = await EXEC_CTX.run({ caller }, () =>
      client.requestJson({ method: 'POST', path: '/status', body: { op: 'status' } }),
    )
    expect(result.ok).toBe(true)
    expect(headers['x-dsh-host-id']).toBe('host-a')
    expect(headers['x-dsh-agent-role']).toBe('main')
    expect(headers['content-type']).toBe('application/json')
    expect(JSON.parse(body)).toMatchObject({ op: 'status', holder: HOLDER })
  })

  it('rethrows caller abort instead of reporting a Gateway failure', async () => {
    const client = clientWith(
      ((_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          )
        })) as typeof fetch,
    )
    const controller = new AbortController()
    const pending = client.requestJson({ method: 'GET', path: '/slow' }, controller.signal)
    controller.abort()
    await expect(pending).rejects.toThrow(ABORT_HINT)
  })

  it('reports a request timeout as a Failure', async () => {
    const client = clientWith(
      ((_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          )
        })) as typeof fetch,
    )
    const result = await client.requestJson({ method: 'GET', path: '/slow', timeoutMs: 5 })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(String(result.failure.root_cause)).toContain('超时')
  })
})

describe('gateway-client NDJSON and bytes', () => {
  it('emits non-heartbeat NDJSON events and reports success', async () => {
    const client = clientWith(
      async () => new Response('{"heartbeat":true}\n{"event":1}\n{"done":true}\n', { status: 200 }),
    )
    const events: unknown[] = []
    const result = await client.requestNdjson(
      { method: 'POST', path: '/stream', body: {} },
      (event) => events.push(event),
    )
    expect(result).toEqual({ ok: true, value: undefined })
    expect(events).toEqual([{ event: 1 }, { done: true }])
  })

  it('returns a Failure for malformed NDJSON instead of throwing', async () => {
    const client = clientWith(async () => new Response('{"event":1}\nnot-json\n', { status: 200 }))
    const result = await client.requestNdjson(
      { method: 'POST', path: '/stream', body: {} },
      () => {},
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failure.code).toBe('backend_error')
      expect(result.failure.stage).toBeTruthy()
      expect(result.failure.hint).toBeTruthy()
      expect(result.failure.retryable).toBeTypeOf('boolean')
      expect(String(result.failure.root_cause)).toContain('无法解析')
    }
  })

  it('cancels the stream reader when a malformed line arrives early', async () => {
    let cancelled = false
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('not-json\n'))
      },
      cancel() {
        cancelled = true
      },
    })
    const client = clientWith(async () => new Response(stream, { status: 200 }))
    const result = await client.requestNdjson(
      { method: 'POST', path: '/stream', body: {} },
      () => {},
    )
    expect(result.ok).toBe(false)
    expect(cancelled).toBe(true)
  })

  it('returns a Failure for a non-2xx NDJSON response', async () => {
    const client = clientWith(
      async () => new Response('{"error":"leased","hint":"等租约"}', { status: 409 }),
    )
    const result = await client.requestNdjson(
      { method: 'POST', path: '/stream', body: {} },
      () => {},
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failure.code).toBe('leased')
      expect(result.failure.http).toBe(409)
    }
  })

  it('returns a Failure for an empty NDJSON body', async () => {
    const client = clientWith(async () => new Response('', { status: 200 }))
    const result = await client.requestNdjson(
      { method: 'POST', path: '/stream', body: {} },
      () => {},
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(String(result.failure.root_cause)).toContain('空响应体')
  })

  it('keeps caller abort for NDJSON as an abort, not a Failure', async () => {
    const client = clientWith(
      ((_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          )
        })) as typeof fetch,
    )
    const controller = new AbortController()
    const pending = client.requestNdjson(
      { method: 'POST', path: '/stream', body: {} },
      () => {},
      controller.signal,
    )
    controller.abort()
    await expect(pending).rejects.toThrow(ABORT_HINT)
  })

  it('returns bytes and headers for a 2xx binary response', async () => {
    const client = clientWith(
      async () =>
        new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { 'x-dsh-view': '{"ok":true}' },
        }),
    )
    const result = await client.requestBytes({ method: 'GET', path: '/frame.png?size=256' })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(Array.from(result.value.bytes)).toEqual([137, 80, 78, 71])
      expect(result.value.headers['x-dsh-view']).toBe('{"ok":true}')
    }
  })

  it('turns a non-2xx binary response into a Failure', async () => {
    const client = clientWith(async () => new Response('boom', { status: 500 }))
    const result = await client.requestBytes({ method: 'GET', path: '/frame.png' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.failure.http).toBe(500)
  })

  it('health returns null on a non-2xx or unparsable body', async () => {
    const bad = clientWith(async () => new Response('nope', { status: 500 }))
    expect(await bad.health()).toBeNull()
    const good = clientWith(async () => jsonResponse('{"ok":true,"gateway":{"pid":1}}'))
    expect(await good.health()).toMatchObject({ gateway: { pid: 1 } })
  })
})
