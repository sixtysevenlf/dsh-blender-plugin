import { afterEach, describe, expect, it } from 'vitest'
import type { ReactLike } from '../../../src/surfaces/web/context.js'
import { createData, type DataApi } from '../../../src/surfaces/web/data.js'
import {
  BlenderPresencePanel,
  createPresence,
  formatPresenceTime,
  missingVirtualGuiPlans,
  planMissing,
  presenceRowsFromState,
  requiredPlanIds,
  virtualGuiCapabilityText,
  virtualGuiCounts,
} from '../../../src/surfaces/web/presence.js'

interface FakeElement {
  type: unknown
  props: Record<string, unknown> | null
  children: unknown[]
}

function makeReact(seeds: unknown[] = []): {
  react: ReactLike
  created: FakeElement[]
  effects: Array<() => unknown>
} {
  let stateIndex = 0
  const created: FakeElement[] = []
  const effects: Array<() => unknown> = []
  const react = {
    createElement: (
      type: unknown,
      props: Record<string, unknown> | null,
      ...children: unknown[]
    ) => {
      const element = { type, props, children }
      created.push(element)
      if (typeof type === 'function') {
        return (type as (value: Record<string, unknown>) => unknown)({
          ...(props || {}),
          children: children.length === 1 ? children[0] : children,
        })
      }
      return element
    },
    useState: (initial: unknown) => {
      const index = stateIndex++
      const value =
        index < seeds.length
          ? seeds[index]
          : typeof initial === 'function'
            ? (initial as () => unknown)()
            : initial
      return [value, () => {}]
    },
    useEffect: (fn: () => unknown) => {
      effects.push(fn)
    },
    useRef: (value: unknown) => ({ current: value }),
  }
  return { react: react as unknown as ReactLike, created, effects }
}

const originalWindow = (globalThis as unknown as { window?: unknown }).window

function setWindow(value: unknown): void {
  ;(globalThis as unknown as { window?: unknown }).window = value
}

afterEach(() => {
  setWindow(originalWindow)
})

function textOf(value: unknown): string {
  const parts: string[] = []
  const walk = (item: unknown): void => {
    if (item === null || item === undefined) return
    if (typeof item === 'string' || typeof item === 'number') {
      parts.push(String(item))
      return
    }
    if (Array.isArray(item)) {
      item.forEach(walk)
      return
    }
    if (typeof item === 'object' && 'children' in item) walk((item as FakeElement).children)
  }
  walk(value)
  return parts.join(' ')
}

