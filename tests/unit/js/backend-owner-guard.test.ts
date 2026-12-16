import { describe, expect, it } from 'vitest'
import { createSupervisor } from '../../../src/supervisor.js'
import type { GatewayChild, SupervisorDeps } from '../../../src/supervisor.js'
import { hostIdentity } from '../../../src/host/backend/host-id.js'

const SELF = 'host-self'

function fakeChild(): GatewayChild {
  return {
    pid: 4242,
    exitCode: null,
    signalCode: null,
    kill: () => true,
    once: () => undefined as never,
  }
}

function makeDeps(overrides: Partial<SupervisorDeps> = {}): SupervisorDeps {
  return {
    port: 39877,
    spawnGateway: () => {
      throw new Error('spawnGateway must be supplied by the test')
    },
    probePort: async () => 'free',
    healthProbe: async () => null,
    hostId: () => SELF,
    killTree: async () => {},
    now: () => 0,
    // These cases only adopt an existing Gateway; the 15 s watchdog is never fired.
    setTimeout: () => 0 as unknown as ReturnType<typeof setTimeout>,
    clearTimeout: () => {},
    ...overrides,
  }
}

const owner = (hostId: string): Record<string, unknown> => ({
  gatewayId: 'gw-other',
  hostId,
  pid: 999,
  endpoint: 'ws://127.0.0.1:39877/addon',
  startedAt: 1,
  port: 39877,
})

describe('supervisor attach checks the Gateway owner hostId', () => {
  it('fails closed with a structured GATEWAY_IN_USE for another host', async () => {
    let spawns = 0
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => 'listening',
        healthProbe: async () => ({ ok: true, gateway: owner('another-dsh-host') }),
        spawnGateway: () => {
          spawns += 1
          return fakeChild()
        },
      }),
    )

    const result = await supervisor.ensureReady()

    expect(result.ok).toBe(false)
    expect(result.failure).toMatchObject({
      stage: 'config',
      code: 'GATEWAY_IN_USE',
      evidence: { port: 39877, owner: { hostId: 'another-dsh-host' } },
    })
    expect(result.failure?.root_cause).toContain('another-dsh-host')
    expect(result.failure?.fallback).toBeTruthy()
    expect(supervisor.lastFailure()?.code).toBe('GATEWAY_IN_USE')
    expect(spawns).toBe(0)
  })

  it('attaches when the Gateway owner is this host', async () => {
    let spawns = 0
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => 'listening',
        healthProbe: async () => ({ ok: true, gateway: owner(SELF) }),
        spawnGateway: () => {
          spawns += 1
          return fakeChild()
        },
      }),
    )

    const result = await supervisor.ensureReady()

    expect(result).toEqual({ ok: true, adopted: true })
    expect(supervisor.lastFailure()).toBeNull()
    expect(spawns).toBe(0)
  })

  it('keeps compatibility with a /health response that has no owner', async () => {
    let spawns = 0
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => 'listening',
        healthProbe: async () => ({ ok: true }),
        spawnGateway: () => {
          spawns += 1
          return fakeChild()
        },
      }),
    )

    expect(await supervisor.ensureReady()).toEqual({ ok: true, adopted: true })
    expect(supervisor.lastFailure()).toBeNull()
    expect(spawns).toBe(0)
  })

  it('keeps a stable identity across plugin reloads when DSH_HOST_ID is absent', () => {
    const first = hostIdentity({} as NodeJS.ProcessEnv)
    const second = hostIdentity({} as NodeJS.ProcessEnv)
    expect(first).toBe(second)
    expect(first).toMatch(/^host-[0-9a-f]{12}$/)
    expect(first).not.toContain(String(process.pid))
    expect(hostIdentity({ DSH_HOST_ID: 'injected-host' } as NodeJS.ProcessEnv)).toBe(
      'injected-host',
    )
  })

  it('reuses a Gateway started by a previous plugin load', async () => {
    let spawns = 0
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => 'listening',
        healthProbe: async () => ({ ok: true, gateway: owner(SELF) }),
        spawnGateway: () => {
          spawns += 1
          return fakeChild()
        },
      }),
    )

    expect(await supervisor.ensureReady()).toEqual({ ok: true, adopted: true })
    // A reloaded plugin instance re-runs the same check against the same owner.
    expect(await supervisor.ensureReady()).toEqual({ ok: true, adopted: true })
    expect(supervisor.lastFailure()).toBeNull()
    expect(spawns).toBe(0)
  })
})

describe('host identity tracks the process cycle', () => {
  it('is stable across reloads but differs across pid, pid reuse and profile', () => {
    const identity = hostIdentity as unknown as (
      env: NodeJS.ProcessEnv,
      options?: { pid?: number; readStartedAt?: () => number | null },
    ) => string
    const opts = (pid: number, startedAt: number) => ({
      pid,
      readStartedAt: () => startedAt,
    })
    const env = { DSH_BLENDER_PROFILE: 'web' } as NodeJS.ProcessEnv
    const first = identity(env, opts(100, 1700000000000))
    expect(first).toMatch(/^host-[0-9a-f]{12}$/)
    expect(first).not.toContain('host-pid-')
    expect(identity(env, opts(100, 1700000000000))).toBe(first)
    expect(identity(env, opts(101, 1700000000000))).not.toBe(first)
    expect(identity(env, opts(100, 1700000100000))).not.toBe(first)
    expect(
      identity({ DSH_BLENDER_PROFILE: 'desktop' } as NodeJS.ProcessEnv, opts(100, 1700000000000)),
    ).not.toBe(first)
  })

  it('fails closed when the process start time cannot be read', () => {
    const identity = hostIdentity as unknown as (
      env: NodeJS.ProcessEnv,
      options?: { pid?: number; readStartedAt?: () => number | null },
    ) => string
    expect(() =>
      identity({} as NodeJS.ProcessEnv, { pid: 123, readStartedAt: () => null }),
    ).toThrow(/process_start_unavailable/)
  })
})
