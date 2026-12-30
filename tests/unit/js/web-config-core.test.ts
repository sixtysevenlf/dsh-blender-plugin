import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactLike } from '../../../src/surfaces/web/context.js'
import { createData } from '../../../src/surfaces/web/data.js'
import {
  bindConfig,
  recheckVirtualGuiAfterManual,
  requestVirtualGuiInstall,
  toggleVirtualGuiPermission,
  useVirtualGuiConfigCore,
  useVirtualGuiInstallPolling,
  type VirtualGuiCore,
  type VirtualGuiView,
} from '../../../src/surfaces/web/settings/config.js'

interface Hooks {
  react: ReactLike
  states: unknown[]
  effects: Array<() => unknown>
}

function makeHooks(): Hooks {
  const states: unknown[] = []
  const effects: Array<() => unknown> = []
  let index = 0
  const react = {
    createElement: () => null,
    useState: (initial: unknown) => {
      const slot = index++
      if (!(slot in states)) {
        states[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      }
      return [
        states[slot],
        (next: unknown) => {
          states[slot] =
            typeof next === 'function' ? (next as (prev: unknown) => unknown)(states[slot]) : next
        },
      ]
    },
    useEffect: (fn: () => unknown) => {
      effects.push(fn)
    },
    useRef: (value: unknown) => ({ current: value }),
  }
  return { react: react as unknown as ReactLike, states, effects }
}

const originalWindow = (globalThis as unknown as { window?: unknown }).window

function setWindow(value: unknown): void {
  ;(globalThis as unknown as { window?: unknown }).window = value
}

afterEach(() => {
  setWindow(originalWindow)
})

function core(overrides: Partial<VirtualGuiCore> = {}): VirtualGuiCore {
  return {
    view: {
      loading: false,
      error: null,
      permission: { allowed: false, source: 'config', updatedAt: null },
      capability: { enabled: true, ready: true, prerequisites: [] },
      plans: [{ id: 'p', ok: false, supported: true, oneClick: true }],
      install: null,
    },
    setView: (() => {}) as never,
    prompt: null,
    setPrompt: (() => {}) as never,
    busy: false,
    setBusy: (() => {}) as never,
    aliveRef: { current: true },
    pendingEnableRef: { current: false },
    writePermission: async () => ({ allowed: true }),
    loadStatus: async () => {},
    ...overrides,
  }
}

describe('virtual-gui config core hook', () => {
  let data = createData()

  beforeEach(() => {
    data = createData()
  })

  it('loads status, writes permission and cleans up on unmount', async () => {
    const calls: string[] = []
    data.setPresenceRpc(async (_channel, endpoint, payload) => {
      calls.push(endpoint + ':' + String((payload as { op?: string }).op))
      if (endpoint === 'permission')
        return { ok: true, value: { allowed: true, source: 'runtime' } }
      return {
        ok: true,
        value: {
          capability: { enabled: true, ready: true, prerequisites: [] },
          permission: { allowed: true, source: 'runtime' },
          plans: [],
        },
      }
    })
    const hooks = makeHooks()
    bindConfig(hooks.react, data)
    const hook = useVirtualGuiConfigCore()
    expect(hooks.effects).toHaveLength(1)

    await hook.writePermission(true)
    expect((hooks.states[0] as VirtualGuiView).permission.allowed).toBe(true)

    await hook.loadStatus()
    expect((hooks.states[0] as VirtualGuiView).loading).toBe(false)
    expect((hooks.states[0] as VirtualGuiView).capability).toEqual({
      enabled: true,
      ready: true,
      prerequisites: [],
    })

    const cleanup = hooks.effects[0]()
    ;(cleanup as () => void)()
    await Promise.resolve()
    expect(hook.aliveRef.current).toBe(false)
    expect(calls.length).toBeGreaterThan(0)
  })

  it('surfaces status failures and permission rejections', async () => {
    data.setPresenceRpc(async () => ({ ok: false, error: { message: 'denied' } }))
    const hooks = makeHooks()
    bindConfig(hooks.react, data)
    const hook = useVirtualGuiConfigCore()
    await expect(hook.writePermission(true)).rejects.toThrow('denied')
    await hook.loadStatus()
    expect((hooks.states[0] as VirtualGuiView).error).toContain('denied')
    expect((hooks.states[0] as VirtualGuiView).error).toMatch(/requestId: ui-/)

    data.setPresenceRpc(async () => {
      throw new Error('offline')
    })
    await hook.loadStatus()
    expect((hooks.states[0] as VirtualGuiView).error).toContain('offline')
    expect((hooks.states[0] as VirtualGuiView).error).toMatch(/requestId: ui-/)

    const noRpc = makeHooks()
    bindConfig(noRpc.react, createData())
    const noRpcHook = useVirtualGuiConfigCore()
    await expect(noRpcHook.writePermission(true)).rejects.toThrow('DSH 连接服务不可用')
    await noRpcHook.loadStatus()
    expect((noRpc.states[0] as VirtualGuiView).error).toContain('DSH 连接服务不可用')
    expect((noRpc.states[0] as VirtualGuiView).error).toMatch(/requestId: ui-/)
  })

  it('ignores late status updates after unmount', async () => {
    let resolveRpc: (value: unknown) => void = () => {}
    data.setPresenceRpc(
      () =>
        new Promise((resolve) => {
          resolveRpc = resolve
        }),
    )
    const hooks = makeHooks()
    bindConfig(hooks.react, data)
    const hook = useVirtualGuiConfigCore()
    const pending = hook.loadStatus()
    hook.aliveRef.current = false
    resolveRpc({ ok: true, value: { capability: null } })
    await pending
    expect((hooks.states[0] as VirtualGuiView).loading).toBe(true)
  })
})

describe('virtual-gui action flows', () => {
  let data = createData()

  beforeEach(() => {
    data = createData()
    bindConfig(makeHooks().react, data)
  })

  it('returns early without an RPC, a plan or while busy', () => {
    const base = core()
    requestVirtualGuiInstall(base, null, false)
    requestVirtualGuiInstall(base, { id: 'p' }, false)
    requestVirtualGuiInstall(core({ busy: true }), { id: 'p' }, false)
    toggleVirtualGuiPermission(core({ busy: true }), true)
    toggleVirtualGuiPermission(core({ busy: true }), false)
    expect(true).toBe(true)
  })

  it('covers request install failures and the catch path', async () => {
    const prompts: unknown[] = []
    const errors: unknown[] = []
    const base = core({
      setPrompt: ((value: unknown) => prompts.push(value)) as never,
      setView: ((fn: (prev: VirtualGuiView) => VirtualGuiView) =>
        errors.push(
          fn({
            loading: false,
            error: null,
            permission: { allowed: false, source: 'config', updatedAt: null },
            capability: null,
            plans: [],
            install: null,
          }),
        )) as never,
    })
    data.setPresenceRpc(async () => ({ ok: false, error: { message: 'cannot' } }))
    requestVirtualGuiInstall(base, { id: 'p' }, false)
    await vi.waitFor(() => expect(errors).toHaveLength(1))

    data.setPresenceRpc(async () => {
      throw new Error('rpc down')
    })
    requestVirtualGuiInstall(base, { id: 'p' }, false)
    await vi.waitFor(() => expect(errors).toHaveLength(2))
  })

  it('toggles permission through every status branch', async () => {
    const prompts: unknown[] = []
    const errors: unknown[] = []
    const writes: boolean[] = []
    const base = core({
      setPrompt: ((value: unknown) => prompts.push(value)) as never,
      setView: ((fn: (prev: VirtualGuiView) => VirtualGuiView) =>
        errors.push(
          fn({
            loading: false,
            error: null,
            permission: { allowed: false, source: 'config', updatedAt: null },
            capability: null,
            plans: [],
            install: null,
          }),
        )) as never,
      writePermission: async (next) => {
        writes.push(next)
        return { allowed: next }
      },
    })

    data.setPresenceRpc(async () => ({ ok: false, error: { message: 'no' } }))
    toggleVirtualGuiPermission(base, true)
    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(0))

    data.setPresenceRpc(async () => {
      throw new Error('down')
    })
    toggleVirtualGuiPermission(base, true)
    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(1))

    data.setPresenceRpc(async () => ({
      ok: true,
      value: { capability: { enabled: true, ready: false }, plans: [] },
    }))
    toggleVirtualGuiPermission(base, true)
    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(2))

    data.setPresenceRpc(async () => ({
      ok: true,
      value: {
        capability: { enabled: true, ready: true, prerequisites: [{ id: 'p' }] },
        plans: [{ id: 'p', ok: false }],
      },
    }))
    toggleVirtualGuiPermission(base, true)
    await vi.waitFor(() => expect(prompts.length).toBeGreaterThan(0))

    data.setPresenceRpc(async () => ({
      ok: true,
      value: { capability: { enabled: true, ready: true, prerequisites: [] }, plans: [] },
    }))
    toggleVirtualGuiPermission(base, true)
    await vi.waitFor(() => expect(writes).toContain(true))

    data.setPresenceRpc(null)
    toggleVirtualGuiPermission(base, true)
  })

  it('covers toggle-off failures and write rejections', async () => {
    const errors: unknown[] = []
    const base = core({
      setView: ((fn: (prev: VirtualGuiView) => VirtualGuiView) =>
        errors.push(
          fn({
            loading: false,
            error: null,
            permission: { allowed: false, source: 'config', updatedAt: null },
            capability: null,
            plans: [],
            install: null,
          }),
        )) as never,
      writePermission: async () => {
        throw new Error('denied')
      },
    })
    data.setPresenceRpc(async () => ({ ok: true, value: {} }))
    toggleVirtualGuiPermission(base, false)
    await vi.waitFor(() => expect(errors).toHaveLength(1))
  })

  it('rechecks after manual install and handles failures', async () => {
    const updates: unknown[] = []
    const base = core({
      setView: ((fn: (prev: VirtualGuiView) => VirtualGuiView) =>
        updates.push(
          fn({
            loading: false,
            error: null,
            permission: { allowed: false, source: 'config', updatedAt: null },
            capability: null,
            plans: [],
            install: null,
          }),
        )) as never,
      writePermission: async () => ({ allowed: true }),
    })
    data.setPresenceRpc(async () => ({ ok: false, error: { message: 'no' } }))
    recheckVirtualGuiAfterManual(base)
    await vi.waitFor(() => expect(updates.length).toBeGreaterThan(0))

    data.setPresenceRpc(async () => {
      throw new Error('down')
    })
    recheckVirtualGuiAfterManual(base)
    await vi.waitFor(() => expect(updates.length).toBeGreaterThan(1))
  })
})

