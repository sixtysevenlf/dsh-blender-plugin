import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createGatewayClient } from '../../../src/gateway-client/index.js'
import { fetchFrame, fetchView } from '../../../src/gateway-client/frame.js'

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4])
const VIEW_META = { ok: true, width: 640, height: 480, camera: 'persp' }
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

async function startServer(handler: http.RequestListener): Promise<number> {
  const server = http.createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  return (server.address() as AddressInfo).port
}

describe('gateway-client binary helpers', () => {
  it('fetches a frame.png with size/full query and hashes the bytes', async () => {
    let url = ''
    const port = await startServer((req, res) => {
      url = String(req.url)
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(Buffer.from(PNG))
    })
    const client = createGatewayClient({ baseUrl: 'http://127.0.0.1:' + String(port) })
    const frame = await fetchFrame(client, 320, true, 0)
    expect(frame.png).toEqual(PNG)
    expect(frame.hash).toMatch(/^[0-9a-f]{8}$/)
    expect(frame.ms).toBeGreaterThanOrEqual(0)
    expect(url).toContain('full=1')
    expect(url).toContain('size=320')
  })

  it('POSTs /view without a lease holder and decodes the x-dsh-view header', async () => {
    let body = ''
    const port = await startServer((req, res) => {
      req.on('data', (chunk) => {
        body += String(chunk)
      })
      req.on('end', () => {
        res.writeHead(200, {
          'content-type': 'image/png',
          'x-dsh-view': encodeURIComponent(JSON.stringify(VIEW_META)),
        })
        res.end(Buffer.from(PNG))
      })
    })
    const client = createGatewayClient({ baseUrl: 'http://127.0.0.1:' + String(port) })
    const view = await fetchView(client, { azimuth: 45 }, 5000, 'inst-1', 'sess-1')
    expect(view.png).toEqual(PNG)
    expect(view.meta).toMatchObject({ width: 640, camera: 'persp' })
    expect(JSON.parse(body)).toMatchObject({
      azimuth: 45,
      instanceId: 'inst-1',
      sessionId: 'sess-1',
    })
    // /view is a read gate: the alpha.1 request body carried no lease holder.
    expect(JSON.parse(body)).not.toHaveProperty('holder')
  })

  it('requestBytes returns the non-2xx status through a Failure', async () => {
    const port = await startServer((_req, res) => {
      res.writeHead(503, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'addon_unreachable', hint: '连上 addon' }))
    })
    const client = createGatewayClient({ baseUrl: 'http://127.0.0.1:' + String(port) })
    const result = await client.requestBytes({ method: 'GET', path: '/frame.png' })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failure.http).toBe(503)
      expect(result.failure.code).toBe('addon_unreachable')
    }
  })
})
