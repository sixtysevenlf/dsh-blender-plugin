import { describe, expect, it } from 'vitest'
import { createProcessSupervisor } from '../../../runtime/capabilities/process-supervisor.js'
import { createEngine } from '../../../runtime/core/engine/index.js'
import { createEngineContext } from '../../../runtime/core/engine/context.js'
import { createEngineMetrics, installAddonSend } from '../../../runtime/core/engine/lifecycle.js'
import { GatewayChannelError } from '../../../runtime/transport/addon-ws.js'
import type { AddonClient } from '../../../runtime/transport/probes.js'
import type { VisionService } from '../../../runtime/vision/service.js'
import type { EventLogger } from '../../../shared/observability/types.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fakeLogger(): {
  logger: EventLogger
  events: Array<{ level: string; event: string; fields: Record<string, unknown> }>
} {
  const events: Array<{ level: string; event: string; fields: Record<string, unknown> }> = []
  const make = (): EventLogger => ({
    debug: (event, fields) => events.push({ level: 'debug', event, fields: fields || {} }),
    info: (event, fields) => events.push({ level: 'info', event, fields: fields || {} }),
    warn: (event, fields) => events.push({ level: 'warn', event, fields: fields || {} }),
    error: (event, fields) => events.push({ level: 'error', event, fields: fields || {} }),
    child: () => make(),
    whenReady: async () => true,
    flush: async () => true,
    close: async () => {},
    status: () => ({
      service: 'gateway',
      level: 'debug',
      ready: true,
      degraded: false,
      dir: null,
      file: null,
      maxBytes: 1024,
      keep: 1,
      lastError: null,
    }),
  })
  return { logger: make(), events }
}

const renderIdle = () => ({ present: false, stale: true, ageMs: null, info: null })

function failingAddon(error: unknown): AddonClient {
  return {
    ensure: async () => {},
    send: async () => {
      throw error
    },
    close: () => {},
  }
}

