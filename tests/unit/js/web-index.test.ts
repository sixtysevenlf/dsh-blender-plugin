import { beforeEach, describe, expect, it } from 'vitest'
import type { ReactLike, WebCtx } from '../../../src/surfaces/web/context.js'
import { createWebPlugin } from '../../../src/surfaces/web/index.js'

function fakeReact(): ReactLike {
  let index = 0
  const react = {
    createElement: (
      type: unknown,
      props: Record<string, unknown> | null,
      ...children: unknown[]
    ) => {
      const element = { type, props, children }
      if (typeof type === 'function') {
        return (type as (value: Record<string, unknown>) => unknown)({
          ...(props || {}),
          children: children.length === 1 ? children[0] : children,
        })
      }
      return element
    },
    useState: (initial: unknown) => [
      typeof initial === 'function' ? (initial as () => unknown)() : initial,
      () => {},
    ],
    useEffect: () => {},
    useRef: (value: unknown) => ({ current: value }),
    // Keep the index alive so hook calls stay ordered like React's render pass.
    __index: () => index++,
  }
  return react as unknown as ReactLike
}

function makeCtx() {
  const injections: Array<{ names: string[]; fn: (scope: WebCtx) => void }> = []
  const effects: Array<{ fn: () => unknown; label: string }> = []
  const slots: Array<{ name: string; fn: () => unknown }> = []
  const registrations: Array<{ options: Record<string, unknown>; component: unknown }> = []
  const tabs: Array<Record<string, unknown>> = []
  const opened: string[] = []
  const ctx = {
    config: {},
    inject: (names: string[], fn: (scope: WebCtx) => void) => {
      injections.push({ names, fn })
    },
    effect: (fn: () => unknown, label: string) => {
      effects.push({ fn, label })
    },
    slots: {
      inject: (name: string, fn: () => unknown) => {
        slots.push({ name, fn })
      },
      register: (options: Record<string, unknown>, component: unknown) => {
        registrations.push({ options, component })
        return { options, component }
      },
    },
    sidebarRight: { openTab: (kind: string) => opened.push(kind) },
    sidebarRightTabs: {
      register: (options: Record<string, unknown>) => {
        tabs.push(options)
        return options
      },
    },
  }
  return { ctx, injections, effects, slots, registrations, tabs, opened }
}

function scopeWith(services: Record<string, unknown>, effects: Array<unknown> = []) {
  return {
    get: (name: string) => services[name],
    effect: (fn: () => unknown, label: string) => {
      effects.push({ fn, label })
      fn()
    },
  }
}

