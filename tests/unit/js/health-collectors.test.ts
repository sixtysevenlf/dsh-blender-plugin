import { describe, expect, it } from 'vitest'
import {
  createAddonCollector,
  createBpyCollector,
  createEngineCollector,
  createEventsCollector,
  createHttpCollector,
  createLogsCollector,
  createQueueCollector,
  createWorkersCollector,
} from '../../../runtime/core/observability/collectors.js'
import { BpyEvidenceCache } from '../../../runtime/core/observability/bpy-evidence.js'
import { createObservationRegistry } from '../../../runtime/http/observation.js'

describe('health collectors 6.2', () => {
  it('addon ready overrides history; rejected without ready fails handshake', async () => {
    const ready = createAddonCollector({
      addonGateway: {
        instances: [{ instanceId: 'i1', ready: true }],
        handshakeHistory: [{ reason: 'old' }],
      },
    })
    expect((await ready.collect()).status).toBe('ok')
    const bad = createAddonCollector({
      addonGateway: { instances: [], lastHandshakeError: { code: 'bad', reason: 'nope' } },
    })
    const res = await bad.collect()
    expect(res.issues[0].code).toBe('addon_handshake_failed')
    const none = await createAddonCollector({ addonGateway: { instances: [] } }).collect()
    expect(none.issues[0].code).toBe('addon_not_ready')
  })

  it('bpy reads only cache, preserves in-flight ok, rejects stale/mismatch/failed', async () => {
    const nowObj = { value: 1000 }
    const cache = new BpyEvidenceCache({ clock: () => nowObj.value })
    const gateway = { instances: [{ instanceId: 'i1', ready: true }] }
    const col = createBpyCollector({
      bpyEvidence: cache,
      addonGateway: gateway,
      clock: () => nowObj.value,
    })
    expect((await col.collect()).issues[0].evidence?.reason).toBe('missing')
    cache.begin('i1')
    cache.finish('i1', { ok: true, source: 'test' })
    expect((await col.collect()).status).toBe('ok')
    nowObj.value = 1000 + 31000
    expect((await col.collect()).issues[0].evidence?.reason).toBe('stale')
    cache.begin('i1')
    expect((await col.collect()).status).toBe('ok')
    cache.finish('i1', { ok: false, error: 'x' })
    expect((await col.collect()).issues[0].evidence?.reason).toBe('not_ready')
    cache.clear()
    cache.finish('old', { ok: true, source: 'old' })
    expect((await col.collect()).issues[0].code).toBe('bpy_not_ready')
    expect((await col.collect()).issues[0].evidence?.reason).toBe('not_ready')
  })

  it('engine/queue/workers/events/http/logs detect stalls and degrade', async () => {
    const now = 100_000
    const eng = await createEngineCollector({
      clock: () => now,
      engineInflight: [{ startedAt: 1000, timeoutMs: 5000, type: 'x' }],
    }).collect()
    expect(eng.issues[0].code).toBe('engine_inflight_overdue')
    const qcol = createQueueCollector({
      clock: () => now,
      queue: {
        stats: () => ({
          queued: 2,
          assigned: 0,
          running: 0,
          capacity: { pending: 4, gpu: 0, cpu: 0 },
          oldestQueuedAt: 1000,
        }),
      } as any,
    })
    expect((await qcol.collect()).issues[0].code).toBe('queue_stalled')
    const wcol = createWorkersCollector({
      clock: () => now,
      workers: [
        { name: 'w', state: 'exited' },
        { name: 's', state: 'starting', startedAt: 1, startDeadlineAt: 2 },
      ],
    })
    const wres = await wcol.collect()
    expect(wres.issues.map((i) => i.code)).toEqual(['worker_dead', 'worker_start_stalled'])
    expect(
      (await createEventsCollector({ eventLoopLagSample: { p99: 600, max: 700 } } as any).collect())
        .issues[0].code,
    ).toBe('event_loop_lag')
    const reg = createObservationRegistry()
    reg.register({
      requestId: 'r1',
      method: 'GET',
      route: 'frame',
      startedAt: 0,
      lastProgressAt: 0,
      streaming: false,
      hbMs: null,
    })
    expect(
      (await createHttpCollector({ clock: () => 400000, observations: reg }).collect()).issues[0]
        .code,
    ).toBe('http_request_stalled')
    const lcol = createLogsCollector({
      logger: { status: () => ({ ready: false, degraded: true, lastError: 'e', dir: 'd' }) } as any,
      addonGateway: { instances: [{ instanceId: 'i', logState: { degraded: true } }] },
      trajectoryWriteFailures: 1,
    })
    const lres = await lcol.collect()
    expect(lres.issues.map((i) => i.code)).toEqual([
      'log_writer_degraded',
      'addon_log_degraded',
      'trajectory_write_failed',
    ])
    expect(lres.issues[2].severity).toBe('warn')
  })
})
