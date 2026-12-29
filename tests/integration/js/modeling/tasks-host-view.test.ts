/**
 * 3.11 只读视图集成链：真实打包客户端脚本（lib/client.js）→ 真实 owner RPC 传输
 * （/dsh-blender-modeling）→ 真实 blender_op 账本动作 → 真实 SQLite 账本。
 *
 * 本文件使用隔离的宿主夹具（Host fixture）和真实生产模块，覆盖两端 profile 配置下的完整
 * 序列化调用链；它不是真实 DSH Web / DSH Desktop 机器，也不能代替 3.11 的双端真机证据。
 * 真机运行与证据边界见 docs/modeling/tasks-guide.md。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeContext } from '../../../helpers/fake-context'
import { pkgPath } from '../../../helpers/pkg'
import type { HostContext } from '../../../../src/host/context.js'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import { operatorSelectors, workflowSelectors } from '../../../../src/modeling/rollout.js'
import { createTaskInvokerBridge } from '../../../../src/modeling/tasks/invoker-bridge.js'
import { resolveLedgerFile } from '../../../../src/modeling/tasks/ledger-path.js'
import type { TaskReact } from '../../../../src/modeling/web/view/component.js'
import {
  MODELING_READ_RPC_CHANNEL,
  type ModelingReadNode,
  type ModelingReadOpenValue,
  type ModelingReadResult,
} from '../../../../src/modeling/web/host-read-transport-contract.js'
import { registerModelingReadTransport } from '../../../../src/modeling/web/host-read-transport.js'
import { registerOp } from '../../../../src/tools/op/index.js'

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const ENABLE = ['4.1', '4.2', '3.6', '3.7', '3.8', '3.9', '3.10'] as const
const TAB_ID = 'blender-modeling-tasks'
const TAB_TITLE = '建模任务'
const artifactRoot = pkgPath('temp', 'test-artifacts', 'modeling-tasks-host-view')
const homes: string[] = []
const cleanups: Array<() => unknown> = []

interface FixtureAgent {
  id: string
  options: { subagentDepth: number }
  session: { id: string; header: Record<string, unknown> }
}

interface ToolView {
  name: string
  execute(args: unknown, exec?: unknown): Promise<unknown>
}

type RpcHandler = (
  endpoint: string,
  payload: unknown,
  signal?: unknown,
  peer?: unknown,
) => Promise<unknown>

interface ElementNode {
  type: unknown
  props: Record<string, unknown> | null
  children: unknown[]
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected object')
  }
  return value as Record<string, unknown>
}

function fail<T extends string>(
  code: T,
  message = 'failed',
): { ok: false; error: { code: T; message: string; details: Record<string, unknown> } } {
  return { ok: false, error: { code, message, details: {} } }
}

function tempHome(): string {
  mkdirSync(artifactRoot, { recursive: true })
  const home = mkdtempSync(path.join(artifactRoot, 'home-'))
  homes.push(home)
  return home
}

function requirements(goal: string): Record<string, unknown> {
  return {
    goal,
    constraints: '保持水密',
    delivery: '可编辑交付',
    acceptance: '水密闭合',
    parameters: '单位毫米',
    budgets: [],
  }
}

function textOf(value: unknown): string {
  const parts: string[] = []
  const walk = (item: unknown): void => {
    if (item === null || item === undefined || typeof item === 'boolean') return
    if (typeof item === 'string' || typeof item === 'number') {
      parts.push(String(item))
      return
    }
    if (Array.isArray(item)) {
      for (const child of item) walk(child)
      return
    }
    if (typeof item === 'object' && 'children' in (item as Record<string, unknown>)) {
      walk((item as ElementNode).children)
    }
  }
  walk(value)
  return parts.join(' ')
}

function elementNodes(value: unknown, out: ElementNode[] = []): ElementNode[] {
  if (value === null || value === undefined) return out
  if (Array.isArray(value)) {
    for (const child of value) elementNodes(child, out)
    return out
  }
  if (typeof value === 'object' && 'type' in (value as Record<string, unknown>)) {
    const node = value as ElementNode
    out.push(node)
    elementNodes(node.children, out)
  }
  return out
}

async function waitFor(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function createHookReact() {
  type Hook = {
    value?: unknown
    ref?: { current: unknown }
    deps?: readonly unknown[]
    cleanup?: () => void
  }
  const hooks: Hook[] = []
  let hookIndex = 0
  let props: Record<string, unknown> = {}
  let component: ((input: Record<string, unknown>) => unknown) | null = null
  let tree: unknown = null
  let mounted = false
  let rendering = false
  let flushing = false
  let dirty = false
  let first = true
  let pendingEffects: Array<{
    index: number
    fn: () => void | (() => void)
    deps?: readonly unknown[]
  }> = []

  function flush(): void {
    if (!mounted || flushing || !component) return
    flushing = true
    try {
      let guard = 0
      while (mounted && guard < 80 && (dirty || first)) {
        guard += 1
        dirty = false
        first = false
        rendering = true
        hookIndex = 0
        const effects: typeof pendingEffects = []
        pendingEffects = effects
        tree = component(props)
        rendering = false
        for (const entry of effects) {
          if (!mounted) break
          const hook = hooks[entry.index] ?? (hooks[entry.index] = {})
          const previous = hook.deps
          const changed =
            !entry.deps ||
            !previous ||
            entry.deps.length !== previous.length ||
            entry.deps.some((dep, index) => !Object.is(dep, previous[index]))
          if (!changed) continue
          if (typeof hook.cleanup === 'function') {
            const cleanup = hook.cleanup
            hook.cleanup = undefined
            cleanup()
          }
          hook.deps = entry.deps
          const result = entry.fn()
          if (typeof result === 'function') hook.cleanup = result
        }
      }
    } finally {
      flushing = false
    }
  }

  function setHook(index: number, next: unknown): void {
    const hook = hooks[index] ?? (hooks[index] = {})
    const previous = hook.value
    const value = typeof next === 'function' ? (next as (prev: unknown) => unknown)(previous) : next
    if (Object.is(value, previous)) return
    hook.value = value
    dirty = true
    if (!rendering && !flushing) flush()
  }

  const react = {
    createElement: (
      type: unknown,
      elementProps: Record<string, unknown> | null,
      ...children: unknown[]
    ) => {
      const element: ElementNode = { type, props: elementProps, children }
      if (typeof type === 'function') {
        return (type as (input: Record<string, unknown>) => unknown)({
          ...(elementProps || {}),
          children: children.length === 1 ? children[0] : children,
        })
      }
      return element
    },
    useState: (initial: unknown) => {
      const index = hookIndex++
      if (!(index in hooks)) {
        hooks[index] = {
          value: typeof initial === 'function' ? (initial as () => unknown)() : initial,
        }
      }
      return [
        hooks[index].value,
        (next: unknown) => {
          setHook(index, next)
        },
      ]
    },
    useEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => {
      const index = hookIndex++
      pendingEffects.push({ index, fn, deps })
    },
    useRef: (initial: unknown) => {
      const index = hookIndex++
      if (!(index in hooks)) hooks[index] = { ref: { current: initial } }
      return hooks[index].ref
    },
  } as unknown as TaskReact

  function mount(
    target: (input: Record<string, unknown>) => unknown,
    initialProps: Record<string, unknown>,
  ) {
    component = target
    props = initialProps
    mounted = true
    first = true
    dirty = true
    flush()
    return {
      unmount() {
        if (!mounted) return
        mounted = false
        for (const hook of hooks) {
          if (typeof hook.cleanup === 'function') {
            const cleanup = hook.cleanup
            hook.cleanup = undefined
            try {
              cleanup()
            } catch {}
          }
        }
      },
      getTree: () => tree,
      getText: () => textOf(tree),
    }
  }

  return { react, mount }
}

/** Load the real packaged browser artifact; give it host-realm timers and AbortSignal so the transport guards recognize aborts. */
function loadClientBundle(React: unknown) {
  let registration: { factory: (require: (id: string) => unknown) => unknown } | null = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load: (definition: { factory: (require: (id: string) => unknown) => unknown }) => {
          registration = definition
        },
      },
      setTimeout,
      clearTimeout,
      addEventListener() {},
      removeEventListener() {},
    },
    console: { warn() {}, info() {}, error() {} },
    setTimeout,
    clearTimeout,
    AbortController,
    AbortSignal,
  }
  vm.runInNewContext(readFileSync(pkgPath('lib', 'client.js'), 'utf8'), sandbox, {
    filename: 'lib/client.js',
  })
  if (!registration) throw new Error('client bundle did not register')
  return (registration as { factory: (require: (id: string) => unknown) => unknown }).factory(
    (id: string) => {
      if (id === 'react') return React
      throw new Error('unexpected require: ' + id)
    },
  ) as {
    apply(ctx: unknown): void
    inject: string[]
  }
}

