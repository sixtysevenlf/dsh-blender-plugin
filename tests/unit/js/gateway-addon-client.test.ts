import http from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { createRuntimeEnv } from '../../../runtime/app-context.js'
import { AddonGateway } from '../../../runtime/transport/addon-ws.js'
import { GatewayAddonClient } from '../../../runtime/transport/gateway-addon-client.js'

function settingsAck(settings: any): any {
  const runtime = settings?.runtime || {}
  return {
    applied: ['runtime'],
    pending: [],
    ignored: [],
    failed: [],
    blocked: [],
    runtime: {
      root: String(runtime.root || ''),
      form: String(runtime.form || 'posix'),
      manifest_mismatch: [],
      manifest_ms: 1,
      import_ms: 1,
    },
    loaded_versions: runtime.versions || {},
  }
}

const closers: Array<() => Promise<void>> = []
afterEach(async () => {
  while (closers.length) {
    const close = closers.pop()!
    try {
      await close()
    } catch {
      /* ignore */
    }
  }
})

describe('GatewayAddonClient capabilities', () => {
  it('matches capabilities by instance id', () => {
    const gateway = {
      list: () => [
        { instanceId: 'inst-1', capabilities: ['see', 'presence_update'] },
        { instanceId: 'inst-2', capabilities: ['see'] },
      ],
    }
    const client = new GatewayAddonClient(gateway as never)
    expect(client.supports('inst-1', 'presence_update')).toBe(true)
    expect(client.supports('inst-2', 'presence_update')).toBe(false)
    expect(client.supports('missing', 'see')).toBe(false)
  })

  it('notify writes a frame without a requestId or pending timeout through a public fake connection', async () => {
    const gateway = new AddonGateway({ runtime: createRuntimeEnv() })
    const server = http.createServer((_req, res) => res.end('ok'))
    gateway.attach(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    closers.push(async () => {
      gateway.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })
    const port = (server.address() as { port: number }).port
    const ws = new WebSocket('ws://127.0.0.1:' + String(port) + '/addon')
    closers.push(async () => {
      try {
        ws.close()
      } catch {
        /* ignore */
      }
    })
    const frames: any[] = []
    let frameResolve: ((msg: any) => void) | null = null
    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          type: 'handshake',
          instanceId: 'inst-1',
          kind: 'user-gui',
          version: '2.2.0',
          protocol: 13,
          project: '',
          capabilities: ['presence_update'],
        }),
      )
    })
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.type === 'handshake_ok') {
        ws.send(JSON.stringify({ type: 'settings_ack', settings: settingsAck(msg.settings) }))
        return
      }
      frames.push(msg)
      frameResolve?.(msg)
    })
    const deadline = Date.now() + 3000
    while (
      Date.now() < deadline &&
      !gateway.list().some((x) => x.instanceId === 'inst-1' && x.ready)
    ) {
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(gateway.list().some((x) => x.instanceId === 'inst-1' && x.ready)).toBe(true)
    const client = new GatewayAddonClient(gateway)
    const gotFrame = new Promise<any>((resolve) => {
      frameResolve = resolve
    })
    expect(
      client.notify('presence_update', { presence: { paused: false } }, { instanceId: 'inst-1' }),
    ).toBe(true)
    const body = await Promise.race([
      gotFrame,
      new Promise((_, reject) => setTimeout(() => reject(new Error('no notify frame')), 2000)),
    ])
    expect(body).toEqual({ type: 'presence_update', params: { presence: { paused: false } } })
    expect(body.requestId).toBeUndefined()
  })
})
