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
import { clientFor } from '../gateway-client/index.js'
import { hostIdentity } from './backend/host-id.js'
import { killGatewayTree, spawnGatewayChild } from './backend/spawn.js'

/** Production dependencies for one port (health comes from the shared client). */
export function productionDeps(port: number): SupervisorDeps {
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
    healthProbe: (signal) => clientFor(port).health(signal),
    hostId: () => hostIdentity(),
    killTree: (target) => killGatewayTree(target as unknown as ChildProcess),
    now: () => Date.now(),
    setTimeout: (handler, ms) => setTimeout(handler, ms),
    clearTimeout: (timer) => clearTimeout(timer),
  }
}

const supervisors = new Map<number, HostSupervisor>()

/**
 * The production construction point: one supervisor per port, recreated after a
 * previous plugin load stopped it. Tools and lifecycle in one plugin load share
 * this instance, so they cannot disagree about whether the Gateway is running.
 */
export function supervisorFor(port: number): HostSupervisor {
  const existing = supervisors.get(port)
  if (existing) return existing
  const supervisor = createSupervisor(productionDeps(port))
  const registered: HostSupervisor = {
    ensureReady: () => supervisor.ensureReady(),
    endpoint: () => supervisor.endpoint(),
    lastFailure: () => supervisor.lastFailure(),
    stop: async () => {
      // Drop the registry entry before awaiting the kill so a re-apply on the same
      // port builds a fresh supervisor instead of reusing the stopping one.
      if (supervisors.get(port) === registered) supervisors.delete(port)
      await supervisor.stop()
    },
  }
  supervisors.set(port, registered)
  return registered
}

/** Test seam: forget every cached supervisor without touching live processes. */
export function resetSupervisorsForTest(): void {
  supervisors.clear()
}
