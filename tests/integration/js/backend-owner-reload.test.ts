/**
 * Host ownership across reloads: a Gateway left by the same DSH host is adopted
 * (not killed or duplicated), while another host's Gateway fails closed with
 * GATEWAY_IN_USE. Uses createSupervisor's injectable boundary only.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createSupervisor } from '../../../src/supervisor.js'
import type { GatewayChild, SupervisorDeps } from '../../../src/supervisor.js'
import { hostIdentity } from '../../../src/host/backend/host-id.js'
import { resetGatewayRestartBudget } from '../../../src/host/backend/restart.js'

const PORT = 47191

function child(): GatewayChild {
  return {
    pid: 5151,
    exitCode: null,
    signalCode: null,
    kill: () => true,
    once: () => ({}) as never,
  }
}

function deps(health: Record<string, unknown> | null, spawns: { count: number }): SupervisorDeps {
  return {
    port: PORT,
    spawnGateway: () => {
      spawns.count += 1
      return child()
    },
    probePort: async () => 'listening',
    healthProbe: async () => health,
    hostId: () => hostIdentity(),
    killTree: async () => {},
    now: () => 0,
    setTimeout: (handler) => {
      handler()
      return 0 as unknown as ReturnType<typeof setTimeout>
    },
    clearTimeout: () => {},
  }
}

describe('Gateway owner identity across plugin reloads', () => {
  afterEach(() => resetGatewayRestartBudget())

  it('adopts the Gateway started by the same host across two supervisor instances', async () => {
    const spawns = { count: 0 }
    const health = { ok: true, gateway: { hostId: hostIdentity(), pid: 5151 } }
    const first = createSupervisor(deps(health, spawns))
    const second = createSupervisor(deps(health, spawns))
    expect(await first.ensureReady()).toEqual({ ok: true, adopted: true })
    expect(await second.ensureReady()).toEqual({ ok: true, adopted: true })
    expect(spawns.count).toBe(0)
    expect(first.lastFailure()).toBeNull()
    expect(second.lastFailure()).toBeNull()
    await first.stop()
    await second.stop()
  })

  it('replaces a verified legacy orphan only through retirement and owns the replacement', async () => {
    const spawns = { count: 0 }
    let listening = true
    let current = false
    const order: string[] = []
    const replacement = { ...child(), pid: 5152 }
    const legacyHealth = { ok: true, backend: { pid: 5151 } }
    const supervisor = createSupervisor({
      ...deps(legacyHealth, spawns),
      probePort: async () => (listening ? 'listening' : 'free'),
      healthProbe: async () => {
        if (!listening) return null
        return current ? { ok: true, gateway: { hostId: hostIdentity(), pid: 5152 } } : legacyHealth
      },
      retireLegacyGateway: async ({ port, health }) => {
        order.push('retire')
        expect(port).toBe(PORT)
        expect(health).toEqual(legacyHealth)
        listening = false
        return { ok: true, pid: 5151, alreadyExited: false }
      },
      spawnGateway: () => {
        order.push('spawn')
        spawns.count += 1
        listening = true
        current = true
        return replacement
      },
      killTree: async () => {
        order.push('kill')
        replacement.exitCode = 0
      },
    })
    expect(await supervisor.ensureReady()).toEqual({ ok: true, adopted: false })
    expect(order).toEqual(['retire', 'spawn'])
    expect(spawns.count).toBe(1)
    await supervisor.stop()
    expect(order).toEqual(['retire', 'spawn', 'kill'])
  })

  it('fails closed with GATEWAY_IN_USE for another host', async () => {
    const spawns = { count: 0 }
    const health = { ok: true, gateway: { hostId: 'other-host', pid: 9000 } }
    const supervisor = createSupervisor(deps(health, spawns))
    const result = await supervisor.ensureReady()
    expect(result.ok).toBe(false)
    expect(result.failure).toMatchObject({
      code: 'GATEWAY_IN_USE',
      stage: 'config',
      evidence: { port: PORT },
    })
    expect(supervisor.lastFailure()?.code).toBe('GATEWAY_IN_USE')
    expect(spawns.count).toBe(0)
    await supervisor.stop()
  })

  it('waits for the stopped child exit and confirms the port is free', async () => {
    let listening = true
    let spawned = false
    let exitCode: number | null = null
    const exitListeners: Array<() => void> = []
    const probes: boolean[] = []
    const child: GatewayChild = {
      pid: 5151,
      get exitCode() {
        return exitCode
      },
      signalCode: null,
      kill: () => true,
      once(event, listener) {
        if (event === 'exit') exitListeners.push(() => listener())
        return this
      },
    }
    const supervisor = createSupervisor({
      port: PORT,
      spawnGateway: () => {
        spawned = true
        return child
      },
      probePort: async () => {
        probes.push(listening)
        if (!spawned) return 'free'
        return listening ? 'listening' : 'free'
      },
      healthProbe: async () => ({ ok: true, gateway: { hostId: hostIdentity(), pid: 5151 } }),
      hostId: () => hostIdentity(),
      killTree: async () => {
        await new Promise((resolve) => setTimeout(resolve, 25))
        exitCode = 0
        listening = false
        for (const listener of exitListeners) listener()
      },
      now: () => Date.now(),
      setTimeout: (handler, ms) => setTimeout(handler, ms),
      clearTimeout: (timer) => clearTimeout(timer),
    })
    expect(await supervisor.ensureReady()).toEqual({ ok: true, adopted: false })
    const before = probes.length
    await supervisor.stop()
    expect(exitCode).not.toBeNull()
    expect(probes.length).toBeGreaterThan(before)
    expect(probes[probes.length - 1]).toBe(false)
  })

  it('changes host identity only when the process start time changes (pid reuse)', () => {
    const identity = hostIdentity as unknown as (
      env: NodeJS.ProcessEnv,
      options?: { pid?: number; readStartedAt?: () => number | null },
    ) => string
    const opts = (pid: number, startedAt: number | null) => ({
      pid,
      readStartedAt: () => startedAt,
    })
    const env = { DSH_BLENDER_PROFILE: 'web' } as NodeJS.ProcessEnv
    const first = identity(env, opts(500, 1700000000000))
    expect(identity(env, opts(500, 1700000000000))).toBe(first)
    expect(identity(env, opts(500, 1700000100000))).not.toBe(first)
    expect(identity(env, opts(501, 1700000000000))).not.toBe(first)
    expect(() => identity(env, opts(500, null))).toThrow(/process_start_unavailable/)
  })
})
