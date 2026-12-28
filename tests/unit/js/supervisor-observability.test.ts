import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createSupervisor } from '../../../src/supervisor.js'
import type { GatewayChild, SupervisorDeps, Timer } from '../../../src/supervisor.js'
import { createHostLogger } from '../../../src/host/observability/index.js'
import { resetGatewayRestartBudget } from '../../../src/host/backend/restart.js'
import type { EventLogger, LogFields, LogLevel } from '../../../shared/observability/types.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-sup-obs-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop()!
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
  resetGatewayRestartBudget()
})

const PORT = 39877
const SELF_HOST = 'host-self'

type ObservableChild = GatewayChild & {
  emitExit(code?: number | null): void
  emitError(err: Error): void
}

function fakeChild(pid = 4242): ObservableChild {
  const exitListeners: Array<(...args: unknown[]) => void> = []
  const errorListeners: Array<(...args: unknown[]) => void> = []
  let exitCode: number | null = null
  let signalCode: NodeJS.Signals | null = null
  const child: ObservableChild = {
    pid,
    get exitCode() {
      return exitCode
    },
    get signalCode() {
      return signalCode
    },
    kill(signal?: NodeJS.Signals): boolean {
      signalCode = signal ?? 'SIGTERM'
      return true
    },
    once(event: 'exit' | 'error', listener: (...args: unknown[]) => void): ObservableChild {
      if (event === 'exit') exitListeners.push(listener)
      else errorListeners.push(listener)
      return child
    },
    emitExit(code: number | null = 0): void {
      exitCode = code
      for (const listener of exitListeners.splice(0)) listener(code, null)
    },
    emitError(err: Error): void {
      for (const listener of errorListeners.splice(0)) listener(err)
    },
  }
  return child
}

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
    async fire(ms: number): Promise<void> {
      const entry = [...timers.entries()].find(([, timer]) => timer.ms === ms)
      if (!entry) throw new Error('no timer for ' + String(ms))
      timers.delete(entry[0])
      entry[1].fn()
      for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r))
    },
  }
}

function memoryLogger(): {
  logger: EventLogger
  events: Array<{ level: LogLevel; event: string; fields: LogFields }>
} {
  const events: Array<{ level: LogLevel; event: string; fields: LogFields }> = []
  const logger: EventLogger = {
    debug: (event, fields = {}) => events.push({ level: 'debug', event, fields }),
    info: (event, fields = {}) => events.push({ level: 'info', event, fields }),
    warn: (event, fields = {}) => events.push({ level: 'warn', event, fields }),
    error: (event, fields = {}) => events.push({ level: 'error', event, fields }),
    child: () => logger,
    whenReady: async () => true,
    flush: async () => true,
    close: async () => {},
    status: () => ({
      service: 'host',
      ready: true,
      degraded: false,
      dir: null,
      file: null,
      level: 'info',
      maxBytes: 5000000,
      keep: 3,
      lastError: null,
    }),
  }
  return { logger, events }
}

function deps(overrides: Partial<SupervisorDeps> = {}): SupervisorDeps {
  const clock = makeClock()
  return {
    port: PORT,
    spawnGateway: () => fakeChild(),
    probePort: async () => 'free',
    healthProbe: async () => ({ ok: true, gateway: { hostId: SELF_HOST } }),
    hostId: () => SELF_HOST,
    killTree: async () => {},
    now: () => 0,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    ...overrides,
  }
}

