import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSupervisor } from '../../../src/supervisor.js'
import type { GatewayChild, SupervisorDeps, Timer } from '../../../src/supervisor.js'
import {
  GATEWAY_RESTART_LIMIT,
  canRestartGateway,
  gatewayRestartState,
  noteGatewayRestartFailure,
  resetGatewayRestartBudget,
} from '../../../src/host/backend/restart.js'

const PORT = 39877
const SELF_HOST = 'host-self'

interface FakeChild {
  pid: number
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  kill(signal?: NodeJS.Signals): boolean
  once(event: 'exit' | 'error', listener: (...args: unknown[]) => void): FakeChild
  emitExit(): void
}

function fakeChild(): FakeChild {
  const exitListeners: Array<(...args: unknown[]) => void> = []
  const child: FakeChild = {
    pid: 4242,
    exitCode: null,
    signalCode: null,
    kill(signal?: NodeJS.Signals): boolean {
      child.signalCode = signal ?? 'SIGTERM'
      return true
    },
    once(event: 'exit' | 'error', listener: (...args: unknown[]) => void): FakeChild {
      if (event === 'exit') exitListeners.push(listener)
      return child
    },
    emitExit(): void {
      for (const listener of exitListeners.splice(0)) listener(0, null)
    },
  }
  return child
}

/**
 * Injected clock: the watchdog interval (>= 15 s) is recorded for manual firing;
 * the short readiness poll interval runs immediately so tests stay fast.
 */
function makeClock() {
  let nextId = 0
  const timers = new Map<number, { ms: number; fn: () => void }>()
  return {
    setTimeout(handler: () => void, ms: number): Timer {
      const id = ++nextId
      if (ms >= 15000) timers.set(id, { ms, fn: handler })
      else queueMicrotask(handler)
      return id as unknown as Timer
    },
    clearTimeout(timer: Timer): void {
      timers.delete(timer as unknown as number)
    },
    pending(ms: number): number {
      return [...timers.values()].filter((timer) => timer.ms === ms).length
    },
    async fire(ms: number): Promise<void> {
      const entry = [...timers.entries()].find(([, timer]) => timer.ms === ms)
      if (!entry) throw new Error('no timer scheduled for ' + String(ms) + 'ms')
      timers.delete(entry[0])
      entry[1].fn()
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
    },
  }
}

function makeDeps(overrides: Partial<SupervisorDeps> = {}): SupervisorDeps {
  const clock = makeClock()
  return {
    port: PORT,
    spawnGateway: () => {
      throw new Error('spawnGateway must be supplied by the test')
    },
    probePort: async () => 'free',
    healthProbe: async () => null,
    hostId: () => SELF_HOST,
    killTree: async () => {},
    now: () => 0,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    ...overrides,
  }
}

