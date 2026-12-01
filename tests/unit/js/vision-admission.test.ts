import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { MAX_PENDING_VISION } from '../../../runtime/vision/manager.js'
import { makeVisionHarness } from '../../helpers/vision-manager-harness.js'
import type { FakeChild } from '../../helpers/vision-manager-harness.js'

const h = vi.hoisted(() => ({ home: '' }))
afterEach(async () => {
  vi.useRealTimers()
  if (h.home) fs.rmSync(h.home, { recursive: true, force: true })
})

describe('vision admission', () => {
  it('rejects the 9th cold-start request while the worker handshake is held', async () => {
    const harness = makeVisionHarness()
    h.home = harness.home
    let held: FakeChild | null = null
    harness.behavior.onHello = (frame, child) => {
      held = child
      ;(child as unknown as { heldFrame?: unknown }).heldFrame = frame
      return true
    }
    harness.behavior.ops.analyze = (frame, c) =>
      c.reply({ id: frame.id, ok: true, result: { ok: 1 } })
    const pending = Array.from({ length: MAX_PENDING_VISION }, (_, i) =>
      harness.manager.request('analyze', { i }),
    )
    await vi.waitFor(() => expect(held).not.toBeNull())
    const child = held as unknown as FakeChild
    await expect(harness.manager.request('analyze', { extra: true })).rejects.toMatchObject({
      code: 'vision_busy',
    })
    expect(child.frames).toHaveLength(1)
    const frame = (child as unknown as { heldFrame: Record<string, unknown> }).heldFrame
    child.reply({ id: frame.id, ok: true, result: { protocolVersion: 1 } })
    await Promise.all(pending)
    await harness.manager.dispose()
  })

  it('rejects the 9th in-flight request before writing stdin and recovers after drain', async () => {
    const harness = makeVisionHarness()
    h.home = harness.home
    harness.behavior.ops.analyze = () => {}
    const pending = Array.from({ length: MAX_PENDING_VISION }, (_, i) =>
      harness.manager.request('analyze', { i }),
    )
    await vi.waitFor(() => {
      expect(harness.child().frames.filter((f) => f.op === 'analyze')).toHaveLength(
        MAX_PENDING_VISION,
      )
    })
    const framesBefore = harness.child().frames.length
    await expect(harness.manager.request('analyze', { extra: true })).rejects.toMatchObject({
      code: 'vision_busy',
      stage: 'vision',
      retryable: true,
    })
    expect(harness.child().frames).toHaveLength(framesBefore)

    for (const frame of harness.child().frames) {
      if (frame.op === 'analyze') harness.child().reply({ id: frame.id, ok: true, result: {} })
    }
    await Promise.all(pending)
    harness.behavior.ops.analyze = (frame, c) =>
      c.reply({ id: frame.id, ok: true, result: { ok: 1 } })
    await expect(harness.manager.request('analyze', {})).resolves.toEqual({ ok: 1 })
    await harness.manager.dispose()
  })
})
