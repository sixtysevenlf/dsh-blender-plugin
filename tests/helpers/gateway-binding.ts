import { createGatewayClient } from '../../src/gateway-client/index.js'
import type { GatewayClient } from '../../src/gateway-client/index.js'
import type { GatewayBinding } from '../../src/host/gateway-binding.js'

/** Test binding around a real client for `port`; no supervisor spawn is involved. */
export function testGatewayBinding(port: number, client?: GatewayClient): GatewayBinding {
  const endpoint = { port, baseUrl: 'http://127.0.0.1:' + String(port) }
  const resolved = client ?? createGatewayClient({ baseUrl: endpoint.baseUrl })
  return {
    client: resolved,
    supervisor: {
      ensureReady: async () => ({ ok: true, adopted: false }),
      endpoint: () => endpoint,
      lastFailure: () => null,
      stop: async () => {},
    },
    endpoint: () => endpoint,
    ensureReady: async () => ({ ok: true, adopted: false }),
  } as unknown as GatewayBinding
}