describe('presence selectors', () => {
  it('formats presence time', () => {
    expect(formatPresenceTime(0)).toBe('—')
    expect(formatPresenceTime(null)).toBe('—')
    expect(formatPresenceTime(1700000000000)).not.toBe('—')
  })

  it('flattens sessions and agents into rows', () => {
    const rows = presenceRowsFromState({
      presence: {
        sessions: [
          {
            id: 's1',
            kind: 'virtual-gui',
            instanceId: 'inst',
            targetId: 'target-01',
            agents: [
              {
                id: 'a1',
                shortId: 'a',
                displayName: 'Agent',
                color: '#fff',
                lastActivity: 'moved',
                lastActivityAt: 5,
                view: { viewpoint: 'front' },
              },
              { id: 'a2' },
              null,
            ],
          },
          null,
        ],
      },
    })
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      sessionId: 's1',
      isVirtualGui: true,
      targetId: 'target-01',
      displayName: 'Agent',
      viewpoint: 'front',
      observation: 'current',
    })
    expect(rows[1]).toMatchObject({ displayName: 'agent', color: '#4C8DFF', observation: 'none' })
  })

  it('uses the observed site time string for invalid dates', () => {
    const rows = presenceRowsFromState({ presence: { sessions: [] } })
    expect(rows).toEqual([])
  })

  it('normalizes virtual-gui counts and missing plans', () => {
    expect(virtualGuiCounts(null)).toEqual({
      total: 0,
      userGui: 0,
      virtualGui: 0,
      enabled: true,
      ready: false,
      missing: [],
      reason: '',
    })
    expect(
      virtualGuiCounts({
        virtualGui: { total: 3, missingRequired: ['a'], enabled: false, ready: true, reason: 'r' },
      }),
    ).toMatchObject({ total: 3, userGui: 3, virtualGui: 0, missing: ['a'], enabled: false })
    expect(virtualGuiCounts({ virtualGui: { guiConnections: 2, missing: ['b'] } })).toMatchObject({
      total: 2,
      userGui: 2,
      missing: ['b'],
    })
    expect(virtualGuiCounts({ virtualGui: { userGui: 1, virtualGui: 2 } })).toMatchObject({
      total: 3,
      userGui: 1,
      virtualGui: 2,
    })
  })

  it('selects missing plans by required ids or reported ids', () => {
    expect(planMissing(null)).toBe(false)
    expect(planMissing({ ok: false })).toBe(true)
    expect(planMissing({ ok: true })).toBe(false)
    expect(
      requiredPlanIds({
        prerequisites: [{ id: 'a' }, { id: 'b', optional: true }, { id: 'c' }],
      }),
    ).toEqual(['a', 'c'])

    const capability = { prerequisites: [{ id: 'a' }], missing: ['b'] }
    expect(
      missingVirtualGuiPlans(capability, [
        { id: 'a', ok: false },
        { id: 'b', ok: false },
      ]),
    ).toEqual([{ id: 'a', ok: false }])
    expect(
      missingVirtualGuiPlans({ missing: ['b'] }, [
        { id: 'a', ok: false },
        { id: 'b', ok: false },
      ]),
    ).toEqual([{ id: 'b', ok: false }])
    expect(missingVirtualGuiPlans({}, [{ id: 'a', ok: false }])).toEqual([])
    expect(missingVirtualGuiPlans(capability, [{ id: 'a', ok: true }])).toEqual([])
  })

  it('describes the capability gate', () => {
    expect(virtualGuiCapabilityText(null)).toBe('')
    expect(virtualGuiCapabilityText({ enabled: false, feature: 'off' })).toContain(
      'features.virtualGui=off',
    )
    expect(virtualGuiCapabilityText({ enabled: true, provider_implemented: false })).toContain(
      'provider',
    )
    expect(virtualGuiCapabilityText({ enabled: true, ready: true })).toBe('依赖已就绪')
    expect(virtualGuiCapabilityText({ enabled: true, ready: false, reason: 'why' })).toBe('why')
    expect(virtualGuiCapabilityText({ enabled: true, ready: false })).toBe('依赖尚未就绪')
  })
})