describe('web entry', () => {
  let react: ReactLike
  beforeEach(() => {
    react = fakeReact()
  })

  it('wires every host surface once and exposes the selftest', () => {
    const plugin = createWebPlugin(react)
    const h = makeCtx()
    plugin.apply(h.ctx)
    expect(plugin.inject).toEqual(['slots', 'sidebarRight', 'sidebarRightTabs'])
    expect(h.injections.map((entry) => entry.names[0])).toEqual([
      'connection',
      'inputTriggers',
      'commandUi',
    ])
    expect(h.slots.map((entry) => entry.name)).toEqual([
      'conversation.input.dock',
      'sidebar.right.pane.tab',
      'plugins.row.config',
      'settings.section',
    ])
    expect(h.effects.map((entry) => entry.label)).toEqual([
      'dsh-blender-plugin: presence right tab type',
      'dsh-blender-plugin: reset apply guard',
    ])

    const selftest = plugin.__selftest
    expect('DEFAULT_BACKEND' in selftest).toBe(false)
    expect('LS_BACKEND_KEY' in selftest).toBe(false)
    expect(selftest.PRESENCE_PANEL_ID).toBe('blender-presence')
    expect(typeof selftest.splitRef).toBe('function')
    expect(typeof selftest.presenceRowsFromState).toBe('function')
    expect(typeof selftest.dnnStatusText).toBe('function')

    // A second apply without the reset effect is a no-op.
    plugin.apply(h.ctx)
    expect(h.injections).toHaveLength(3)
  })

  it('wires the connection RPC and clears it on dispose', () => {
    const plugin = createWebPlugin(react)
    const h = makeCtx()
    plugin.apply(h.ctx)
    const connection = h.injections.find((entry) => entry.names[0] === 'connection')
    const rpc = { call: async () => ({ ok: true }) }
    const disposers: Array<() => unknown> = []
    const scope = {
      get: (name: string) => (name === 'connection' ? { rpc } : undefined),
      effect: (fn: () => unknown) => {
        const disposer = fn()
        if (typeof disposer === 'function') disposers.push(disposer as () => unknown)
        return disposer
      },
    }
    connection?.fn(scope)
    expect(plugin.__selftest.getPresenceRpc()).toBe(rpc.call)
    expect(disposers).toHaveLength(1)
    disposers[0]()
    expect(plugin.__selftest.getPresenceRpc()).toBeNull()
  })

  it('skips connection and input triggers when the host shape is absent', () => {
    const plugin = createWebPlugin(react)
    const h = makeCtx()
    plugin.apply(h.ctx)
    h.injections[0]?.fn(scopeWith({ connection: {} }))
    h.injections[1]?.fn(scopeWith({}))
    h.injections[2]?.fn(scopeWith({}))
    expect(h.registrations).toHaveLength(0)
  })

  it('registers the mention source and its codec', async () => {
    const plugin = createWebPlugin(react)
    const h = makeCtx()
    plugin.apply(h.ctx)
    const sources: Array<Record<string, unknown>> = []
    const input = h.injections.find((entry) => entry.names[0] === 'inputTriggers')
    input?.fn(
      scopeWith({
        inputTriggers: {
          registerSource: (source: Record<string, unknown>) => sources.push(source),
        },
      }),
    )
    expect(sources).toHaveLength(1)
    expect(sources[0].trigger).toBe('@')
    expect(sources[0].name).toBe('blender')
    const candidates = sources[0].candidates as (session: unknown, req: unknown) => Promise<unknown>
    await expect(candidates(null, { query: '' })).resolves.toEqual([])
    const onPick = sources[0].onPick as (pick: unknown) => { insert: { ref: string } }
    expect(onPick({ candidate: { value: 'object:Cube' } }).insert.ref).toBe('object:Cube')
  })

  it('registers the dock, presence tab, settings card and command', () => {
    const plugin = createWebPlugin(react)
    const h = makeCtx()
    plugin.apply(h.ctx)

    h.slots[0].fn()
    expect(h.registrations[0].options).toMatchObject({
      name: 'conversation.input.dock',
      id: 'blender-selection-bridge',
    })

    const presenceEffect = h.effects[0]
    presenceEffect.fn()
    expect(h.tabs[0]).toMatchObject({ id: 'blender-presence', kind: 'blender-presence' })
    const guide = (h.tabs[0].guide as Array<Record<string, unknown>>)[0]
    expect((guide.title as () => string)()).toBe('Blender Presence')
    expect((guide.description as () => string)()).toContain('已连接')
    expect((h.tabs[0].title as () => string)()).toBe('Blender Presence')
    h.slots[1].fn()
    expect(h.registrations[1].options).toMatchObject({ name: 'sidebar.right.pane.tab' })
    h.slots[2].fn()
    expect(h.registrations[2].options).toMatchObject({
      name: 'plugins.row.config',
      key: 'dsh-blender-plugin#dsh-blender-plugin',
    })
    h.slots[3].fn()
    expect(h.registrations[3].options).toMatchObject({
      name: 'settings.section',
      id: 'blender',
      order: 60,
    })
    expect((h.registrations[3].options.label as () => string)()).toBe('Blender')
    expect(h.registrations.some((entry) => entry.options.name === 'plugins.item')).toBe(false)

    const commands: Array<Record<string, unknown>> = []
    h.injections[2]?.fn(
      scopeWith({
        commandUi: { register: (command: Record<string, unknown>) => commands.push(command) },
      }),
    )
    expect(commands).toHaveLength(1)
    expect(commands[0].name).toBe('blender-presence')
    expect((commands[0].available as () => boolean)()).toBe(true)
    ;(commands[0].ui as { run: () => void }).run()
    expect(h.opened).toEqual(['blender-presence'])
  })

  it('resets the apply guard through the registered effect', () => {
    const plugin = createWebPlugin(react)
    const h = makeCtx()
    plugin.apply(h.ctx)
    const resetEffect = h.effects[1]
    const reset = resetEffect.fn()
    expect(typeof reset).toBe('function')
    ;(reset as () => void)()
    plugin.apply(h.ctx)
    expect(h.injections).toHaveLength(6)
  })

  it('renders the exposed settings components', () => {
    const plugin = createWebPlugin(react)
    const h = makeCtx()
    plugin.apply(h.ctx)
    const settings = plugin.__selftest as unknown as Record<string, unknown>
    expect(typeof settings.dnnProbeText).toBe('function')
    expect(typeof settings.dnnFormatBytes).toBe('function')
    expect(plugin.__selftest.makeSelectionBridge).toBeTruthy()
  })
})