describe('supervisor lifecycle observability', () => {
  it('records spawn and exit events with port/pid into the injected logger', async () => {
    const { logger, events } = memoryLogger()
    const child = fakeChild(5555)
    const supervisor = createSupervisor(
      deps({
        spawnGateway: () => child,
        probePort: async () => 'free',
        logger,
      }),
    )
    const result = await supervisor.ensureReady()
    expect(result.ok).toBe(true)
    expect(events.some((e) => e.event === 'gateway_spawn' && e.fields.pid === 5555)).toBe(true)
    child.emitExit(1)
    expect(
      events.some(
        (e) => e.event === 'gateway_exited' && e.fields.pid === 5555 && e.fields.code === 1,
      ),
    ).toBe(true)
    await supervisor.stop()
  })

  it('records gateway_probe_failed and gateway_restart on watchdog recovery', async () => {
    const clock = makeClock()
    const { logger, events } = memoryLogger()
    let listening = false
    let healthy = true
    let spawns = 0
    const supervisor = createSupervisor(
      deps({
        probePort: async () => (listening ? 'listening' : 'free'),
        healthProbe: async () => {
          if (!(listening && healthy)) return null
          return { ok: true, gateway: { hostId: SELF_HOST } }
        },
        spawnGateway: () => {
          spawns += 1
          listening = true
          healthy = true
          return fakeChild(6000 + spawns)
        },
        killTree: async () => {
          listening = false
        },
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        logger,
      }),
    )
    expect((await supervisor.ensureReady()).ok).toBe(true)
    healthy = false
    await clock.fire(15000)
    await clock.fire(15000)
    await new Promise((r) => setTimeout(r, 20))
    expect(spawns).toBe(2)
    expect(events.some((e) => e.event === 'gateway_probe_failed')).toBe(true)
    expect(events.some((e) => e.event === 'gateway_restart' && e.fields.port === PORT)).toBe(true)
    await supervisor.stop()
  })

  it('records typed probe failures with reason/http/duration/requestId and readable lastFailure', async () => {
    const clock = makeClock()
    const { logger, events } = memoryLogger()
    const child = fakeChild(8100)
    const supervisor = createSupervisor(
      deps({
        spawnGateway: () => child,
        probePort: async () => 'free',
        healthProbe: async () => ({
          ok: false,
          reason: 'malformed',
          httpStatus: 200,
          contentType: 'text/html',
          rawExcerpt: '<html>bad</html>',
          parseError: 'bad json',
          durationMs: 12,
          requestId: 'req-probe-1',
        }),
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        logger,
      }),
    )
    const result = await supervisor.ensureReady()
    expect(result.ok).toBe(false)
    const probe = events.find((e) => e.event === 'gateway_probe_failed')
    expect(probe).toMatchObject({
      fields: {
        reason: 'malformed',
        httpStatus: 200,
        contentType: 'text/html',
        requestId: 'req-probe-1',
      },
    })
    expect(String(probe?.fields.rawExcerpt)).toContain('bad')
    const last = supervisor.lastFailure() as Record<string, unknown> | null
    expect(last).toBeTruthy()
    expect(String(last?.root_cause)).toMatch(/malformed|无法解析|响应/)
    expect((last?.evidence as Record<string, unknown>).requestId).toBe('req-probe-1')
    await supervisor.stop()
  })

  it('writes supervisor events to the real Host logger JSONL', async () => {
    const home = tempDir()
    const logger = createHostLogger({ home })
    expect(await logger.whenReady(5000)).toBe(true)
    const child = fakeChild(7777)
    const supervisor = createSupervisor(
      deps({
        spawnGateway: () => child,
        probePort: async () => 'free',
        healthProbe: async () => ({ ok: true, gateway: { hostId: SELF_HOST } }),
        logger,
      }),
    )
    await supervisor.ensureReady()
    child.emitExit(2)
    await logger.flush(3000)
    await supervisor.stop()
    await logger.close(3000)
    const dir = path.join(home, 'logs', 'host')
    const lines = readdirSync(dir)
      .filter((f) => f.endsWith('.log'))
      .flatMap((f) => readFileSync(path.join(dir, f), 'utf8').trimEnd().split('\n'))
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(lines.find((e) => e.event === 'gateway_spawn')).toMatchObject({
      service: 'host',
      pid: expect.any(Number),
      port: PORT,
    })
    expect(lines.find((e) => e.event === 'gateway_exited')).toMatchObject({
      service: 'host',
      code: 2,
    })
  })
})
