import { describe, expect, it } from 'vitest'
import { createFakeContext } from '../../helpers/fake-context.js'

type Disposer = () => void | Promise<void>
interface EffectRegistrar {
  effect(fn: () => Disposer | unknown, key?: string): unknown
}
type AsyncDisposableFake = ReturnType<typeof createFakeContext> & {
  disposeAsync?: () => Promise<void>
}

function registerEffect(fake: ReturnType<typeof createFakeContext>, fn: () => Disposer): void {
  ;(fake.ctx as unknown as EffectRegistrar).effect(fn, 'dispose-test')
}

function requiredDisposeAsync(fake: AsyncDisposableFake): () => Promise<void> {
  expect(typeof fake.disposeAsync).toBe('function')
  if (typeof fake.disposeAsync !== 'function') throw new Error('disposeAsync is missing')
  return fake.disposeAsync.bind(fake)
}

describe('fake-context async disposal', () => {
  it('disposeAsync does not settle before async cleanup completes', async () => {
    const fake = createFakeContext() as AsyncDisposableFake
    let started = false
    let finished = false
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    registerEffect(fake, () => async () => {
      started = true
      await gate
      finished = true
    })
    const disposeAsync = requiredDisposeAsync(fake)
    let settled = false
    const pending = disposeAsync().then(() => {
      settled = true
    })
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(started).toBe(true)
    expect(finished).toBe(false)
    expect(settled).toBe(false)
    release()
    await pending
    expect(finished).toBe(true)
    expect(settled).toBe(true)
  })

  it('keeps synchronous dispose reverse order and synchronous compatibility', () => {
    const fake = createFakeContext()
    const order: string[] = []
    registerEffect(fake, () => () => {
      order.push('first')
    })
    registerEffect(fake, () => () => {
      order.push('second')
    })
    expect(fake.dispose()).toBeUndefined()
    expect(order).toEqual(['second', 'first'])
  })

  it('disposeAsync awaits reverse sync disposers and isolates async rejections', async () => {
    const fake = createFakeContext() as AsyncDisposableFake
    const order: string[] = []
    registerEffect(fake, () => () => {
      order.push('first-sync')
    })
    registerEffect(fake, () => async () => {
      order.push('second-reject')
      throw new Error('boom')
    })
    registerEffect(fake, () => async () => {
      order.push('third-start')
      await Promise.resolve()
      order.push('third-end')
    })
    const disposeAsync = requiredDisposeAsync(fake)
    await expect(disposeAsync()).resolves.toBeUndefined()
    expect(order).toEqual(['third-start', 'third-end', 'second-reject', 'first-sync'])
  })
})
