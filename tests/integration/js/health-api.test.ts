import { afterEach, describe, expect, it } from 'vitest'
import { startBackend } from '../../helpers/backend'

const closers: Array<() => Promise<void>> = []
afterEach(async () => {
  while (closers.length) await closers.pop()!()
})

describe('health/status diagnostics API 6.2', () => {
  it('serves read-only health, metrics snapshot and merged status readiness', async () => {
    const backend = await startBackend()
    closers.push(() => backend.stop())
    const health = await backend.get('/health')
    expect(health.json.ok).toBe(true)
    expect(health.json.live).toBe(true)
    expect(typeof health.json.ready).toBe('boolean')
    expect(typeof health.json.status).toBe('string')
    expect(health.json.readiness).toMatchObject({ ready: health.json.ready })
    expect(Array.isArray(health.json.issues)).toBe(true)
    expect(Array.isArray(health.json.collectors)).toBe(true)
    const status = await backend.get('/status')
    expect(status.json.ok).toBe(true)
    expect(status.json.ready).toBe(status.json.readiness.ready)
    expect(status.json.issues).toEqual(status.json.diagnostics.health.issues)
    expect(Object.keys(status.json.diagnostics.metrics).sort()).toEqual(['collectedAt', 'metrics'])
    expect(Array.isArray(status.json.diagnostics.metrics.metrics)).toBe(true)
  })
})
