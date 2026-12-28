import { describe, expect, it } from 'vitest'
import { EXEC_CTX } from '../../../src/host/exec-context.js'
import { attemptRequestIds, recordAttemptRequestId } from '../../../src/contracts/exec-context.js'
import {
  createGatewayClient,
  probeGatewayHealth,
  type GatewayClient,
} from '../../../src/gateway-client/index.js'

function jsonResponse(body: string, status = 200, contentType = 'application/json'): Response {
  return new Response(body, { status, headers: { 'content-type': contentType } })
}

function clientWith(doFetch: typeof fetch): GatewayClient {
  return createGatewayClient({ baseUrl: 'http://gateway.test', fetch: doFetch })
}

const CALLER = {
  hostId: 'host-a',
  dshSessionId: 'dsh-1',
  agentId: 'agent-main',
  role: 'main' as const,
}

describe('gateway-client diagnostics: raw health compatibility + typed probe', () => {
  it('keeps raw health payload/null shape while sending x-request-id', async () => {
    const seen: string[] = []
    const good = clientWith(async (_input, init) => {
      seen.push(String((init?.headers as Record<string, string>)['x-request-id'] || ''))
      return jsonResponse('{"ok":true,"gateway":{"pid":1}}')
    })
    const raw = await good.health()
    expect(raw).toMatchObject({ gateway: { pid: 1 } })
    expect(seen[0]).toMatch(/^req-/)
    const bad = clientWith(async () => new Response('nope', { status: 500 }))
    expect(await bad.health()).toBeNull()
  })

  it('probeHealth returns typed success with payload/status/durationMs/requestId', async () => {
    const seen: string[] = []
    const client = clientWith(async (_input, init) => {
      seen.push(String((init?.headers as Record<string, string>)['x-request-id'] || ''))
      return jsonResponse('{"ok":true,"gateway":{"hostId":"host-a"}}')
    })
    expect(typeof client.probeHealth).toBe('function')
    const result = await client.probeHealth!()
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.status).toBe(200)
      expect(result.durationMs).toBeGreaterThanOrEqual(0)
      expect(result.requestId).toMatch(/^req-/)
      expect(seen[0]).toBe(result.requestId)
      expect(result.payload).toMatchObject({ ok: true, gateway: { hostId: 'host-a' } })
    }
    expect(await probeGatewayHealth(client)).toMatchObject({ ok: true, status: 200 })
  })

  it('probeHealth classifies timeout, connect, http_status, malformed and unknown_occupant', async () => {
    const timeoutClient = clientWith(
      ((_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          )
        })) as typeof fetch,
    )
    const timeout = await timeoutClient.probeHealth!()
    expect(timeout).toMatchObject({ ok: false, reason: 'timeout' })
    expect(timeout.durationMs).toBeGreaterThanOrEqual(0)
    expect(timeout.requestId).toMatch(/^req-/)

    const connectClient = clientWith(async () => {
      throw new TypeError('fetch failed: ECONNREFUSED')
    })
    const connect = await connectClient.probeHealth!()
    expect(connect).toMatchObject({ ok: false, reason: 'connect' })
    expect(String((connect as { error?: string }).error || '')).toContain('ECONNREFUSED')

    const httpClient = clientWith(
      async () =>
        new Response('<html>Bad Gateway token=supersecret123 </html>', {
          status: 502,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
    )
    const http = await httpClient.probeHealth!()
    expect(http.ok).toBe(false)
    if (http.ok) return
    expect(http).toMatchObject({ reason: 'http_status', httpStatus: 502 })
    expect(String(http.contentType)).toContain('text/html')
    expect(String(http.rawExcerpt || '')).toContain('Bad Gateway')
    expect(String(http.rawExcerpt || '')).not.toContain('supersecret123')
    expect(String(http.rawExcerpt || '').length).toBeLessThanOrEqual(512)

    const malformedClient = clientWith(async () => new Response('{"truncated":', { status: 200 }))
    const malformed = await malformedClient.probeHealth!()
    expect(malformed.ok).toBe(false)
    if (malformed.ok) return
    expect(malformed).toMatchObject({ reason: 'malformed' })
    expect(malformed.parseError).toBeTruthy()
    expect(String(malformed.rawExcerpt || '')).toContain('truncated')

    const occupantClient = clientWith(async () => jsonResponse('{"hello":"not-gateway"}'))
    const occupant = await occupantClient.probeHealth!()
    expect(occupant).toMatchObject({ ok: false, reason: 'unknown_occupant' })
  })

  it('probeGatewayHealth wraps legacy clients without probeHealth', async () => {
    const legacy = {
      health: async () => ({ ok: true, marker: 'legacy' }),
      requestJson: async () => ({ ok: true, value: null }),
      requestNdjson: async () => ({ ok: true, value: undefined }),
      requestBytes: async () => ({
        ok: true,
        value: { status: 200, headers: {}, bytes: new Uint8Array() },
      }),
    } as unknown as GatewayClient
    const result = await probeGatewayHealth(legacy)
    expect(result).toMatchObject({ ok: true, payload: { ok: true, marker: 'legacy' } })
    const legacyNull = { ...legacy, health: async () => null } as unknown as GatewayClient
    expect(await probeGatewayHealth(legacyNull)).toMatchObject({ ok: false, reason: 'connect' })
  })
})