describe('HostGatewaySupervisor', () => {
  afterEach(() => {
    resetGatewayRestartBudget()
  })

  it('exposes the supervisor-owned port and base URL through endpoint()', () => {
    const supervisor = createSupervisor(makeDeps())
    expect(supervisor.endpoint()).toEqual({
      port: 39877,
      baseUrl: 'http://127.0.0.1:39877',
    })
    expect(supervisor.endpoint()).toEqual(supervisor.endpoint())
  })

  it('spawns a single Gateway for concurrent ensureReady calls', async () => {
    let listening = false
    let spawns = 0
    const child = fakeChild()
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async (port) => {
          expect(port).toBe(PORT)
          return listening ? 'listening' : 'free'
        },
        healthProbe: async () => (listening ? { ok: true, gateway: { hostId: SELF_HOST } } : null),
        spawnGateway: (port) => {
          expect(port).toBe(PORT)
          spawns += 1
          listening = true
          return child
        },
      }),
    )

    const [first, second] = await Promise.all([supervisor.ensureReady(), supervisor.ensureReady()])

    expect(spawns).toBe(1)
    expect(first).toEqual({ ok: true, adopted: false })
    expect(second).toEqual({ ok: true, adopted: false })
  })

  it('fails closed with GATEWAY_IN_USE when another host owns the port', async () => {
    let spawns = 0
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => 'listening',
        healthProbe: async () => ({ ok: true, gateway: { hostId: 'other-host' } }),
        spawnGateway: () => {
          spawns += 1
          return fakeChild()
        },
      }),
    )

    const result = await supervisor.ensureReady()

    expect(result.ok).toBe(false)
    expect(result.failure).toMatchObject({
      code: 'GATEWAY_IN_USE',
      stage: 'config',
      evidence: { port: PORT },
    })
    expect(result.failure?.root_cause).toContain('other-host')
    expect(spawns).toBe(0)
    expect(supervisor.lastFailure()?.code).toBe('GATEWAY_IN_USE')
  })

  it('fails closed when the port listens but /health is missing', async () => {
    let spawns = 0
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => 'listening',
        healthProbe: async () => null,
        spawnGateway: () => {
          spawns += 1
          return fakeChild()
        },
      }),
    )

    const result = await supervisor.ensureReady()

    expect(result.ok).toBe(false)
    expect(result.failure?.code).toBe('GATEWAY_IN_USE')
    expect(spawns).toBe(0)
  })

  it('fails closed for an ownerless legacy listener when no verified retirement is available', async () => {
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
    expect(result.failure).toMatchObject({ code: 'GATEWAY_IN_USE', stage: 'config' })
    expect(result.failure?.root_cause).toContain('legacy')
    expect(spawns).toBe(0)
    expect(supervisor.lastFailure()?.code).toBe('GATEWAY_IN_USE')
  })

  it('retires a verified legacy orphan before spawning an owned Gateway', async () => {
    let listening = true
    let spawned = false
    let spawns = 0
    const order: string[] = []
    const child = fakeChild()
    const retire = vi.fn(async (input: { port: number; health: Record<string, unknown> }) => {
      order.push('retire')
      expect(input).toEqual({ port: PORT, health: { ok: true, backend: { pid: 5151 } } })
      listening = false
      return { ok: true as const, pid: 5151, alreadyExited: false }
    })
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => (listening ? 'listening' : 'free'),
        healthProbe: async () => {
          if (!listening) return null
          return spawned
            ? { ok: true, gateway: { hostId: SELF_HOST, pid: child.pid } }
            : { ok: true, backend: { pid: 5151 } }
        },
        retireLegacyGateway: retire,
        spawnGateway: () => {
          order.push('spawn')
          spawns += 1
          spawned = true
          listening = true
          return child
        },
        killTree: async () => {
          order.push('killTree')
        },
      }),
    )

    expect(await supervisor.ensureReady()).toEqual({ ok: true, adopted: false })
    expect(order).toEqual(['retire', 'spawn'])
    expect(spawns).toBe(1)
    expect(retire).toHaveBeenCalledTimes(1)
    expect(supervisor.lastFailure()).toBeNull()
    await supervisor.stop()
    expect(order).toEqual(['retire', 'spawn', 'killTree'])
  })

  it('does not kill, adopt or spawn when legacy retirement is refused', async () => {
    let spawns = 0
    const retire = vi.fn(async () => ({
      ok: false as const,
      code: 'legacy_owner_alive' as const,
      detail: 'legacy parent 777 is still alive',
      evidence: { pid: 5151, parentPid: 777 },
    }))
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => 'listening',
        healthProbe: async () => ({ ok: true, backend: { pid: 5151 } }),
        retireLegacyGateway: retire,
        spawnGateway: () => {
          spawns += 1
          return fakeChild()
        },
      }),
    )

    const result = await supervisor.ensureReady()

    expect(result.ok).toBe(false)
    expect(result.failure).toMatchObject({
      code: 'GATEWAY_IN_USE',
      stage: 'config',
      evidence: {
        port: PORT,
        legacyRetirement: { code: 'legacy_owner_alive', evidence: { pid: 5151, parentPid: 777 } },
      },
    })
    expect(result.failure?.root_cause).toContain('legacy parent 777 is still alive')
    expect(retire).toHaveBeenCalledTimes(1)
    expect(spawns).toBe(0)
    expect(supervisor.lastFailure()?.code).toBe('GATEWAY_IN_USE')
    await supervisor.stop()
  })

  it('does not spawn when retirement reports success but the port remains occupied', async () => {
    let spawns = 0
    const retire = vi.fn(async () => ({ ok: true as const, pid: 5151, alreadyExited: false }))
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => 'listening',
        healthProbe: async () => ({ ok: true, backend: { pid: 5151 } }),
        retireLegacyGateway: retire,
        spawnGateway: () => {
          spawns += 1
          return fakeChild()
        },
      }),
    )
    const result = await supervisor.ensureReady()
    expect(result.ok).toBe(false)
    expect(result.failure?.code).toBe('GATEWAY_IN_USE')
    expect(result.failure?.root_cause).toContain('still occupies')
    expect(retire).toHaveBeenCalledTimes(1)
    expect(spawns).toBe(0)
    await supervisor.stop()
  })

  it('maps a thrown retirement probe to GATEWAY_IN_USE without spawning', async () => {
    let spawns = 0
    const retire = vi.fn(async () => {
      throw new Error('cim unavailable')
    })
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => 'listening',
        healthProbe: async () => ({ ok: true, backend: { pid: 5151 } }),
        retireLegacyGateway: retire,
        spawnGateway: () => {
          spawns += 1
          return fakeChild()
        },
      }),
    )
    const result = await supervisor.ensureReady()
    expect(result.ok).toBe(false)
    expect(result.failure).toMatchObject({
      code: 'GATEWAY_IN_USE',
      evidence: { legacyRetirement: { code: 'legacy_reclaim_failed' } },
    })
    expect(result.failure?.root_cause).toContain('cim unavailable')
    expect(spawns).toBe(0)
    await supervisor.stop()
  })

  it('waits for an in-flight legacy retirement on stop and never spawns afterward', async () => {
    let release: (value: { ok: true; pid: number; alreadyExited: boolean }) => void = () => {}
    let spawns = 0
    const retire = vi.fn(
      () =>
        new Promise<{ ok: true; pid: number; alreadyExited: boolean }>((resolve) => {
          release = resolve
        }),
    )
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => 'listening',
        healthProbe: async () => ({ ok: true, backend: { pid: 5151 } }),
        retireLegacyGateway: retire,
        spawnGateway: () => {
          spawns += 1
          return fakeChild()
        },
      }),
    )
    const ensuring = supervisor.ensureReady()
    await vi.waitFor(() => expect(retire).toHaveBeenCalledTimes(1))
    let stopped = false
    const stopping = supervisor.stop().then(() => {
      stopped = true
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(stopped).toBe(false)
    release({ ok: true, pid: 5151, alreadyExited: false })
    await stopping
    expect((await ensuring).ok).toBe(false)
    expect(stopped).toBe(true)
    expect(spawns).toBe(0)
  })

  it('restarts once after two watchdog misses and returns to ready', async () => {
    const clock = makeClock()
    let listening = false
    let healthy = true
    let spawns = 0
    const killed: GatewayChild[] = []
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => (listening ? 'listening' : 'free'),
        healthProbe: async () =>
          listening && healthy ? { ok: true, gateway: { hostId: SELF_HOST } } : null,
        spawnGateway: () => {
          spawns += 1
          listening = true
          healthy = true
          return fakeChild()
        },
        killTree: async (child) => {
          killed.push(child)
          listening = false
        },
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
      }),
    )

    expect(await supervisor.ensureReady()).toEqual({ ok: true, adopted: false })
    expect(spawns).toBe(1)
    expect(clock.pending(15000)).toBe(1)

    // The Gateway stops answering /health but keeps its listener.
    healthy = false
    await clock.fire(15000)
    expect(spawns).toBe(1)

    await clock.fire(15000)
    await vi.waitFor(() => expect(spawns).toBe(2))
    expect(killed).toHaveLength(1)
    expect(supervisor.lastFailure()).toBeNull()
    expect((await supervisor.ensureReady()).ok).toBe(true)
  })

  it('arms the 15s watchdog without an explicit ensureReady (autoStart=false)', async () => {
    const clock = makeClock()
    const supervisor = createSupervisor(
      makeDeps({ setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout }),
    )
    // alpha.1 registered the watchdog unconditionally; autoStart only controls the
    // initial ensure, not the health-maintenance loop.
    expect(clock.pending(15000)).toBe(1)
    await supervisor.stop()
    expect(clock.pending(15000)).toBe(0)
  })

  it('retries the spawn once during the readiness window when the port lags', async () => {
    let listening = false
    let spawns = 0
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => (listening ? 'listening' : 'free'),
        healthProbe: async () => (listening ? { ok: true, gateway: { hostId: SELF_HOST } } : null),
        spawnGateway: () => {
          spawns += 1
          // The first spawn loses the port race; the retry at the sixth probe wins.
          if (spawns === 2) listening = true
          return fakeChild()
        },
      }),
    )

    expect(await supervisor.ensureReady()).toEqual({ ok: true, adopted: false })
    expect(spawns).toBe(2)
  })

  it('does not reset the restart budget on a normal tool ensure success', async () => {
    resetGatewayRestartBudget()
    noteGatewayRestartFailure(0)
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => 'listening',
        healthProbe: async () => ({ ok: true, gateway: { hostId: SELF_HOST } }),
      }),
    )
    expect(await supervisor.ensureReady()).toEqual({ ok: true, adopted: true })
    expect(gatewayRestartState().failures).toBe(1)
    await supervisor.stop()
  })

  it('adopts a recovered health endpoint instead of killing the owned child at the retry point', async () => {
    let healthCalls = 0
    let spawns = 0
    let killed = 0
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => 'free',
        healthProbe: async () => {
          healthCalls += 1
          return healthCalls >= 7 ? { ok: true, gateway: { hostId: SELF_HOST } } : null
        },
        spawnGateway: () => {
          spawns += 1
          return fakeChild()
        },
        killTree: async () => {
          killed += 1
        },
      }),
    )
    expect(await supervisor.ensureReady()).toEqual({ ok: true, adopted: false })
    expect(spawns).toBe(1)
    expect(killed).toBe(0)
    await supervisor.stop()
  })

  it('cleans up the owned child before returning when the restart budget is exhausted', async () => {
    const NOW = 10_000_000
    const clock = makeClock()
    let listening = false
    let healthy = true
    let spawns = 0
    const killed: GatewayChild[] = []
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => (listening ? 'listening' : 'free'),
        healthProbe: async () =>
          listening && healthy ? { ok: true, gateway: { hostId: SELF_HOST } } : null,
        spawnGateway: () => {
          spawns += 1
          listening = true
          healthy = true
          return fakeChild()
        },
        killTree: async (child) => {
          killed.push(child)
          listening = false
        },
        now: () => NOW,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
      }),
    )

    await supervisor.ensureReady()
    expect(spawns).toBe(1)
    for (let i = 0; i < GATEWAY_RESTART_LIMIT; i += 1) noteGatewayRestartFailure(NOW)
    expect(canRestartGateway(NOW)).toBe(false)

    healthy = false
    await clock.fire(15000)
    await clock.fire(15000)

    // Budget exhausted: no restart, but the owned, unresponsive child is still reaped.
    await vi.waitFor(() => expect(killed).toHaveLength(1))
    expect(spawns).toBe(1)
  })

  it('does not spawn after stop when stop lands during a delayed probe', async () => {
    let resolveProbe: (value: 'free' | 'listening') => void = () => {}
    const probe = new Promise<'free' | 'listening'>((resolve) => {
      resolveProbe = resolve
    })
    let spawns = 0
    const supervisor = createSupervisor(
      makeDeps({
        probePort: () => probe,
        spawnGateway: () => {
          spawns += 1
          return fakeChild()
        },
      }),
    )

    const ensure = supervisor.ensureReady()
    await new Promise((resolve) => setImmediate(resolve))
    const stopping = supervisor.stop()
    resolveProbe('free')
    await stopping
    const result = await ensure

    expect(spawns).toBe(0)
    expect(result.ok).toBe(false)
  })

  it('waits for an in-flight watchdog probe before stop resolves', async () => {
    let resolveHealth: (value: Record<string, unknown> | null) => void = () => {}
    const health = new Promise<Record<string, unknown> | null>((resolve) => {
      resolveHealth = resolve
    })
    let probing = false
    const clock = makeClock()
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => 'listening',
        healthProbe: async () => (probing ? health : { ok: true, gateway: { hostId: SELF_HOST } }),
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
      }),
    )
    await supervisor.ensureReady()
    probing = true
    await clock.fire(15000)

    let settled = false
    const stopping = supervisor.stop().then(() => {
      settled = true
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(settled).toBe(false)

    resolveHealth(null)
    await stopping
    expect(settled).toBe(true)
  })

  it('stops and waits for the owned child on uninstall', async () => {
    const order: string[] = []
    const clock = makeClock()
    let listening = false
    const child = fakeChild()
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => (listening ? 'listening' : 'free'),
        healthProbe: async () => (listening ? { ok: true, gateway: { hostId: SELF_HOST } } : null),
        spawnGateway: () => {
          listening = true
          return child
        },
        killTree: async () => {
          order.push('kill')
          // Delayed exit: stop() must wait for it, not resolve right after killTree returns.
          setTimeout(() => {
            child.exitCode = 0
            child.emitExit()
            order.push('exit')
          }, 30)
        },
        setTimeout: (handler, ms) =>
          ms >= 15000 ? clock.setTimeout(handler, ms) : setTimeout(handler, ms),
        clearTimeout: (timer) => {
          if (timer === undefined) return
          clock.clearTimeout(timer)
          clearTimeout(timer)
        },
      }),
    )

    await supervisor.ensureReady()
    expect(clock.pending(15000)).toBe(1)
    let settled = false
    const stopping = supervisor.stop().then(() => {
      settled = true
      order.push('stopped')
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(settled).toBe(false)
    expect(order).toEqual(['kill'])
    await stopping

    expect(order).toEqual(['kill', 'exit', 'stopped'])
    expect(clock.pending(15000)).toBe(0)
  })

  it('treats a signal-killed child as gone instead of alive', async () => {
    let listening = false
    let spawns = 0
    const children: FakeChild[] = []
    const supervisor = createSupervisor(
      makeDeps({
        probePort: async () => (listening ? 'listening' : 'free'),
        healthProbe: async () => (listening ? { ok: true, gateway: { hostId: SELF_HOST } } : null),
        spawnGateway: () => {
          spawns += 1
          listening = true
          const child = fakeChild()
          children.push(child)
          return child
        },
      }),
    )

    await supervisor.ensureReady()
    const first = children[0]
    // A killed process keeps exitCode === null; only signalCode is set.
    first.signalCode = 'SIGKILL'
    first.emitExit()
    listening = false

    const result = await supervisor.ensureReady()

    expect(result).toEqual({ ok: true, adopted: false })
    expect(spawns).toBe(2)
  })
})
