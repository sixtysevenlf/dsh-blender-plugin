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
import { createGatewayClient, probeHealth } from '../gateway-client/index.js'
import type { GatewayClient } from '../gateway-client/index.js'
import { createGatewayBinding } from './gateway-binding.js'
import { getActiveHostLogger } from './observability/index.js'
import type { GatewayBinding, GatewayBindingTarget } from './gateway-binding.js'
import { hostIdentity } from './backend/host-id.js'
import { killGatewayTree, spawnGatewayChild } from './backend/spawn.js'
import { createLegacyGatewayRetirer } from './backend/legacy-gateway.js'

/** Production dependencies for one port (health comes from the bound client). */
export function productionDeps(
  port: number,
  getClient: () => GatewayClient | null = () => null,
  bootGuard?: { id: string; startedAt: number } | null,
): SupervisorDeps {
  return {
    port,
    spawnGateway: (target) => {
      // Contract/unit tests exercise the unreachable path on a closed port; they
      // must never spawn a real Gateway from inside the suite.
      if (process.env.DSH_BLENDER_TEST_NO_SPAWN === '1') {
        throw new Error('Gateway spawn disabled by DSH_BLENDER_TEST_NO_SPAWN')
      }
      const extra = bootGuard
        ? {
            DSH_BLENDER_SWITCH_GUARD_ID: bootGuard.id,
            DSH_BLENDER_SWITCH_STARTED_AT: String(bootGuard.startedAt),
          }
        : undefined
      return spawnGatewayChild(target, extra) as unknown as GatewayChild
    },
    probePort: probePortListener,
    healthProbe: (signal) => {
      const client = getClient()
      return client ? probeHealth(client, signal) : Promise.resolve(null)
    },
    hostId: () => hostIdentity(),
    retireLegacyGateway: createLegacyGatewayRetirer(),
    killTree: (target) => killGatewayTree(target as unknown as ChildProcess),
    now: () => Date.now(),
    setTimeout: (handler, ms) => setTimeout(handler, ms),
    clearTimeout: (timer) => clearTimeout(timer),
    logger: getActiveHostLogger() ?? undefined,
  }
}

/** Build a raw switch/restore target without registering it in the maps yet. */
export function createSwitchTargetSupervisor(
  port: number,
  bootGuard: { id: string; startedAt: number } | null = null,
): { supervisor: HostSupervisor; client: GatewayClient } {
  let client: GatewayClient | null = null
  const supervisor = createSupervisor(productionDeps(port, () => client, bootGuard))
  client = createGatewayClient({ baseUrl: supervisor.endpoint().baseUrl })
  return { supervisor, client }
}

/** Publish a successfully switched/restored target into the per-port maps. */
export function registerSwitchedTarget(
  oldPort: number,
  newPort: number,
  binding: GatewayBinding,
  target: GatewayBindingTarget,
): GatewayBindingTarget {
  // Direct createGatewayBinding() callers (unit fakes) do not own the per-port
  // registry; leave them untouched and keep the raw target.
  if (!knownBindings.has(binding)) return target
  const supervisor =
    managedPorts.get(target.supervisor) === newPort
      ? target.supervisor
      : createRegisteredSupervisor(
          newPort,
          target.supervisor,
          target.client,
          () => binding,
          Array.from(pendingStops.get(newPort) ?? []),
        )
  for (const port of new Set([oldPort, newPort])) {
    supervisors.delete(port)
    bindings.delete(port)
    clients.delete(port)
  }
  for (const [port, current] of Array.from(bindings.entries())) {
    if (current === binding) bindings.delete(port)
  }
  supervisors.set(newPort, supervisor)
  bindings.set(newPort, binding)
  clients.set(newPort, target.client)
  return { supervisor, client: target.client }
}

const supervisors = new Map<number, HostSupervisor>()
const bindings = new Map<number, GatewayBinding>()
const clients = new Map<number, GatewayClient>()
const stoppingSupervisors = new WeakSet<HostSupervisor>()
const pendingStops = new Map<number, Set<Promise<void>>>()
const nextSupervisors = new Map<number, { supervisor: HostSupervisor; binding: GatewayBinding }>()
let knownBindings = new WeakSet<GatewayBinding>()
let managedPorts = new WeakMap<HostSupervisor, number>()

interface SupervisorRecord {
  supervisor: HostSupervisor
  client: GatewayClient
  binding: GatewayBinding
}

