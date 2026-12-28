import { describe, expect, it } from 'vitest'
import { createHealthService } from '../../../runtime/core/observability/health.js'
import type { HealthCollector } from '../../../runtime/core/observability/health-types.js'

const collector = (name: string, collect: () => any): HealthCollector => ({
  name: name as never,
  collect,
})

describe('HealthService 6.2', () => {
  it('caches per TTL, supports fresh and aggregates warn as ready', async () => {
    let now = 1000
    let calls = 0
    const svc = createHealthService({
      clock: () => now,
      policy: { snapshotTtlMs: 1000 },
      collectors: [
        collector('events', () => {
          calls++
          return { status: 'ok', issues: [] }
        }),
        collector('logs', () => ({
          status: 'warn',
          issues: [
            {
              code: 'trajectory_write_failed',
              severity: 'warn',
              source: 'logs',
              message: 'w',
              at: now,
            },
          ],
        })),
      ],
    })
    const a = await svc.snapshot()
    const b = await svc.snapshot()
    expect(a).toBe(b)
    expect(calls).toBe(1)
    expect(a.ready).toBe(true)
    expect(a.status).toBe('ready')
    expect(a.issues[0].code).toBe('trajectory_write_failed')
    now = 2500
    await svc.snapshot()
    expect(calls).toBe(2)
    await svc.snapshot({ fresh: true })
    expect(calls).toBe(3)
  })

  it('turns throw, timeout and invalid result into health_collector_failed and stays not ready', async () => {
    const failed: string[] = []
    const svc = createHealthService({
      policy: { collectorTimeoutMs: 10 },
      logger: { error: (event: string) => failed.push(event) } as any,
      collectors: [
        collector('addon', () => {
          throw new Error('boom')
        }),
        collector('bpy', () => new Promise(() => {})),
        collector('queue', () => ({ status: 'error', issues: [] })),
      ],
    })
    const snap = await svc.snapshot()
    expect(snap.ready).toBe(false)
    expect(snap.issues.map((i) => i.code)).toEqual([
      'health_collector_failed',
      'health_collector_failed',
      'health_collector_failed',
    ])
    for (const c of snap.collectors) expect(c.status).toBe('error')
    expect(failed).toContain('health_collector_failed')
  })
})
