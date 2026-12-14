import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { ABORT_HINT, HOLDER } from '../../../src/constants.js'
import { createGatewayClient } from '../../../src/gateway-client/index.js'

const servers: http.Server[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections()
          server.close(() => resolve())
        }),
    ),
  )
})

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void,
): Promise<number> {
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => {
      body += String(chunk)
    })
    req.on('end', () => handler(req, res, body))
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  return (server.address() as AddressInfo).port
}

describe('gateway-client over a real socket', () => {
  it('maps a 409 lease body to the leased Failure and keeps the holder header', async () => {
    let seenBody = ''
    const port = await startServer((req, res, body) => {
      seenBody = body
      res.writeHead(409, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'leased', holder: 'other', hint: '等租约过期' }))
    })
    const client = createGatewayClient({ baseUrl: 'http://127.0.0.1:' + String(port) })
    const result = await client.requestJson({ method: 'POST', path: '/lease', body: {} })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failure.code).toBe('leased')
      expect(result.failure.http).toBe(409)
      expect(String(result.failure.hint)).toContain('等租约过期')
    }
    expect(JSON.parse(seenBody)).toMatchObject({ holder: HOLDER })
  })

  it('maps an empty 200 body to a Failure', async () => {
    const port = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end()
    })
    const client = createGatewayClient({ baseUrl: 'http://127.0.0.1:' + String(port) })
    const result = await client.requestJson({ method: 'GET', path: '/empty' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(String(result.failure.root_cause)).toContain('空响应体')
  })

  it('streams NDJSON events and reports a malformed line as a Failure', async () => {
    const port = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' })
      res.end('{"heartbeat":true}\n{"event":1}\n')
    })
    const client = createGatewayClient({ baseUrl: 'http://127.0.0.1:' + String(port) })
    const events: unknown[] = []
    const result = await client.requestNdjson(
      { method: 'POST', path: '/stream', body: {} },
      (event) => events.push(event),
    )
    expect(result).toEqual({ ok: true, value: undefined })
    expect(events).toEqual([{ event: 1 }])

    const badPort = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' })
      res.end('{"event":1}\nnot-json\n')
    })
    const bad = createGatewayClient({ baseUrl: 'http://127.0.0.1:' + String(badPort) })
    const failed = await bad.requestNdjson(
      { method: 'POST', path: '/stream', body: {} },
      () => {},
    )
    expect(failed.ok).toBe(false)
    if (!failed.ok) {
      expect(failed.failure.code).toBe('backend_error')
      expect(String(failed.failure.root_cause)).toContain('无法解析')
    }
  })

  it('leaves the request open until the caller aborts', async () => {
    const port = await startServer((_req, res) => {
      setTimeout(() => {
        try {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end('{"ok":true}')
        } catch {
          /* client already gone */
        }
      }, 5000)
    })
    const client = createGatewayClient({ baseUrl: 'http://127.0.0.1:' + String(port) })
    const controller = new AbortController()
    const pending = client.requestJson({ method: 'GET', path: '/slow' }, controller.signal)
    controller.abort()
    await expect(pending).rejects.toThrow(ABORT_HINT)
  })
})
