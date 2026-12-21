import { describe, expect, it } from 'vitest'
import { AddonGateway } from '../../../runtime/transport/addon-ws.js'
import { GatewayAddonClient } from '../../../runtime/transport/gateway-addon-client.js'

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

  it('notify writes a frame without a requestId or pending timeout', () => {
    const frames: string[] = []
    const gateway = Object.create(AddonGateway.prototype) as unknown as AddonGateway
    const internals = gateway as unknown as {
      instances: Map<string, unknown>
      sockets: Set<unknown>
    }
    internals.instances = new Map([['inst-1', { instanceId: 'inst-1', ready: true }]])
    internals.sockets = new Set([
      {
        instance: { instanceId: 'inst-1' },
        closed: false,
        socket: { write: (data: Buffer) => frames.push(data.toString('utf8')) },
      },
    ])
    const client = new GatewayAddonClient(gateway)
    expect(
      client.notify('presence_update', { presence: { paused: false } }, { instanceId: 'inst-1' }),
    ).toBe(true)
    expect(frames).toHaveLength(1)
    const body = JSON.parse(frames[0].slice(frames[0].indexOf('{')))
    expect(body).toEqual({ type: 'presence_update', params: { presence: { paused: false } } })
    expect(body.requestId).toBeUndefined()
  })
})
