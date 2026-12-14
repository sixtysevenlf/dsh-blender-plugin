/**
 * Gateway composition root: the only place that builds the production
 * supervisor for a port.
 *
 * The supervisor owns the process state machine and takes a `healthProbe`
 * dependency; this node module supplies it from the single Gateway client. Keeping
 * the wiring here (host element) means `supervisor.ts` never imports
 * `gateway-client` and `gateway-client` never imports host.
 */
import type { ChildProcess } from 'node:child_process'
import { createSupervisor, probePortListener } from '../supervisor.js'
import type { GatewayChild, HostSupervisor, SupervisorDeps } from '../supervisor.js'
import { createGatewayClient } from '../gateway-client/index.js'
import type { GatewayClient } from '../gateway-client/index.js'
import { createGatewayBinding } from './gateway-binding.js'
import type { GatewayBinding } from './gateway-binding.js'
import { hostIdentity } from './backend/host-id.js'
import { killGatewayTree, spawnGatewayChild } from './backend/spawn.js'

/** Production dependencies for one port (health comes from the bound client). */
export function productionDeps(
  port: number,
  getClient: () => GatewayClient | null = () => null,
): SupervisorDeps {
  return {
    port,
    spawnGateway: (target) => {
      // Contract/unit tests exercise the unreachable path on a closed port; they
      // must never spawn a real Gateway from inside the suite.
      if (process.env.DSH_BLENDER_TEST_NO_SPAWN === '1') {
        throw new Error('Gateway spawn disabled by DSH_BLENDER_TEST_NO_SPAWN')
      }
      return spawnGatewayChild(target) as unknown as GatewayChild
    },
    probePort: probePortListener,
    healthProbe: (signal) => getClient()?.health(signal) ?? Promise.resolve(null),
    hostId: () => hostIdentity(),
    killTree: (target) => killGatewayTree(target as unknown as ChildProcess),
    now: () => Date.now(),
    setTimeout: (handler, ms) => setTimeout(handler, ms),
    clearTimeout: (timer) => clearTimeout(timer),
  }
}

const supervisors = new Map<number, HostSupervisor>()
const bindings = new Map<number, GatewayBinding>()
const clients = new Map<number, GatewayClient>()
const stoppingSupervisors = new WeakSet<HostSupervisor>()
const pendingStops = new Map<number, Promise<void>>()
const nextSupervisors = new Map<number, HostSupervisor>()

interface SupervisorRecord {
  supervisor: HostSupervisor
  client: GatewayClient
  binding: GatewayBinding
}

function createRecord(port: number, previousStop: Promise<void> | undefined): SupervisorRecord {
  let client: GatewayClient | null = null
  const supervisor = createSupervisor(productionDeps(port, () => client))
  client = createGatewayClient({ baseUrl: supervisor.endpoint().baseUrl })
  const registered: HostSupervisor = {
    ensureReady: async () => {
      // A reload that arrives while the old supervisor is still stopping must
      // not spawn a second Gateway in parallel: wait for the old stop first.
      if (previousStop) await previousStop
      return supervisor.ensureReady()
    },
    endpoint: () => supervisor.endpoint(),
    lastFailure: () => supervisor.lastFailure(),
    stop: async () => {
      stoppingSupervisors.add(registered)
      // Keep the registry entry until stop settles: a reload on the same port must
      // wait for the old Gateway, not construct a fresh supervisor that spawns in
      // parallel with the old one's shutdown.
      let stopping: Promise<void> | null = null
      stopping = (async () => {
        try {
          await supervisor.stop()
        } finally {
          stoppingSupervisors.delete(registered)
          if (pendingStops.get(port) === stopping) pendingStops.delete(port)
          const promoted = nextSupervisors.get(port)
          if (promoted) {
            nextSupervisors.delete(port)
            supervisors.set(port, promoted)
          } else if (supervisors.get(port) === registered) {
            supervisors.delete(port)
          }
          if (bindings.get(port) === record.binding) bindings.delete(port)
          if (clients.get(port) === client) clients.delete(port)
        }
      })()
      pendingStops.set(port, stopping)
      await stopping
    },
  }
  const record: SupervisorRecord = {
    supervisor: registered,
    client,
    binding: createGatewayBinding(registered, client),
  }
  return record
}

/**
 * The production construction point: one supervisor per port, recreated after a
 * previous plugin load stopped it. Tools and lifecycle in one plugin load share
 * this instance, so they cannot disagree about whether the Gateway is running.
 */
export function supervisorFor(port: number): HostSupervisor {
  const existing = supervisors.get(port)
  if (existing) return existing
  const record = createRecord(port, pendingStops.get(port))
  supervisors.set(port, record.supervisor)
  bindings.set(port, record.binding)
  clients.set(port, record.client)
  return record.supervisor
}

/** The one binding for a port: supervisor + client derived from endpoint().baseUrl. */
export function gatewayBindingFor(port: number): GatewayBinding {
  const existing = bindings.get(port)
  if (existing && !stoppingSupervisors.has(existing.supervisor)) return existing
  if (!existing) {
    supervisorFor(port)
    return bindings.get(port) as GatewayBinding
  }
  const record = createRecord(port, pendingStops.get(port))
  bindings.set(port, record.binding)
  clients.set(port, record.client)
  nextSupervisors.set(port, record.supervisor)
  return record.binding
}

/** Test seam: forget every cached supervisor without touching live processes. */
export function resetSupervisorsForTest(): void {
  supervisors.clear()
  bindings.clear()
  clients.clear()
  pendingStops.clear()
  nextSupervisors.clear()
}
