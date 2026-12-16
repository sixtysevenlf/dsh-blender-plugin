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

  it('adopts a legacy Gateway without an owner hostId', async () => {
    const spawns = { count: 0 }
    const supervisor = createSupervisor(deps({ ok: true }, spawns))
    expect(await supervisor.ensureReady()).toEqual({ ok: true, adopted: true })
    expect(spawns.count).toBe(0)
    await supervisor.stop()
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
