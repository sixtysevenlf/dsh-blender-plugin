import fs from 'node:fs'
import vm from 'node:vm'
import { Context, type Plugin } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { registerVirtualGuiPermissionRpc } from '../../../src/host/virtual-gui-permission.js'
import type { GatewayBinding } from '../../../src/host/gateway-binding.js'
import { pkgPath } from '../../helpers/pkg'

/**
 * Live-web draft regression (asset-library-v1 task 3.9).
 *
 * The browser bundle is the real generated `lib/client.js`. It runs inside a
 * Cordis host surface lifecycle with the same startup ordering as DSH desktop
 * 0.4.0-rc.1: the `connection` RPC service arrives before `webServer`; the host
 * selection RPC route must still register once both services exist, the dock
 * bridge must mount from the real `conversation.input.dock` entry, poll the
 * legal asset selection through the authenticated host `web` endpoint, write
 * the shared asset text into the session draft and acknowledge consume only
 * after the write succeeds.
 */

type Route = { kind: 'prefix'; path: string; auth: string; handler: unknown }
type RpcHandler = (
  endpoint: string,
  payload: unknown,
  signal?: unknown,
  peer?: unknown,
) => Promise<unknown>

const OWNER_PEER = { principal: { kind: 'owner' } }
const SESSION_ID = 'session-live'
const ASSET_SELECTION = {
  kind: 'asset',
  count: 1,
  names: ['Cube'],
  active: 'Cube',
  mode: 'OBJECT',
  assets: [
    {
      source: 'current_file',
      library: null,
      id_type: 'OBJECT',
      name: 'Cube',
    },
  ],
}

function createComposer(): {
  text: string
  rev: number
  inserted: string[]
  actions: {
    insertQuote(text: string, summary?: string): boolean
    captureInsertion(): { draftRev: number; offset: number }
    insertText(text: string, span: { draftRev: number; offset: number }): boolean
    setDraft(text: string): void
  }
} {
  const composer = {
    text: '',
    rev: 0,
    inserted: [] as string[],
    actions: {
      insertQuote(text: string): boolean {
        if (!text.trim()) return false
        composer.text += '> ' + text
        composer.rev += 1
        composer.inserted.push('> ' + text)
        return true
      },
      captureInsertion: () => ({ draftRev: composer.rev, offset: composer.text.length }),
      insertText(text: string, span: { draftRev: number; offset: number }): boolean {
        if (span.draftRev !== composer.rev) return false
        composer.text =
          composer.text.slice(0, span.offset) + text + composer.text.slice(span.offset)
        composer.rev += 1
        composer.inserted.push(text)
        return true
      },
      setDraft(text: string): void {
        composer.text = text
        composer.rev += 1
      },
    },
  }
  return composer
}

interface HookState {
  hooks: unknown[]
  index: number
  effects: Array<() => void | (() => void)>
  cleanups: Array<() => void>
}

function createReactHarness(): {
  react: {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => unknown
    useState: (initial: unknown) => [unknown, (next: unknown) => void]
    useEffect: (fn: () => void | (() => void), deps?: unknown[]) => void
    useRef: (initial: unknown) => { current: unknown }
  }
  mount: (
    component: (props: Record<string, unknown>) => unknown,
    props: Record<string, unknown>,
  ) => () => void
} {
  let active: HookState | null = null
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({
      type,
      props,
      children,
    }),
    useState: (initial: unknown): [unknown, (next: unknown) => void] => {
      const state = active
      if (!state) throw new Error('useState outside render')
      const index = state.index++
      if (!(index in state.hooks)) {
        state.hooks[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      }
      const set = (next: unknown): void => {
        state.hooks[index] =
          typeof next === 'function'
            ? (next as (prev: unknown) => unknown)(state.hooks[index])
            : next
      }
      return [state.hooks[index], set]
    },
    useEffect: (fn: () => void | (() => void), deps?: unknown[]): void => {
      const state = active
      if (!state) throw new Error('useEffect outside render')
      const index = state.index++
      state.effects.push(() => fn())
      void index
      void deps
    },
    useRef: (initial: unknown): { current: unknown } => {
      const state = active
      if (!state) throw new Error('useRef outside render')
      const index = state.index++
      if (!(index in state.hooks)) state.hooks[index] = { current: initial }
      return state.hooks[index] as { current: unknown }
    },
  }
  function mount(
    component: (props: Record<string, unknown>) => unknown,
    props: Record<string, unknown>,
  ): () => void {
    const state: HookState = { hooks: [], index: 0, effects: [], cleanups: [] }
    const previous = active
    active = state
    try {
      component(props)
    } finally {
      active = previous
    }
    for (const effect of state.effects) {
      const cleanup = effect()
      if (typeof cleanup === 'function') state.cleanups.push(cleanup)
    }
    return () => {
      for (const cleanup of state.cleanups.splice(0)) cleanup()
    }
  }
  return { react, mount }
}