/** Minimal Cordis-shaped client host: same slot/tab/inject shape the real sidebar exposes. */
function makeClientHost(connection: unknown, profile: string) {
  const injections: Array<{ names: string[]; fn: (scope: unknown) => void }> = []
  const registrations: Array<{ options: Record<string, unknown>; component: unknown }> = []
  const tabs: Array<Record<string, unknown>> = []
  const ctx: Record<string, unknown> = {
    config: {},
    profileContext: { name: profile },
    get: (name: string) => (name === 'profileContext' ? ctx.profileContext : undefined),
    inject: (names: string[], fn: (scope: unknown) => void) => {
      injections.push({ names, fn })
    },
    effect: (fn: () => unknown) => {
      const result = fn()
      return typeof result === 'function' ? result : () => {}
    },
    slots: {
      inject: (_name: string, fn: () => unknown) => {
        const result = fn()
        return typeof result === 'function' ? result : () => {}
      },
      register: (options: Record<string, unknown>, component: unknown) => {
        registrations.push({ options, component })
        return () => {}
      },
    },
    sidebarRight: { openTab: () => {} },
    sidebarRightTabs: {
      register: (options: Record<string, unknown>) => {
        tabs.push(options)
        return () => {}
      },
    },
  }
  const scope = {
    get: (name: string) =>
      name === 'connection'
        ? connection
        : name === 'profileContext'
          ? ctx.profileContext
          : undefined,
    effect: (fn: () => unknown) => {
      const result = fn()
      return typeof result === 'function' ? result : () => {}
    },
  }
  return { ctx, injections, registrations, tabs, scope }
}

