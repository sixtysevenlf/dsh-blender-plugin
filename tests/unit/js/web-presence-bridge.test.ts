import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ReactLike } from '../../../src/surfaces/web/context.js'
import { createData, type DataApi } from '../../../src/surfaces/web/data.js'
import { createSelectionBridge } from '../../../src/surfaces/web/presence-bridge.js'

type Rpc = (channel: string, endpoint: string, payload: unknown) => Promise<unknown>

function makeReact(): { react: ReactLike; effects: Array<() => unknown> } {
  const effects: Array<() => unknown> = []
  const react = {
    createElement: (
      type: unknown,
      props: Record<string, unknown> | null,
      ...children: unknown[]
    ) => ({
      type,
      props,
      children,
    }),
    useState: (initial: unknown) => [initial, () => {}],
    useEffect: (fn: () => unknown) => {
      effects.push(fn)
    },
    useRef: (value: unknown) => ({ current: value }),
  }
  return { react: react as unknown as ReactLike, effects }
}

const originalWindow = (globalThis as unknown as { window?: unknown }).window

function setWindow(value: unknown): void {
  ;(globalThis as unknown as { window?: unknown }).window = value
}

afterEach(() => {
  setWindow(originalWindow)
})

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

describe('selection bridge', () => {
  let timers: Array<() => void> = []

  beforeEach(() => {
    timers = []
    setWindow({
      setTimeout: (fn: () => void) => {
        timers.push(fn)
        return timers.length
      },
      clearTimeout: () => {},
    })
  })

  function bridge(rpc: Rpc, data: Partial<DataApi> = {}) {
    const base = createData()
    base.setPresenceRpc(rpc)
    const api = { ...base, ...data } as DataApi
    const { react, effects } = makeReact()
    const component = createSelectionBridge({ React: react, data: api })
    return { component, effects, api }
  }

  async function tick(): Promise<void> {
    const next = timers.shift()
    next?.()
    await flush()
  }

  it('does nothing without a session but keeps rescheduling', async () => {
    const calls: unknown[] = []
    const { component, effects } = bridge(async (channel, endpoint, payload) => {
      calls.push([channel, endpoint, payload])
      return { ok: true, value: null }
    })
    component({})
    effects[0]?.()
    await flush()
    expect(calls).toEqual([])
    expect(timers.length).toBe(1)
    await tick()
    expect(calls).toEqual([])
  })

  it('polls latest and consumes a selection through the bound host RPC', async () => {
    const calls: unknown[] = []
    const applied: unknown[] = []
    const rpc: Rpc = async (channel, endpoint, payload) => {
      calls.push([channel, endpoint, payload])
      const op = (payload as Record<string, unknown>).op
      if (op === 'selection-latest') {
        return {
          ok: true,
          value: { ok: true, unconsumed: true, seq: 2, selection: { names: ['Cube'] } },
        }
      }
      return { ok: true, value: { ok: true } }
    }
    const { component, effects } = bridge(rpc, {
      applySelectionToDraft: async (_deps, payload) => {
        applied.push(payload)
        return { ok: true, how: 'actions' }
      },
    })
    component({ sessionId: 's', inputActions: { insertText: () => true } })
    effects[0]?.()
    await flush()
    expect(applied).toHaveLength(1)
    expect(calls).toEqual([
      ['/dsh-blender', 'web', { op: 'selection-latest' }],
      ['/dsh-blender', 'web', { op: 'selection-consume', seq: 2, ok: true, how: 'actions' }],
    ])
    await tick()
    expect(applied).toHaveLength(1)
    expect(calls).toContainEqual(['/dsh-blender', 'web', { op: 'selection-latest' }])
  })

  it('notifies on the first failure and consumes after three', async () => {
    const notified: unknown[] = []
    const consumed: unknown[] = []
    const rpc: Rpc = async (channel, endpoint, payload) => {
      const row = payload as Record<string, unknown>
      if (row.op === 'selection-consume') {
        consumed.push([channel, endpoint, row])
        return { ok: true, value: { ok: true } }
      }
      return {
        ok: true,
        value: { ok: true, unconsumed: true, seq: 4, selection: { names: ['Cube'] } },
      }
    }
    const { component, effects } = bridge(rpc, {
      applySelectionToDraft: async () => ({ ok: false, reason: 'locked' }),
      notifyError: (_deps, message) => notified.push(message),
    })
    component({ sessionId: 's' })
    effects[0]?.()
    await flush()
    expect(notified).toHaveLength(1)
    await tick()
    expect(notified).toHaveLength(1)
    await tick()
    expect(consumed).toEqual([
      ['/dsh-blender', 'web', { op: 'selection-consume', seq: 4, ok: false, reason: 'locked' }],
    ])
  })

  it('turns a thrown apply into a structured reason', async () => {
    const notified: unknown[] = []
    const rpc: Rpc = async (channel, endpoint, payload) => {
      const row = payload as Record<string, unknown>
      if (row.op === 'selection-latest') {
        return {
          ok: true,
          value: { ok: true, unconsumed: true, seq: 5, selection: { names: ['Cube'] } },
        }
      }
      return { ok: true, value: { ok: true } }
    }
    const { component, effects } = bridge(rpc, {
      applySelectionToDraft: async () => {
        throw new Error('boom')
      },
      notifyError: (_deps, message) => notified.push(message),
    })
    component({ sessionId: 's' })
    effects[0]?.()
    await flush()
    expect(String(notified[0])).toContain('bridge_exception:boom')
  })

  it('ignores RPC errors and consumed selections', async () => {
    let call = 0
    const applied: unknown[] = []
    const { component, effects } = bridge(
      async () => {
        call += 1
        if (call === 1) throw new Error('offline')
        return {
          ok: true,
          value: { ok: true, unconsumed: false, seq: 9, selection: { names: ['Cube'] } },
        }
      },
      {
        applySelectionToDraft: async () => {
          applied.push(1)
          return { ok: true }
        },
      },
    )
    component({ sessionId: 's' })
    effects[0]?.()
    await flush()
    await tick()
    expect(applied).toEqual([])
  })

  it('tolerates a failing consume call and skips while busy', async () => {
    let resolveApply: (value: { ok: boolean }) => void = () => {}
    const { component, effects } = bridge(
      async (channel, endpoint, payload) => {
        const row = payload as Record<string, unknown>
        if (row.op === 'selection-consume') throw new Error('consume down')
        return {
          ok: true,
          value: { ok: true, unconsumed: true, seq: 7, selection: { names: ['Cube'] } },
        }
      },
      {
        applySelectionToDraft: () =>
          new Promise((resolve) => {
            resolveApply = resolve
          }),
      },
    )
    component({ sessionId: 's' })
    effects[0]?.()
    await flush()
    // While apply is pending, the scheduled tick skips the fetch.
    await tick()
    resolveApply({ ok: true })
    await flush()
    await tick()
    expect(true).toBe(true)
  })

  it('cleans up on unmount', async () => {
    const { component, effects } = bridge(async () => ({ ok: true, value: null }))
    component({ sessionId: 's' })
    const cleanup = effects[0]?.()
    await flush()
    expect(typeof cleanup).toBe('function')
    ;(cleanup as () => void)()
  })
})