function loadGeneratedClientBundle(): {
  plugin: {
    apply: (ctx: unknown) => void
    inject: string[]
    __selftest: Record<string, (...args: unknown[]) => unknown>
  }
  mount: (
    component: (props: Record<string, unknown>) => unknown,
    props: Record<string, unknown>,
  ) => () => void
} {
  const code = fs.readFileSync(pkgPath('lib', 'client.js'), 'utf8')
  const holder: {
    definition: { id: string; factory: (require: (name: string) => unknown) => unknown } | null
  } = { definition: null }
  const window = {
    __ModuleLoader__: {
      load(value: { id: string; factory: (require: (name: string) => unknown) => unknown }): void {
        holder.definition = value
      },
    },
    setTimeout: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
      setTimeout(fn, ms, ...args),
    clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  }
  const sandbox = { window, console: { warn() {}, info() {}, error() {} } }
  vm.runInNewContext(code, sandbox, { timeout: 3000 })
  const definition = holder.definition
  if (!definition) throw new Error('generated client bundle did not call __ModuleLoader__.load')
  const harness = createReactHarness()
  const plugin = definition.factory((name: string) => {
    if (name === 'react') return harness.react
    throw new Error('unexpected client require: ' + name)
  }) as {
    apply: (ctx: unknown) => void
    inject: string[]
    __selftest: Record<string, (...args: unknown[]) => unknown>
  }
  return { plugin, mount: harness.mount }
}

async function settle(ms = 25): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  return predicate()
}