describe('engine structured addon failure classification', () => {
  it('keeps bpy/plain errors with socket/closed text as business failures (no regex misclassification)', async () => {
    const addon = {
      send: async () => {
        throw new Error('bpy script says socket closed and ECONNRESET')
      },
    } as unknown as AddonClient
    const metrics = createEngineMetrics()
    installAddonSend(addon, metrics, renderIdle)
    const err = (await addon.send('execute_code').catch((e) => e)) as any
    expect(err.kind).toBe('execution')
    expect(metrics.timeouts).toBe(0)
    expect(metrics.lastDiagnosis).toBeNull()
    expect(metrics.lastError).toContain('socket closed')
  })

  it('classifies ambiguous_instance and timeout structurally with injected logger and preserve error IDs', async () => {
    const { logger, events } = fakeLogger()
    const ambiguous = new GatewayChannelError(
      'transport',
      'ambiguous_instance',
      'ambiguous instance',
      {
        instanceId: 'inst-amb',
        instanceIds: ['inst-amb'],
      } as never,
    )
    const metrics = createEngineMetrics()
    const addon = failingAddon(ambiguous) as AddonClient & { instances: unknown[] }
    addon.instances = [
      {
        instanceId: 'inst-amb',
        kind: 'user-gui',
        version: '2.2.0',
        protocol: 13,
        project: '',
        capabilities: [],
        ready: true,
        connectedAt: 1,
        lastSeen: 1,
        epoch: 1,
      },
    ]
    installAddonSend(addon, metrics, renderIdle, logger, () => 12345)
    const err = (await addon.send('get_scene_info').catch((e) => e)) as any
    expect(err.diagnosis).toBeTruthy()
    expect(metrics.timeouts).toBe(1)
    expect(metrics.lastOutcome).toBe('transport_error')
    const event = events.find((e) => e.event === 'addon_request_failed')
    expect(event).toBeTruthy()
    expect(event!.fields).toMatchObject({ errorCode: 'ambiguous_instance', stage: 'transport' })
    expect(event!.fields.instanceId).toBeTruthy()

    const timeoutErr = new GatewayChannelError('addon', 'addon_timeout', 'addon timeout', {
      requestId: 'ctx-engine-1',
      addonRequestId: 'req-wire-1',
      instanceId: 'inst-engine',
      retryable: true,
      fix: 'retry',
    } as never)
    const timeoutAddon = failingAddon(timeoutErr) as AddonClient & { instances: unknown[] }
    timeoutAddon.instances = [
      {
        instanceId: 'inst-engine',
        kind: 'user-gui',
        version: '2.2.0',
        protocol: 13,
        project: '',
        capabilities: [],
        ready: true,
        connectedAt: 1,
        lastSeen: 1,
        epoch: 1,
      },
    ]
    const metrics2 = createEngineMetrics()
    const { logger: logger2, events: events2 } = fakeLogger()
    installAddonSend(timeoutAddon, metrics2, renderIdle, logger2, () => 222)
    const err2 = (await timeoutAddon.send('ping').catch((e) => e)) as any
    expect(err2.diagnosis).toBeTruthy()
    expect(metrics2.lastOutcome).toBe('timeout')
    const event2 = events2.find((e) => e.event === 'addon_request_failed')
    expect(event2?.fields).toMatchObject({
      requestId: 'ctx-engine-1',
      addonRequestId: 'req-wire-1',
      instanceId: 'inst-engine',
      errorCode: 'addon_timeout',
      outcome: 'timeout',
    })
  })

  it('preserves last failure diagnosis when a later call succeeds', async () => {
    let fail = true
    const addon = {
      ensure: async () => {},
      send: async () => {
        if (fail) throw new GatewayChannelError('transport', 'no_addon', 'no addon connected')
        return { ok: true }
      },
      close: () => {},
    } as unknown as AddonClient
    const metrics = createEngineMetrics()
    installAddonSend(addon, metrics, renderIdle)
    await addon.send('ping').catch(() => {})
    expect(metrics.lastError).toContain('no addon')
    const diag = metrics.lastDiagnosis
    fail = false
    await addon.send('ping')
    expect(metrics.lastError).toContain('no addon')
    expect(metrics.lastDiagnosis).toBe(diag)
    expect(metrics.lastErrorAt).not.toBeNull()
    expect(metrics.lastOutcome).toBe('success')
  })
})

describe('production engine composition receives logger/clock', () => {
  it('createEngineContext and createEngine wire injected logger/clock into engine addon events', async () => {
    const { logger } = fakeLogger()
    const home = mkdtempSync(join(tmpdir(), 'dsh-engine-obs-'))
    const supervisor = createProcessSupervisor({ homeDir: home, preflight: false })
    const vision = { op: async () => ({}) } as unknown as VisionService
    const runtime = createRuntimeEnv()
    const ctx = createEngineContext({
      addonClient: failingAddon(new Error('x')) as AddonClient,
      runtime,
      supervisor,
      vision,
      events: logger,
      clock: () => 777,
    } as never)
    expect((ctx as any).logger).toBe(logger)
    expect((ctx as any).clock()).toBe(777)

    const prod = fakeLogger()
    const prodEvents = prod.events
    const addonClient = {
      ensure: async () => {},
      send: async () => {
        const err = new GatewayChannelError(
          'transport',
          'ambiguous_instance',
          'ambiguous instance',
          {
            requestId: 'req-prod-1',
            addonRequestId: 'wire-prod-1',
            instanceId: 'inst-prod',
          } as never,
        )
        throw err
      },
      close: () => {},
      instances: [],
      list: () => [],
      notify: () => true,
      supports: () => true,
    } as unknown as AddonClient
    const engine = createEngine({ addonClient, runtime }, {
      supervisor,
      vision,
      events: prod.logger,
      clock: () => 888,
    } as never)
    await (engine.addon.send as any)('ping').catch(() => {})
    const ev = prodEvents.find((e) => e.event === 'addon_request_failed')
    expect(ev).toBeTruthy()
    expect(ev!.fields).toMatchObject({
      requestId: 'req-prod-1',
      addonRequestId: 'wire-prod-1',
      instanceId: 'inst-prod',
      errorCode: 'ambiguous_instance',
    })
  })
})
