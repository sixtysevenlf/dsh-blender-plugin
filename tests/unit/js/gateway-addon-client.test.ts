import { describe, expect, it } from 'vitest'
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
})