function createRegisteredSupervisor(
  port: number,
  supervisor: HostSupervisor,
  client: GatewayClient,
  getBinding: () => GatewayBinding,
  waits: readonly Promise<void>[],
): HostSupervisor {
  const registered: HostSupervisor = {
    ensureReady: async () => {
      // A reload that arrives while older supervisors are still stopping must
      // not spawn a second Gateway in parallel: wait for every old stop first.
      for (const wait of waits) await wait
      return supervisor.ensureReady()
    },
    endpoint: () => supervisor.endpoint(),
    lastFailure: () => supervisor.lastFailure(),
    stop: async () => {
      stoppingSupervisors.add(registered)
      // Keep the registry entry until stop settles: a reload on the same port must
      // wait for the old Gateway, not construct a fresh supervisor that spawns in
      // parallel with the old one's shutdown.
      const stopSet = pendingStops.get(port) ?? new Set<Promise<void>>()
      pendingStops.set(port, stopSet)
      let stopping: Promise<void> | null = null
      stopping = (async () => {
        try {
          await supervisor.stop()
        } finally {
          stoppingSupervisors.delete(registered)
          if (stopping) stopSet.delete(stopping)
          if (stopSet.size === 0 && pendingStops.get(port) === stopSet) {
            pendingStops.delete(port)
          }
          const binding = getBinding()
          const promoted = nextSupervisors.get(port)
          if (promoted) {
            const eligible =
              promoted.supervisor !== registered &&
              !stoppingSupervisors.has(promoted.supervisor) &&
              bindings.get(port) === promoted.binding
            if (eligible) {
              nextSupervisors.delete(port)
              supervisors.set(port, promoted.supervisor)
            } else if (
              promoted.supervisor === registered ||
              stoppingSupervisors.has(promoted.supervisor) ||
              bindings.get(port) !== promoted.binding
            ) {
              nextSupervisors.delete(port)
            }
          }
          if (supervisors.get(port) === registered) supervisors.delete(port)
          if (bindings.get(port) === binding) bindings.delete(port)
          if (clients.get(port) === client) clients.delete(port)
        }
      })()
      stopSet.add(stopping)
      await stopping
    },
  }
  managedPorts.set(registered, port)
  return registered
}

function createRecord(port: number, waits: readonly Promise<void>[]): SupervisorRecord {
  let clientRef: GatewayClient | null = null
  const supervisor = createSupervisor(productionDeps(port, () => clientRef))
  const client = createGatewayClient({ baseUrl: supervisor.endpoint().baseUrl })
  clientRef = client
  const registered = createRegisteredSupervisor(
    port,
    supervisor,
    client,
    () => record.binding,
    waits,
  )
  const record: SupervisorRecord = {
    supervisor: registered,
    client,
    binding: createGatewayBinding(registered, client),
  }
  knownBindings.add(record.binding)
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
  const record = createRecord(port, Array.from(pendingStops.get(port) ?? []))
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
    const current = supervisors.get(port)
    if (current && !stoppingSupervisors.has(current)) {
      // Defensive: a live supervisor without a binding must still yield one
      // rather than letting the next plugin.apply crash on undefined.
      const client =
        clients.get(port) ?? createGatewayClient({ baseUrl: current.endpoint().baseUrl })
      const binding = createGatewayBinding(current, client)
      clients.set(port, client)
      bindings.set(port, binding)
      return binding
    }
    const record = createRecord(port, Array.from(pendingStops.get(port) ?? []))
    bindings.set(port, record.binding)
    clients.set(port, record.client)
    if (current) {
      nextSupervisors.set(port, { supervisor: record.supervisor, binding: record.binding })
    } else {
      supervisors.set(port, record.supervisor)
    }
    return record.binding
  }
  const record = createRecord(port, Array.from(pendingStops.get(port) ?? []))
  bindings.set(port, record.binding)
  clients.set(port, record.client)
  nextSupervisors.set(port, { supervisor: record.supervisor, binding: record.binding })
  return record.binding
}

/** Test seam: forget every cached supervisor without touching live processes. */
export function resetSupervisorsForTest(): void {
  supervisors.clear()
  bindings.clear()
  clients.clear()
  pendingStops.clear()
  nextSupervisors.clear()
  knownBindings = new WeakSet<GatewayBinding>()
  managedPorts = new WeakMap<HostSupervisor, number>()
}
