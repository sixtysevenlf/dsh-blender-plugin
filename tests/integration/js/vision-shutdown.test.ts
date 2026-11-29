import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { makeVisionHarness } from '../../helpers/vision-manager-harness.js'

const h = vi.hoisted(() => ({ home: '' }))
afterEach(() => {
  if (h.home) fs.rmSync(h.home, { recursive: true, force: true })
})

describe('vision shutdown', () => {
  it('rejects an in-flight request with rpc_unavailable when App.stop disposes the service', async () => {
    const harness = makeVisionHarness()
    h.home = harness.home
    harness.behavior.ops.analyze = () => {}
    const pending = harness.manager.request('analyze', {})
    const rejected = expect(pending).rejects.toMatchObject({
      code: 'rpc_unavailable',
      stage: 'vision',
      details: { reason: 'shutdown' },
    })
    await vi.waitFor(() =>
      expect(harness.child().frames.some((f) => f.op === 'analyze')).toBe(true),
    )
    await harness.manager.dispose()
    await rejected
    expect(harness.manager.status().worker.alive).toBe(false)
  })
})