function ownerPeer() {
  return {
    id: 'browser-peer-host-view',
    principal: { kind: 'owner' },
    signal: new AbortController().signal,
    interactions: 'answer',
    ctx: {},
  }
}

function flattenNodes(nodes: ModelingReadNode[], out: ModelingReadNode[] = []): ModelingReadNode[] {
  for (const node of nodes) {
    out.push(node)
    flattenNodes(node.children, out)
  }
  return out
}

function createHost(profile: 'web' | 'desktop') {
  const home = tempHome()
  const fake = createFakeContext()
  const agents = new Map<string, FixtureAgent>()
  const roots = new WeakMap<object, FixtureAgent>()
  const listeners = new Map<string, Set<(...args: unknown[]) => unknown>>()
  const disposers: Array<() => unknown> = []
  const env: NodeJS.ProcessEnv = {
    [KEY]: JSON.stringify({ [profile]: { version: ALPHA2, enable: [...ENABLE] } }),
  }
  let channel = ''
  let handler: RpcHandler | null = null
  let activeTransport: { dispose(): void } | null = null
  const on = (name: string, listener: (...args: unknown[]) => unknown) => {
    const set = listeners.get(name) ?? new Set()
    set.add(listener)
    listeners.set(name, set)
    return () => set.delete(listener)
  }
  const effect = (fn: () => unknown) => {
    const result = fn()
    if (typeof result === 'function') disposers.push(result as () => void)
    return result
  }
  const get = () => undefined
  const scope = {
    connection: {
      rpc: {
        handle(name: string, fn: RpcHandler) {
          channel = name
          handler = fn
          return () => {
            if (handler === fn) handler = null
          }
        },
      },
    },
    webServer: {},
    agents: { get: (id: string) => agents.get(id) },
    subagents: { rootOf: (value: unknown) => roots.get(value as object) ?? value },
    on,
    effect,
    get,
  }
  const rawCtx = fake.ctx as unknown as Record<string, unknown>
  const tools = fake.ctx.tools as unknown as Record<string, unknown>
  tools.get = (name: string) => fake.tools.find((entry) => entry.name === name)
  const agent: FixtureAgent = {
    id: 'session-' + profile + '-host-view',
    options: { subagentDepth: 0 },
    session: {
      id: 'session-' + profile + '-host-view',
      header: { id: 'session-' + profile + '-host-view', origin: 'main', delegationDepth: 0 },
    },
  }
  agents.set(agent.id, agent)
  roots.set(agent, agent)
  Object.assign(rawCtx, {
    profileContext: { name: profile },
    inject: (_names: string[], callback: (value: unknown) => void) => callback(scope),
    on,
    effect,
    get,
    logger: { warn() {}, info() {}, error() {}, debug() {} },
  })
  const gateway = {
    ensureReady: async () => ({
      ok: false,
      failure: { code: 'gateway_unreachable', root_cause: 'fixture', fix: 'none' },
    }),
    endpoint: () => ({ port: 0 }),
  } as unknown as GatewayBinding
  const bridge = createTaskInvokerBridge(fake.ctx, home, operatorSelectors(profile, env))
  expect(bridge).toBeDefined()
  registerOp(fake.ctx, gateway, bridge)
  const tool = fake.tools.find((entry) => entry.name === 'blender_op') as unknown as ToolView
  expect(tool).toBeDefined()

  const connection = () => ({
    rpc: {
      call: async (
        callChannel: string,
        endpoint: string,
        payload: unknown,
        signal?: AbortSignal,
      ) => {
        if (callChannel !== MODELING_READ_RPC_CHANNEL) return fail('not_found', 'unknown channel')
        if (!handler) return fail('unavailable', 'modeling read transport is unavailable')
        return await handler(endpoint, payload, signal, ownerPeer())
      },
    },
  })

  const fixture = {
    profile,
    home,
    agent,
    env,
    tool,
    connection,
    get channel() {
      return channel
    },
    getHandler: () => handler,
    async emit(name: string, ...args: unknown[]) {
      for (const listener of [...(listeners.get(name) ?? [])]) await listener(...args)
    },
    registerTransport(): { dispose(): void } {
      const registration = registerModelingReadTransport(fake.ctx as unknown as HostContext, {
        profile,
        home,
        selectors: workflowSelectors(profile, env),
        pollIntervalMs: 10,
      })
      expect(registration).toBeTruthy()
      if (!registration) throw new Error('transport was not registered')
      activeTransport = registration
      return registration
    },
    async callRead(endpoint: string, payload: unknown): Promise<ModelingReadResult<unknown>> {
      if (!handler) return fail('unavailable')
      return (await handler(
        endpoint,
        payload,
        new AbortController().signal,
        ownerPeer(),
      )) as ModelingReadResult<unknown>
    },
    async callLedger(op: string, modeling: Record<string, unknown>) {
      const args = { op, modeling }
      const raw = await tool.execute(args, {
        agent,
        signal: new AbortController().signal,
        callId: 'call-' + op,
      })
      const receipt = asRecord(raw)
      expect(receipt.version).toBe(1)
      expect(receipt.ok).toBe(true)
      expect(receipt.op).toBe(op)
      await fixture.emit(
        'tools/post-execute',
        { name: 'blender_op', arguments: args, agent, callId: 'post-' + op },
        { isError: false, value: receipt, content: [] },
        async () => ({ kind: 'accept' }),
      )
      return receipt
    },
    dispose() {
      if (activeTransport) {
        try {
          activeTransport.dispose()
        } catch {}
        activeTransport = null
      }
      while (disposers.length) {
        try {
          disposers.pop()?.()
        } catch {}
      }
      fake.dispose()
    },
  }
  cleanups.push(() => fixture.dispose())
  return fixture
}