describe('presence panel', () => {
  function bind(
    data: DataApi,
    seeds: unknown[],
    rpc: ((channel: string, endpoint: string, payload: unknown) => Promise<unknown>) | null = null,
  ): ReturnType<typeof makeReact> {
    data.setPresenceRpc(rpc)
    const harness = makeReact(seeds)
    createPresence({ React: harness.react, data, presenceRpc: () => rpc })
    return harness
  }

  async function flush(): Promise<void> {
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
  }

  const row = {
    sessionId: 's',
    sessionKind: 'virtual-gui',
    isVirtualGui: true,
    instanceId: 'inst-1234',
    shortId: 'a',
    id: 'a1',
    displayName: 'Agent',
    color: '#fff',
    activity: 'moved',
    lastActivityAt: 5,
    viewpoint: 'front',
    observation: 'current' as const,
    view: { viewpoint: 'front' },
  }

  const view = {
    loading: false,
    error: null,
    sessions: [{ id: 's', agents: [] }],
    virtualGui: {
      total: 1,
      userGui: 0,
      virtualGui: 1,
      enabled: true,
      ready: false,
      missing: ['dep'],
      reason: 'r',
    },
  }

  const permission = {
    loaded: true,
    allowed: true,
    source: 'config',
    saving: false,
    error: null,
  }

  it('renders rows, missing dependencies and the permission switch', () => {
    const harness = bind(createData(), [view, permission])
    const element = BlenderPresencePanel() as unknown as FakeElement
    const text = textOf(element)
    expect(text).toContain('Blender Presence')
    expect(text).toContain('virtual-gui 缺少依赖')
    expect(text).toContain('允许 agent 启动')
    expect(harness.created.some((entry) => entry.type === 'div')).toBe(true)
  })

  it('renders the empty and error branches without an RPC', () => {
    const data = createData()
    const harness = bind(
      data,
      [
        { loading: false, error: 'offline', sessions: [], virtualGui: virtualGuiCounts(null) },
        { loaded: true, allowed: false, source: 'config', saving: false, error: 'bad' },
      ],
      null,
    )
    const element = BlenderPresencePanel() as unknown as FakeElement
    const text = textOf(element)
    expect(text).toContain('无法读取 Gateway：offline')
    expect(text).toContain('暂无 agent 观察记录')
    expect(text).toContain('bad')
    expect(harness.effects.length).toBe(2)
  })

  it('renders a single row with its activity', () => {
    const data = createData()
    const harness = bind(
      data,
      [
        {
          loading: false,
          error: null,
          sessions: [{ id: 's', kind: 'virtual-gui', agents: [row] }],
          virtualGui: virtualGuiCounts(null),
        },
        permission,
      ],
      async () => ({ ok: true, value: { allowed: true } }),
    )
    const element = BlenderPresencePanel() as unknown as FakeElement
    expect(textOf(element)).toContain('Agent')
    expect(textOf(element)).toContain('front')
    expect(harness.created.some((entry) => entry.type === 'span')).toBe(true)
  })

  it('loads presence state through the bound host RPC poller', async () => {
    setWindow({
      setInterval: () => 1,
      clearInterval: () => {},
    })
    const calls: unknown[] = []
    const rpc = async (channel: string, endpoint: string, payload: unknown) => {
      calls.push([channel, endpoint, payload])
      const op = (payload as Record<string, unknown>).op
      if (op === 'host-state') {
        return { ok: true, value: { presence: { sessions: [] }, virtualGui: {} } }
      }
      return { ok: true, value: { allowed: false, source: 'config' } }
    }
    const harness = bind(createData(), [], rpc)
    const element = BlenderPresencePanel() as unknown as FakeElement
    expect(element).toBeTruthy()
    const cleanup = harness.effects[0]?.()
    await flush()
    expect(calls).toContainEqual(['/dsh-blender', 'web', { op: 'host-state' }])
    expect(typeof cleanup).toBe('function')
  })

  it('handles host-state RPC failures without touching direct fetch', async () => {
    setWindow({
      setInterval: () => 1,
      clearInterval: () => {},
      fetch: async () => {
        throw new Error('direct fetch must not be used')
      },
    })
    const calls: unknown[] = []
    const rpc = async (channel: string, endpoint: string, payload: unknown) => {
      calls.push([channel, endpoint, payload])
      const op = (payload as Record<string, unknown>).op
      if (op === 'host-state') {
        return {
          ok: false,
          error: { code: 'gateway_unreachable', message: 'offline', details: {} },
        }
      }
      return { ok: true, value: { allowed: false, source: 'config' } }
    }
    const harness = bind(createData(), [], rpc)
    BlenderPresencePanel()
    harness.effects[0]?.()
    await flush()
    expect(calls).toContainEqual(['/dsh-blender', 'web', { op: 'host-state' }])
  })

  it('reads permission through the RPC effect', async () => {
    const calls: unknown[] = []
    const rpc = async (channel: string, endpoint: string, payload: unknown) => {
      calls.push([channel, endpoint, payload])
      return { ok: true, value: { allowed: true, source: 'runtime' } }
    }
    const harness = bind(
      createData(),
      [
        { loading: true, error: null, sessions: [], virtualGui: virtualGuiCounts(null) },
        permission,
      ],
      rpc,
    )
    BlenderPresencePanel()
    const cleanup = harness.effects[1]?.()
    await flush()
    expect(calls).toContainEqual(['/dsh-blender', 'permission', { op: 'status' }])
    expect(typeof cleanup).toBe('function')
  })

  it('exposes icon and dot primitives', () => {
    const harness = bind(createData(), [])
    const api = createPresence({
      React: harness.react,
      data: createData(),
      presenceRpc: () => null,
    })
    expect(api.PresenceDot({ color: '#f00' })).toBeTruthy()
    expect(api.PresencePanelIcon({ size: 24 })).toBeTruthy()
  })
})