describe('live DSH web selection draft (final generated bundle)', () => {
  it('registers the host RPC route and consumes a legal asset selection into the session draft', async () => {
    const root = new Context()
    const warnings: string[] = []
    root.logger = { warn: (message: unknown) => warnings.push(String(message)) } as never

    const routes: Route[] = []
    const clientCalls: Array<{ pathname: string; payload: unknown }> = []
    const clientFailures: string[] = []
    const gateway = {
      latestCalls: 0,
      consumeCalls: [] as Array<Record<string, unknown>>,
      consumedSeq: 1,
    }
    const binding = {
      client: {
        async requestJson(req: { method: string; path: string; body?: unknown }) {
          if (req.method === 'GET' && req.path === '/host/selection/latest') {
            gateway.latestCalls += 1
            return {
              ok: true,
              value: {
                ok: true,
                seq: 2,
                unconsumed: gateway.consumedSeq < 2,
                selection: ASSET_SELECTION,
              },
            }
          }
          if (req.method === 'POST' && req.path === '/host/selection/consume') {
            const body = (req.body || {}) as Record<string, unknown>
            gateway.consumeCalls.push({ ...body })
            if (body.ok === true && typeof body.seq === 'number') gateway.consumedSeq = body.seq
            return {
              ok: true,
              value: { ok: true, seq: body.seq, consumed_seq: gateway.consumedSeq },
            }
          }
          throw new Error('unexpected gateway request ' + req.method + ' ' + req.path)
        },
      },
      endpoint: () => ({ port: 29877, baseUrl: 'http://127.0.0.1:29877' }),
      ensureReady: async () => ({ ok: true, adopted: false }),
    } as unknown as GatewayBinding

    let connectionOwner: Context | null = null
    const connectionService = {
      get rpc() {
        const owner = connectionOwner
        if (!owner) throw new Error('connection owner not ready')
        return {
          handle(channel: string, handler: unknown): () => void {
            return owner.effect(() => {
              const webServer = owner.get('webServer') as
                { register(route: Route): () => void } | undefined
              if (webServer === undefined) {
                throw new Error('connection: RPC channels require a WebServer')
              }
              return webServer.register({
                kind: 'prefix',
                path: channel,
                auth: 'required',
                handler,
              })
            }, `client-connection: ${channel} rpc channel`)
          },
          async call(channel: string, endpoint: string, payload: unknown): Promise<unknown> {
            const pathname = '/' + `${channel}/${endpoint}`.replace(/^\/+/, '')
            clientCalls.push({ pathname, payload })
            const route = routes.find(
              (row) => pathname === row.path || pathname.startsWith(row.path + '/'),
            )
            if (!route) {
              const message = `POST ${pathname} net::ERR_ABORTED 405 (Method Not Allowed)`
              clientFailures.push(message)
              throw new Error(message)
            }
            const resolvedEndpoint = pathname.slice(route.path.length + 1)
            return await (route.handler as RpcHandler)(
              resolvedEndpoint,
              payload,
              undefined,
              OWNER_PEER,
            )
          },
        }
      },
      fetch: { register: () => () => {} },
    }

    const dockEntries: Array<{ options: Record<string, unknown>; component: unknown }> = []
    const slots = {
      inject(_name: string, callback: () => unknown) {
        const disposer = callback()
        return typeof disposer === 'function' ? disposer : () => {}
      },
      register(options: Record<string, unknown>, component: unknown) {
        const entry = { options, component }
        dockEntries.push(entry)
        return () => {
          const index = dockEntries.indexOf(entry)
          if (index >= 0) dockEntries.splice(index, 1)
        }
      },
    }

    let clientFiber: { dispose(): Promise<void> } | null = null
    let unmount: (() => void) | null = null
    try {
      await root.plugin({
        name: 'dsh-desktop-surface-services',
        apply(ctx) {
          connectionOwner = ctx
          ctx.provide('connection' as never, connectionService as never)
          ctx.provide('slots' as never, slots as never)
          ctx.provide('sidebarRight' as never, { openTab() {} } as never)
          ctx.provide('sidebarRightTabs' as never, { register: () => () => {} } as never)
        },
      })

      // Actual host plugin apply sequence: connection is ready while webServer
      // arrives later in DSH's Cordis startup graph.
      registerVirtualGuiPermissionRpc(root, binding)
      await settle()

      await root.plugin({
        name: 'dsh-desktop-web-server-late',
        apply(ctx) {
          ctx.provide(
            'webServer' as never,
            {
              register(route: Route) {
                routes.push(route)
                return () => {
                  const index = routes.indexOf(route)
                  if (index >= 0) routes.splice(index, 1)
                }
              },
            } as never,
          )
        },
      })
      await settle()

      const bundle = loadGeneratedClientBundle()
      const bundlePlugin = bundle.plugin
      expect(bundlePlugin.inject).toEqual(['slots', 'sidebarRight', 'sidebarRightTabs'])
      const pendingClient = root.plugin(bundlePlugin as unknown as Plugin)
      clientFiber = pendingClient as unknown as { dispose(): Promise<void> }
      await pendingClient
      await settle()

      const dock = dockEntries.find((entry) => entry.options.name === 'conversation.input.dock')
      expect(dock, 'generated client bundle must register its selection dock').toBeTruthy()
      expect(dock!.options.id).toBe('blender-selection-bridge')
      expect(dock!.options.inject).toBeTypeOf('function')

      const composer = createComposer()
      const mount = bundle.mount
      const injected = (dock!.options.inject as (sessionId: string) => Record<string, unknown>)(
        SESSION_ID,
      )
      const props: Record<string, unknown> = {
        // DSH uiSession standard props for a session-scope slot.
        sessionId: SESSION_ID,
        inputActions: composer.actions,
        ...(injected || {}),
      }
      unmount = mount(dock!.component as (props: Record<string, unknown>) => unknown, props)

      const expectedText = String(
        bundlePlugin.__selftest.selectionMessageText({ selection: ASSET_SELECTION }),
      )
      expect(expectedText).toContain('Cube')
      expect(expectedText).toContain('当前文件')
      expect(expectedText).toContain('asset_import')
      expect(expectedText).toContain('asset_get')

      // Old artifact: every 100ms poll fails with 405 because the route never
      // registered; this target assertion fails on the empty draft.
      await waitFor(() => composer.text.length > 0 && gateway.consumeCalls.length > 0, 900)
      const observed = {
        routeRegistered: routes.some((route) => route.path === '/dsh-blender'),
        clientCallCount: clientCalls.length,
        clientFailures: [...clientFailures],
        latestCalls: gateway.latestCalls,
        consumeCalls: [...gateway.consumeCalls],
        draft: composer.text,
        warnings: [...warnings],
      }
      expect(composer.text, JSON.stringify(observed)).toBe(expectedText)
      expect(observed.routeRegistered, JSON.stringify(observed)).toBe(true)
      expect(observed.latestCalls, JSON.stringify(observed)).toBeGreaterThan(0)
      expect(observed.consumeCalls, JSON.stringify(observed)).toEqual([
        { seq: 2, ok: true, how: 'actions' },
      ])

      // A second normal poll must not insert the same selection twice.
      await waitFor(() => gateway.latestCalls >= 2, 600)
      expect(gateway.latestCalls).toBeGreaterThanOrEqual(2)
      expect(composer.text).toBe(expectedText)
      expect(composer.inserted).toEqual([expectedText])
      expect(gateway.consumeCalls).toEqual([{ seq: 2, ok: true, how: 'actions' }])
    } finally {
      if (unmount) unmount()
      if (clientFiber) {
        try {
          await clientFiber.dispose()
        } catch {
          /* cleanup */
        }
      }
    }
  })
})