afterEach(() => {
  while (cleanups.length) {
    try {
      cleanups.pop()?.()
    } catch {}
  }
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe('modeling task view over the packaged client bundle and real ledger chain (Host fixture, not real DSH machines)', () => {
  it.each(['web', 'desktop'] as const)(
    'renders authoritative blender_op ledger updates, no write controls, and reprojects after disconnect (%s)',
    async (profile) => {
      const host = createHost(profile)
      const rootTitle = '只读视图链根任务-' + profile
      const childTitle = '车壳子任务-' + profile
      const rootReceipt = await host.callLedger('modeling_task_create', {
        requirements: requirements(rootTitle),
      })
      const rootId = String(asRecord(asRecord(asRecord(rootReceipt.domain)).task).id)
      const childReceipt = await host.callLedger('modeling_task_create', {
        parent_id: rootId,
        requirements: requirements(childTitle),
      })
      const childId = String(asRecord(asRecord(asRecord(childReceipt.domain)).task).id)
      await host.callLedger('modeling_task_progress', {
        task_id: childId,
        acceptance_version: 1,
        state: 'in_progress',
        note: '子任务推进：车壳初始化',
      })
      const ledgerFile = resolveLedgerFile(host.home, profile, host.agent.id)
      expect(existsSync(ledgerFile)).toBe(true)
      expect(path.basename(ledgerFile)).toMatch(/^ledger-[0-9a-f]{64}\.db$/)
      expect(path.basename(ledgerFile)).not.toContain(host.agent.id)

      const transport = host.registerTransport()
      expect(host.channel).toBe(MODELING_READ_RPC_CHANNEL)

      const hook = createHookReact()
      const plugin = loadClientBundle(hook.react)
      expect(plugin.inject).toEqual(['slots', 'sidebarRight', 'sidebarRightTabs'])
      const client = makeClientHost(host.connection(), profile)
      plugin.apply(client.ctx)
      const connectionInjection = client.injections.find(
        (entry) => entry.names.length === 1 && entry.names[0] === 'connection',
      )
      expect(connectionInjection).toBeTruthy()
      connectionInjection?.fn(client.scope)
      await waitFor(() => client.tabs.some((tab) => tab.id === TAB_ID))
      const tab = client.tabs.find((entry) => entry.id === TAB_ID)
      expect(tab).toBeTruthy()
      expect((tab?.title as () => string)()).toBe(TAB_TITLE)
      const panelEntry = client.registrations.find(
        (entry) => entry.options.name === 'sidebar.right.pane.tab' && entry.options.key === TAB_ID,
      )
      expect(panelEntry).toBeTruthy()
      const mounted = hook.mount(
        panelEntry!.component as (input: Record<string, unknown>) => unknown,
        {
          sessionId: host.agent.id,
        },
      )
      try {
        await waitFor(() => {
          const text = mounted.getText()
          return (
            text.includes(rootTitle) &&
            text.includes(childTitle) &&
            text.includes('子任务推进：车壳初始化') &&
            text.includes('只读 · 实时') &&
            text.includes('进行中')
          )
        }, 6000)
        expect(mounted.getText()).not.toContain('暂不可用')

        const opened = await host.callRead('open', { sessionId: host.agent.id })
        expect(opened.ok).toBe(true)
        if (!opened.ok) throw new Error('open failed: ' + opened.error.code)
        const snapshot = (opened.value as ModelingReadOpenValue).snapshot
        const nodes = flattenNodes(snapshot.tree)
        expect(nodes.map((node) => node.title)).toEqual([rootTitle, childTitle])
        const rendered = mounted.getText()
        for (const node of nodes) {
          expect(rendered).toContain(node.title)
          expect(rendered).toContain('目标：' + String(asRecord(node.acceptance.requirements).goal))
        }
        expect(rendered).toContain('交付门')
        expect(rendered).toContain('阻断')
        expect(rendered).toContain('上次真实核验记录')
        expect(rendered).toContain('缺少交付上下文')
        expect(rendered).toContain('缺少评估证据')
        expect(rendered).toContain('交付：阻断')
        expect(rendered).not.toContain('已放行')
        const childSnapshot = nodes.find((node) => node.id === childId)
        expect(childSnapshot?.progress?.note).toBe('子任务推进：车壳初始化')
        expect(rendered).toContain(childSnapshot!.progress!.note)
        expect(childSnapshot?.status).toBe('in_progress')

        const nodesRendered = elementNodes(mounted.getTree())
        expect(nodesRendered.length).toBeGreaterThan(0)
        const allowedTags = new Set(['div', 'p', 'span', 'h2', 'h3', 'svg', 'path'])
        const tags = [...new Set(nodesRendered.map((node) => String(node.type)))]
        expect(tags.filter((tag) => !allowedTags.has(tag))).toEqual([])
        for (const node of nodesRendered) {
          expect(allowedTags.has(String(node.type))).toBe(true)
          const props = node.props ?? {}
          for (const key of Object.keys(props)) {
            expect(key.startsWith('on')).toBe(false)
            expect(['contentEditable', 'dangerouslySetInnerHTML'].includes(key)).toBe(false)
          }
        }
        expect(rendered).not.toMatch(/<(button|input|select|textarea|form)\b/i)

        transport.dispose()
        await waitFor(() => mounted.getText().includes('暂不可用'), 4000)
        expect(mounted.getText()).toContain('最后成功')
        expect(mounted.getText()).toContain(rootTitle)
        expect(mounted.getText()).toContain('上次真实核验记录')
        expect(mounted.getText()).toContain('不代表当前放行')
        expect(mounted.getText()).not.toContain('当前可交付')

        await host.callLedger('modeling_task_progress', {
          task_id: childId,
          acceptance_version: 1,
          state: 'in_progress',
          note: '断连期间的真实账本更新',
        })
        const restored = host.registerTransport()
        await waitFor(() => {
          const text = mounted.getText()
          return (
            !text.includes('暂不可用') &&
            text.includes('只读 · 实时') &&
            text.includes('断连期间的真实账本更新')
          )
        }, 8000)
        const reopened = await host.callRead('open', { sessionId: host.agent.id })
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) throw new Error('reopen failed: ' + reopened.error.code)
        const afterNodes = flattenNodes((reopened.value as ModelingReadOpenValue).snapshot.tree)
        const afterChild = afterNodes.find((node) => node.id === childId)
        expect(afterChild?.progress?.note).toBe('断连期间的真实账本更新')
        expect(mounted.getText()).toContain(afterChild!.progress!.note)
        expect(mounted.getText()).toContain(childTitle)
        restored.dispose()
      } finally {
        mounted.unmount()
      }
    },
  )
})