describe('gateway-client diagnostics: request ids and failure context', () => {
  it('sends unique x-request-id per attempt and records bounded EXEC_CTX attempts', async () => {
    const ids: string[] = []
    const client = clientWith(async (_input, init) => {
      ids.push(String((init?.headers as Record<string, string>)['x-request-id'] || ''))
      return jsonResponse('{"ok":true}')
    })
    const result = await EXEC_CTX.run({ caller: CALLER } as never, async () => {
      await client.requestJson({ method: 'GET', path: '/a' })
      await client.requestNdjson({ method: 'GET', path: '/b' }, () => {})
      await client.requestBytes({ method: 'GET', path: '/c' })
      return { recorded: attemptRequestIds() }
    })
    expect(ids).toHaveLength(3)
    expect(new Set(ids).size).toBe(3)
    for (const id of ids) expect(id).toMatch(/^req-/)
    expect(result.recorded).toEqual(ids)
    expect(await attemptRequestIds()).toEqual([])
  })

  it('HTML 502 keeps httpStatus/contentType/rawExcerpt/parseError/requestId instead of generic unreachable', async () => {
    let sentId = ''
    const client = clientWith(async (_input, init) => {
      sentId = String((init?.headers as Record<string, string>)['x-request-id'] || '')
      return new Response(
        '<html>502 Bad Gateway</html>\nAuthorization: Bearer sk-abcdefghijk123456',
        { status: 502, headers: { 'content-type': 'text/html; charset=utf-8' } },
      )
    })
    const result = await client.requestJson({ method: 'GET', path: '/status' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    const f = result.failure as Record<string, unknown>
    expect(f.code).toBe('backend_error')
    expect(f.httpStatus).toBe(502)
    expect(f.http).toBe(502)
    expect(String(f.contentType)).toContain('text/html')
    expect(String(f.root_cause)).toContain('无法解析')
    expect(String(f.root_cause)).not.toContain('连接失败')
    expect(f.rawExcerpt).toBeTruthy()
    expect(String(f.rawExcerpt).length).toBeLessThanOrEqual(512)
    expect(String(f.rawExcerpt)).not.toContain('sk-abcdefghijk123456')
    expect(f.parseError).toBeTruthy()
    expect(f.requestId).toBe(sentId)
    expect((f.evidence as Record<string, unknown>).requestId).toBe(sentId)
  })

  it('keeps structured requestId/evidence on JSON HTTP failures and transport failures', async () => {
    const client = clientWith(async () =>
      jsonResponse('{"ok":false,"error":"leased","hint":"等租约","requestId":"req-body"}', 409),
    )
    const res = await client.requestJson({ method: 'POST', path: '/lease', body: {} })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.failure.code).toBe('leased')
      expect((res.failure as Record<string, unknown>).requestId).toMatch(/^req-/)
    }
    const down = clientWith(async () => {
      throw new TypeError('fetch failed')
    })
    const failed = await down.requestJson({ method: 'GET', path: '/status' })
    expect(failed.ok).toBe(false)
    if (!failed.ok) {
      expect((failed.failure as Record<string, unknown>).requestId).toMatch(/^req-/)
      expect((failed.failure.evidence as Record<string, unknown>).requestId).toMatch(/^req-/)
    }
  })

  it('records each bounded attempt in EXEC_CTX and does not share across concurrent calls', async () => {
    const client = clientWith(async () => {
      await new Promise((r) => setTimeout(r, 2))
      return jsonResponse('{"ok":true}')
    })
    const runOne = (tag: string) =>
      EXEC_CTX.run({ caller: CALLER } as never, async () => {
        await client.requestJson({ method: 'GET', path: '/' + tag })
        await client.requestJson({ method: 'GET', path: '/' + tag + '2' })
        return attemptRequestIds()
      })
    const [a, b] = await Promise.all([runOne('a'), runOne('b')])
    expect(a).toHaveLength(2)
    expect(b).toHaveLength(2)
    expect(new Set([...a, ...b]).size).toBe(4)
    await EXEC_CTX.run({ caller: CALLER } as never, async () => {
      for (let i = 0; i < 25; i++) recordAttemptRequestId(`req-manual-${i}`)
      const ids = attemptRequestIds()
      expect(ids).toHaveLength(20)
      expect(ids[0]).toBe('req-manual-5')
      expect(ids[19]).toBe('req-manual-24')
    })
  })
})
