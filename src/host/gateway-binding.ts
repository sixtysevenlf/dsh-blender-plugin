/**
 * One Gateway binding shared by every host-side consumer.
 *
 * The composition root (`host/supervisor-wiring.ts`) owns the supervisor and
 * creates the single GatewayClient with `baseUrl = supervisor.endpoint().baseUrl`.
 * Consumers receive this binding instead of a bare port, so they cannot construct
 * a second client or fall back to a hard-coded default address.
 */
import type { GatewayClient } from '../gateway-client/index.js'
import type { EnsureResult, HostSupervisor } from '../supervisor.js'

export interface GatewayBinding {
  readonly supervisor: HostSupervisor
  readonly client: GatewayClient
  endpoint(): ReturnType<HostSupervisor['endpoint']>
  ensureReady(): Promise<EnsureResult>
}

export function createGatewayBinding(
  supervisor: HostSupervisor,
  client: GatewayClient,
): GatewayBinding {
  return {
    supervisor,
    client,
    endpoint: () => supervisor.endpoint(),
    ensureReady: () => supervisor.ensureReady(),
  }
}
