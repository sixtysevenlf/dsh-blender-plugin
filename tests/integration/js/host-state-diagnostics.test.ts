import { describe, expect, it } from 'vitest'
import { hostStateView } from '../../../runtime/http/host/scene-items.js'

describe('/host/state diagnostics 6.2', () => {
  it('degrades per section, preserves legacy shape, and records host_state_degraded', () => {
    const logs: unknown[] = []
    const view = hostStateView({
      engine: {
        metrics: () => {
          throw new Error('metrics down')
        },
        renderFlag: () => ({ present: true, stale: false, ageMs: 5, info: { scene: 'S' } }),
      },
      stats: { startedAt: 1 },
      jobQueue: { list: () => [{ state: 'running' }] },
      leaseView: () => {
        throw new Error('lease down')
      },
      sessionRegistry: {
        list: () => [],
        display: () => ({ enabled: false, ready: false, missing: [], reason: 'x' }),
        guiConnections: () => 0,
      },
      events: { error: (...args: unknown[]) => logs.push(args) },
    } as never)
    expect(view.ok).toBe(true)
    expect(view.diagnostics).toMatchObject({ degraded: true })
    expect((view.diagnostics as any).errors.join(' ')).toContain('metrics: metrics down')
    expect((view.channel as any).error).toBe('metrics unavailable')
    expect(view.lease).toBeNull()
    expect(view.render).toMatchObject({ busy: true, scene: 'S' })
    expect(logs.length).toBe(1)
  })
})
