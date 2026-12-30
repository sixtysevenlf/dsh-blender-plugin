import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSupervisor } from '../../../src/supervisor.js'
import type { GatewayChild, SupervisorDeps } from '../../../src/supervisor.js'
import { hostIdentity } from '../../../src/host/backend/host-id.js'
import { resetHomeCache } from '../../../runtime/home.js'
import {
  gatewayHostId,
  gatewayStatePath,
  readGatewayOwner,
  writeGatewayOwner,
} from '../../../runtime/gateway/owner.js'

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

  it('does not adopt or spawn for a /health response without an owner', async () => {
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

    const result = await supervisor.ensureReady()
    expect(result.ok).toBe(false)
    expect(result.failure?.code).toBe('GATEWAY_IN_USE')
    expect(result.failure?.root_cause).toContain('gateway.hostId')
    expect(supervisor.lastFailure()?.code).toBe('GATEWAY_IN_USE')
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

const registryTmpDirs: string[] = []
const savedEnv: Record<string, string | undefined> = {}

function registryTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  registryTmpDirs.push(dir)
  return dir
}

function setRegistryEnv(values: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(values)) {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  resetHomeCache()
}

async function loadEndpointRegistry(): Promise<any | null> {
  try {
    return await import('../../../src/host/endpoint-registry.js')
  } catch {
    return null
  }
}

function hostFileName(hostId: string): string {
  return 'host-' + createHash('sha256').update(hostId, 'utf8').digest('hex').slice(0, 16) + '.json'
}

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  for (const key of Object.keys(savedEnv)) delete savedEnv[key]
  resetHomeCache()
  while (registryTmpDirs.length) fs.rmSync(registryTmpDirs.pop()!, { recursive: true, force: true })
})

describe('Gateway owner uses the shared endpoint registry as its single source', () => {
  it('reads and writes records in DSH_BLENDER_SHARED_HOME/runtime, not profile-private state', async () => {
    const root = registryTmp('dsh-owner-shared-')
    const shared = path.join(root, 'shared')
    const profile = path.join(root, 'profile-home')
    setRegistryEnv({
      DSH_BLENDER_SHARED_HOME: shared,
      DSH_BLENDER_PROFILE_HOME: profile,
      DSH_HOST_ID: SELF,
    })
    const registry = await loadEndpointRegistry()
    expect(registry).not.toBeNull()
    const now = Date.now()
    registry.writeHostEndpoint(
      {
        hostId: SELF,
        profile: { label: 'web' },
        pid: process.pid,
        port: 40123,
        address: '127.0.0.1',
        startedAt: now - 100,
        heartbeatAt: now,
        gatewayId: 'gw-shared',
      },
      { now: () => now },
    )
    expect(fs.existsSync(path.join(shared, 'runtime', hostFileName(SELF)))).toBe(true)
    expect(readGatewayOwner(40123)).toMatchObject({
      gatewayId: 'gw-shared',
      hostId: SELF,
      pid: process.pid,
      port: 40123,
      endpoint: 'ws://127.0.0.1:40123/addon',
    })
    expect(fs.existsSync(path.join(profile, 'state', 'gateway-40123.json'))).toBe(false)

    writeGatewayOwner({
      gatewayId: 'gw-from-owner',
      hostId: SELF,
      pid: process.pid,
      endpoint: 'ws://127.0.0.1:40124/addon',
      startedAt: now,
      port: 40124,
    })
    expect(fs.existsSync(path.join(shared, 'runtime', hostFileName(SELF)))).toBe(true)
    expect(fs.existsSync(path.join(profile, 'state', 'gateway-40124.json'))).toBe(false)
    expect(readGatewayOwner(40124)).toMatchObject({
      gatewayId: 'gw-from-owner',
      hostId: SELF,
      port: 40124,
    })
    expect(
      JSON.parse(fs.readFileSync(path.join(shared, 'runtime', hostFileName(SELF)), 'utf8')),
    ).toMatchObject({
      schemaVersion: 1,
      hostId: SELF,
      port: 40124,
      address: '127.0.0.1',
      gatewayId: 'gw-from-owner',
    })
  })

  it('reads a legacy profile owner file for compatibility and cleans it without double-writing', () => {
    const root = registryTmp('dsh-owner-legacy-')
    const profileHome = path.join(root, 'profile-home')
    const shared = path.join(root, 'shared')
    setRegistryEnv({
      DSH_BLENDER_HOME: profileHome,
      DSH_BLENDER_SHARED_HOME: shared,
      DSH_HOST_ID: SELF,
    })
    const legacy = gatewayStatePath(40200)
    fs.mkdirSync(path.dirname(legacy), { recursive: true })
    fs.writeFileSync(
      legacy,
      JSON.stringify({
        gatewayId: 'gw-legacy',
        hostId: 'legacy-host',
        pid: process.pid,
        endpoint: 'ws://127.0.0.1:40200/addon',
        startedAt: 1,
        port: 40200,
      }),
      'utf8',
    )
    expect(readGatewayOwner(40200)).toMatchObject({
      gatewayId: 'gw-legacy',
      hostId: 'legacy-host',
      port: 40200,
    })
    expect(fs.existsSync(legacy)).toBe(false)

    writeGatewayOwner({
      gatewayId: 'gw-new',
      hostId: SELF,
      pid: process.pid,
      endpoint: 'ws://127.0.0.1:40201/addon',
      startedAt: Date.now(),
      port: 40201,
    })
    expect(fs.existsSync(legacy)).toBe(false)
    expect(fs.existsSync(gatewayStatePath(40201))).toBe(false)
    expect(fs.existsSync(path.join(shared, 'runtime', hostFileName(SELF)))).toBe(true)
  })

  it('takes the Gateway owner hostId from injected DSH_HOST_ID and never host-pid fallback', () => {
    const previous = process.env.DSH_HOST_ID
    try {
      process.env.DSH_HOST_ID = 'injected-host'
      expect(gatewayHostId()).toBe('injected-host')
      delete process.env.DSH_HOST_ID
      expect(gatewayHostId()).not.toMatch(/^host-pid-/)
      expect(gatewayHostId()).toMatch(/^host-[0-9a-f]{12}$/)
    } finally {
      if (previous === undefined) delete process.env.DSH_HOST_ID
      else process.env.DSH_HOST_ID = previous
    }
  })
})