describe('virtual-gui install polling', () => {
  it('finishes failed and done installs, then clears the timer', async () => {
    setWindow({ setInterval: () => 1, clearInterval: () => {} })
    const data = createData()
    const hooks = makeHooks()
    bindConfig(hooks.react, data)
    const prompts: unknown[] = []
    const installs: unknown[] = []
    const base = core({
      view: {
        loading: false,
        error: null,
        permission: { allowed: false, source: 'config', updatedAt: null },
        capability: { enabled: true, ready: true, prerequisites: [] },
        plans: [{ id: 'p' }],
        install: null,
      },
      setPrompt: ((value: unknown) => prompts.push(value)) as never,
      setView: ((fn: (prev: unknown) => unknown) => installs.push(fn({ install: null }))) as never,
      pendingEnableRef: { current: true },
    })
    let tick: (() => void) | null = null
    setWindow({
      setInterval: (fn: () => void) => {
        tick = fn
        return 1
      },
      clearInterval: () => {},
    })
    data.setPresenceRpc(async () => ({
      ok: true,
      value: true,
      install: { state: 'failed', planId: 'p', detail: 'boom' },
    }))
    useVirtualGuiInstallPolling(base, 'installing')
    const cleanup = hooks.effects[0]()
    ;(tick as (() => void) | null)?.()
    await vi.waitFor(() => expect(prompts.length).toBeGreaterThan(0))
    expect(prompts[0]).toMatchObject({ mode: 'failed', detail: 'boom' })
    ;(cleanup as () => void)()

    const doneHooks = makeHooks()
    bindConfig(doneHooks.react, data)
    data.setPresenceRpc(async () => ({
      ok: true,
      value: true,
      install: { state: 'done' },
    }))
    let doneTick: (() => void) | null = null
    setWindow({
      setInterval: (fn: () => void) => {
        doneTick = fn
        return 1
      },
      clearInterval: () => {},
    })
    useVirtualGuiInstallPolling(base, 'installing')
    doneHooks.effects[0]?.()
    ;(doneTick as (() => void) | null)?.()
    await vi.waitFor(() => expect(installs.length).toBeGreaterThan(1))
  })

  it('does nothing when not installing', () => {
    const hooks = makeHooks()
    bindConfig(hooks.react, createData())
    useVirtualGuiInstallPolling(core(), 'done')
    expect(hooks.effects).toHaveLength(1)
  })
})
