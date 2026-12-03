import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { makeVisionHarness } from '../../helpers/vision-manager-harness.js'

const h = vi.hoisted(() => ({ home: '' }))
afterEach(async () => {
  vi.useRealTimers()
  if (h.home) fs.rmSync(h.home, { recursive: true, force: true })
})

describe('vision writer backpressure', () => {
  it('waits for drain and times out a stuck stdin write', async () => {
    vi.useFakeTimers()
    const harness = makeVisionHarness()
    h.home = harness.home
    harness.behavior.ops.analyze = () => {}
    harness.behavior.onHello = (frame, child) => {
      child.reply({ id: frame.id, ok: true, result: { protocolVersion: 1 } })
      child.writeResult = false
      return true
    }
    const pending = harness.manager.request('analyze', {})
    const rejected = expect(pending).rejects.toMatchObject({ code: 'vision_worker_timeout' })
    await vi.waitFor(() =>
      expect(harness.child().frames.some((f) => f.op === 'analyze')).toBe(true),
    )
    await vi.advanceTimersByTimeAsync(5_000)
    await rejected
    await harness.manager.dispose()
  })
})
