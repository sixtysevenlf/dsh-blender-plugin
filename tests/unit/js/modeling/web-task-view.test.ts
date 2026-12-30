import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { ReactLike } from '../../../../src/surfaces/web/context.js'
import { createWebPlugin } from '../../../../src/surfaces/web/index.js'
import {
  MODELING_TASKS_DESCRIPTION,
  MODELING_TASKS_TAB_ID,
  MODELING_TASKS_TITLE,
  profileKeyOf,
} from '../../../../src/surfaces/web/modeling-tasks.js'
import { TaskViewController } from '../../../../src/modeling/web/view/controller.js'
import {
  createModelingTaskPanel,
  type TaskReact,
} from '../../../../src/modeling/web/view/component.js'
import {
  deliveryGateRow,
  evidenceRows,
  flattenTaskTree,
  formatTaskTime,
  nodeAcceptanceText,
  nodeBlockerText,
  nodeDeliveryGapText,
  nodeGoalText,
  nodeReopenText,
  reopenEventRows,
  summaryText,
  taskStatusLabel,
} from '../../../../src/modeling/web/view/state.js'
import {
  MODELING_READ_MAX_WAIT_MS,
  MODELING_READ_RPC_CHANNEL,
  type ModelingReadNode,
  type ModelingReadSnapshot,
} from '../../../../src/modeling/web/host-read-transport-contract.js'
import { workflowSelectors } from '../../../../src/modeling/rollout.js'
import type { RevisionProvider } from '../../../../src/modeling/tasks/freshness.js'
import { resolveLedgerFile } from '../../../../src/modeling/tasks/ledger-path.js'
import { createTaskLedgerService } from '../../../../src/modeling/tasks/service.js'
import { openLedgerStore, type LedgerStore } from '../../../../src/modeling/tasks/store.js'
import type { EvidenceRecord, ResourceStamp } from '../../../../src/modeling/tasks/types.js'
import { registerModelingReadTransport } from '../../../../src/modeling/web/host-read-transport.js'
import { pkgPath } from '../../../helpers/pkg.js'

const ALPHA2 = '0.4.0-alpha.2'
const PANEL_ENABLE = ['4.1', '4.2', '3.6', '3.7', '3.8', '3.9', '3.10'] as const
const RESOURCE_ID = '11111111-1111-4111-8111-111111111111'
const artifactRoot = pkgPath('temp', 'test-artifacts', 'modeling-web-task-view')
const homes: string[] = []
const stores: LedgerStore[] = []
const disposers: Array<() => unknown> = []

function ok<T>(value: T) {
  return { ok: true as const, value }
}
function fail(code: string, message = 'failed') {
  return { ok: false as const, error: { code, message, details: {} } }
}

function makeNode(overrides: Partial<ModelingReadNode> = {}): ModelingReadNode {
  return {
    id: 'car',
    parentId: null,
    rootId: 'car',
    order: 0,
    title: '建模整车',
    required: true,
    status: 'in_progress',
    done: false,
    staleDone: false,
    blocked: false,
    needsRecovery: false,
    staleReasons: [],
    unmetChildren: [],
    assignee: null,
    acceptance: {
      version: 1,
      source: 'user-request',
      reason: '用户要求',
      parentVersion: null,
      criteria: ['水密闭合'],
      requirements: {
        goal: '制作可编辑整车模型',
        constraints: '保持水密',
        delivery: '可编辑交付',
        acceptance: '水密闭合',
        parameters: '单位毫米',
        budgets: [],
      },
      sourceText: '用户要求制作整车',
      historyVersions: [1],
    },
    progress: {
      note: '推进车壳',
      percent: 20,
      at: 1000,
      actor: { id: 'main-1', role: 'main' },
      seq: 2,
    },
    blockers: {
      blocked: false,
      blockedReason: null,
      dependsOn: [],
      needsRecovery: false,
      recoveryReason: null,
      unmetChildren: [],
      staleReasons: [],
    },
    evidence: [],
    completion: null,
    reopened: null,
    children: [],
    ...overrides,
  }
}

function makeSnapshot(
  tree: ModelingReadNode[],
  seq = 1,
  revision = 'a'.repeat(64),
  events: ModelingReadSnapshot['events'] = [],
): ModelingReadSnapshot {
  const flat: ModelingReadNode[] = []
  const walk = (nodes: ModelingReadNode[]): void => {
    for (const node of nodes) {
      flat.push(node)
      walk(node.children)
    }
  }
  walk(tree)
  return {
    schemaVersion: 1,
    scope: { taskId: null },
    cursor: { version: 1, seq, revision },
    roots: tree.map((node) => node.id),
    tree,
    events,
    resourceRevisions: {},
    summary: {
      taskCount: flat.length,
      doneCount: flat.filter((node) => node.done).length,
      staleDoneCount: flat.filter((node) => node.staleDone).length,
      blockedCount: flat.filter((node) => node.blocked).length,
      needsRecoveryCount: flat.filter((node) => node.needsRecovery).length,
      reopenCount: events.filter((event) => event.type === 'task/reopened').length,
    },
  }
}

function makeConnection() {
  const calls: Array<{
    channel: string
    endpoint: string
    payload: any
    signal?: AbortSignal
  }> = []
  const handlers: Record<string, (payload: any, signal?: AbortSignal) => unknown> = {}
  const connection = {
    rpc: {
      call: async (channel: string, endpoint: string, payload: unknown, signal?: AbortSignal) => {
        calls.push({ channel, endpoint, payload, signal })
        const handler = handlers[endpoint]
        if (!handler) return fail('not_found', 'missing handler')
        return await handler(payload, signal)
      },
    },
  }
  return { connection, calls, handlers }
}

async function flushAsync(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve()
}

async function waitFor(check: () => boolean, timeoutMs = 2500): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

interface ElementNode {
  type: unknown
  props: Record<string, unknown> | null
  children: unknown[]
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

function createHookReact() {
  const elements: ElementNode[] = []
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
      elements.push(element)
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
      rerender(nextProps: Record<string, unknown>) {
        props = nextProps
        dirty = true
        flush()
      },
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
      elements,
    }
  }

  return { react, mount, elements }
}

function makeClientHost(connection?: unknown, profile = 'web') {
  const injections: Array<{ names: string[]; fn: (scope: any) => void }> = []
  const effects: Array<{ fn: () => unknown; label?: string }> = []
  const slots: Array<{ name: string; fn: () => unknown }> = []
  const registrations: Array<{ options: Record<string, unknown>; component: unknown }> = []
  const tabs: Array<Record<string, unknown>> = []
  const opened: string[] = []
  const ctx: any = {
    config: {},
    profileContext: { name: profile },
    get: (name: string) => (name === 'profileContext' ? ctx.profileContext : undefined),
    inject: (names: string[], fn: (scope: any) => void) => {
      injections.push({ names, fn })
    },
    effect: (fn: () => unknown, label?: string) => {
      effects.push({ fn, label })
      const result = fn()
      return typeof result === 'function' ? result : () => {}
    },
    slots: {
      inject: (name: string, fn: () => unknown) => {
        slots.push({ name, fn })
        const result = fn()
        return typeof result === 'function' ? result : () => {}
      },
      register: (options: Record<string, unknown>, component: unknown) => {
        registrations.push({ options, component })
        return () => {}
      },
    },
    sidebarRight: { openTab: (kind: string) => opened.push(kind) },
    sidebarRightTabs: {
      register: (options: Record<string, unknown>) => {
        tabs.push(options)
        return () => {}
      },
    },
  }
  const scope = connection
    ? {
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
    : null
  return { ctx, injections, effects, slots, registrations, tabs, opened, scope }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  while (disposers.length) {
    try {
      disposers.pop()?.()
    } catch {}
  }
  for (const store of stores.splice(0)) {
    try {
      store.close()
    } catch {}
  }
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe('modeling task view display helpers', () => {
  it('formats task status, stale reasons, acceptance, blockers, evidence and reopen rows', () => {
    expect(formatTaskTime(0)).toBe('—')
    expect(formatTaskTime(1760000000000)).not.toBe('—')
    expect(taskStatusLabel('done')).toBe('已完成')
    expect(taskStatusLabel('stale_done')).toBe('已过期')
    expect(taskStatusLabel('needs_recovery')).toBe('待恢复')
    const node = makeNode({
      title: '车壳',
      blocked: true,
      needsRecovery: true,
      staleReasons: ['resource-revision'],
      blockers: {
        blocked: true,
        blockedReason: '等待倒角',
        dependsOn: ['car'],
        needsRecovery: true,
        recoveryReason: '需要重算',
        unmetChildren: ['wheel'],
        staleReasons: ['resource-revision'],
      },
      reopened: { seq: 7, at: 2000, actor: { id: 'main-1', role: 'main' }, reason: '补充倒角' },
      evidence: [
        {
          id: 'ev-1',
          kind: 'observation',
          ref: 'asset:scene:wheel',
          digest: 'a'.repeat(64),
          resources: [],
          ruleVersion: 'rules-v1',
          acceptanceVersion: 1,
          coverage: 'complete',
          fresh: false,
          staleReasons: ['reopened'],
          submittedBy: { id: 'sub-1', role: 'sub' },
          submittedAt: 1000,
          seq: 3,
        },
      ],
    })
    const tree = makeSnapshot([makeNode({ children: [node] })], 1)
    const flat = flattenTaskTree(tree.tree)
    expect(flat.map((row) => [row.node.id, row.depth])).toEqual([
      ['car', 0],
      ['car', 1],
    ])
    expect(nodeGoalText(node)).toContain('制作可编辑整车模型')
    expect(nodeAcceptanceText(node)).toContain('验收 v1')
    expect(nodeAcceptanceText(node)).toContain('水密闭合')
    const blocker = nodeBlockerText(node)
    expect(blocker).toContain('阻塞：等待倒角')
    expect(blocker).toContain('待恢复：需要重算')
    expect(blocker).toContain('资源修订变化')
    expect(nodeReopenText(node)).toContain('补充倒角')
    const evidence = evidenceRows(node)
    expect(evidence).toHaveLength(1)
    expect(evidence[0].fresh).toBe(false)
    expect(evidence[0].owner).toContain('子任务 sub-1')
    expect(evidence[0].staleReasons).toContain('已重开')
    expect(summaryText(tree)).toContain('节点 2')
    const events: ModelingReadSnapshot['events'] = [
      {
        seq: 5,
        id: 'e1',
        type: 'task/reopened',
        at: 1,
        actor: { id: 'main-1', role: 'main' },
        taskId: 'car',
        reason: '第二次',
      },
      {
        seq: 4,
        id: 'e2',
        type: 'task/reopened',
        at: 1,
        actor: { id: 'main-1', role: 'main' },
        taskId: 'car',
        reason: '第一次',
      },
      {
        seq: 4,
        id: 'e2',
        type: 'task/reopened',
        at: 1,
        actor: { id: 'main-1', role: 'main' },
        taskId: 'car',
        reason: '第一次',
      },
      {
        seq: 6,
        id: 'e3',
        type: 'progress/reported',
        at: 1,
        actor: { id: 'main-1', role: 'main' },
        taskId: 'car',
        note: 'x',
      },
    ]
    const reopenRows = reopenEventRows(events)
    expect(reopenRows.map((row) => row.seq)).toEqual([4, 5])
    expect(reopenRows[0].reason).toBe('第一次')
  })

  it('never paints a release with incomplete counts or contradictory task evidence', () => {
    const valid = {
      status: 'released',
      clean: true,
      taskCount: 1,
      releasedCount: 1,
      blockedCount: 0,
      deferredCount: 0,
      reasons: [],
    }
    for (const patch of [
      { blockedCount: 1 },
      { deferredCount: 1 },
      { releasedCount: 0 },
      { taskCount: 1.5 },
      { taskCount: 0, releasedCount: 0 },
      { blockedCount: undefined },
      { reasons: ['evidence-stale'] },
    ]) {
      expect(deliveryGateRow({ deliveryGate: { ...valid, ...patch } })).toBeNull()
    }
    const node = { status: 'released', clean: true, verdictState: 'pass', reasons: [] }
    for (const patch of [
      { verdictState: 'degraded' },
      { verdictState: undefined },
      { reasons: ['evidence-stale'] },
      { missingRules: ['topology'] },
      { missingCoverage: ['budget'] },
      { coverageGaps: [{}] },
    ]) {
      expect(nodeDeliveryGapText({ delivery: { ...node, ...patch } })).not.toContain('已放行')
    }
    expect(
      deliveryGateRow({
        deliveryGate: { ...valid, clean: false, reasons: ['high-risk-accepted'] },
      }),
    ).toMatchObject({ status: 'released', clean: false })
    expect(
      nodeDeliveryGapText({
        delivery: { ...node, clean: false, verdictState: 'fail', reasons: ['high-risk-accepted'] },
      }),
    ).toContain('未洁净')
  })

  it('formats delivery gate summaries and node delivery gaps without echoing untrusted fields', () => {
    const snapshot = {
      ...makeSnapshot([]),
      deliveryGate: {
        status: 'blocked',
        clean: false,
        taskCount: 2,
        releasedCount: 0,
        blockedCount: 1,
        deferredCount: 1,
        reasons: [
          'coverage-incomplete',
          'coverage-degraded',
          '<img src=x onerror=alert(1)>',
          'coverage-incomplete',
        ],
        evil: 'leak-me',
      },
    } as unknown as ModelingReadSnapshot
    const gate = deliveryGateRow(snapshot)
    expect(gate).toMatchObject({ status: 'blocked', statusLabel: '阻断', clean: false })
    expect(gate?.counts).toContain('任务 2')
    expect(gate?.counts).toContain('阻断 1')
    expect(gate?.counts).toContain('暂缓 1')
    expect(gate?.reasons).toContain('覆盖不完整')
    expect(gate?.reasons).toContain('覆盖降级')
    expect(gate?.reasons).not.toContain('<img')
    expect(gate?.reasons).not.toContain('leak-me')
    expect(deliveryGateRow(makeSnapshot([]))).toBeNull()
    expect(deliveryGateRow({ deliveryGate: { status: '<script>x</script>' } })).toBeNull()
    const node = makeNode({
      delivery: {
        status: 'blocked',
        clean: false,
        verdictState: 'degraded',
        reasons: ['coverage-incomplete', '<script>alert(1)</script>'],
        missingRules: ['budget-rule', '<b>bad</b>'],
        missingCoverage: ['evaluated-topology'],
        coverageGaps: [
          { domain: 'budget', reason: 'budget-requirement-missing', detail: '<script>x</script>' },
          { domain: '<img src=x>', reason: '<b>', detail: 'ignored' },
        ],
        evil: 'leak-me',
      },
    })
    const text = nodeDeliveryGapText(node)
    expect(text).toContain('交付：阻断')
    expect(text).toContain('判定 降级')
    expect(text).toContain('budget-rule')
    expect(text).toContain('evaluated-topology')
    expect(text).toContain('budget（budget-requirement-missing）')
    expect(text).toContain('覆盖不完整')
    expect(text).not.toContain('<script')
    expect(text).not.toContain('<img')
    expect(text).not.toContain('<b>')
    expect(text).not.toContain('leak-me')
    expect(nodeDeliveryGapText(makeNode())).toBe('')
  })
})

describe('task view controller state machine', () => {
  it('opens, polls changes, ignores duplicates and stale cursors, and resyncs with snapshot', async () => {
    vi.useFakeTimers()
    const now = 1_000_000
    const { connection, calls, handlers } = makeConnection()
    const s1 = makeSnapshot([makeNode({ title: '初始任务' })], 1, 'a'.repeat(64))
    const s2 = makeSnapshot([makeNode({ title: '新任务' })], 2, 'b'.repeat(64))
    const stale = makeSnapshot([makeNode({ title: '旧任务' })], 1, 'a'.repeat(64))
    const s4 = makeSnapshot([makeNode({ title: '重同步任务' })], 4, 'd'.repeat(64))
    let pending: ((value: unknown) => void) | null = null
    let snapshotCalls = 0
    handlers.open = () => ok({ protocol: 1, token: 'tok-1', expiresAt: now + 60_000, snapshot: s1 })
    handlers.snapshot = () => {
      snapshotCalls += 1
      return ok({ protocol: 1, snapshot: s4, changed: true })
    }
    handlers.changes = (_payload, signal) =>
      new Promise((resolve) => {
        pending = resolve
        signal?.addEventListener(
          'abort',
          () => {
            if (pending === resolve) pending = null
            resolve(fail('unavailable', 'aborted'))
          },
          { once: true },
        )
      })
    const pushChange = (value: unknown): void => {
      const resolve = pending
      pending = null
      resolve?.(value)
    }
    const controller = new TaskViewController({
      connection,
      now: () => now,
      pollWaitMs: 50,
      minPollGapMs: 0,
      reconnectBaseMs: 20,
    })
    controller.start('session-a')
    expect(controller.getState().phase).toBe('loading')
    await flushAsync()
    expect(calls[0]).toMatchObject({ channel: MODELING_READ_RPC_CHANNEL, endpoint: 'open' })
    expect(calls[0].payload).toEqual({ sessionId: 'session-a' })
    expect(controller.getState().phase).toBe('live')
    expect(controller.getState().snapshot?.tree[0].title).toBe('初始任务')
    expect(controller.getState().lastSuccessAt).toBe(now)
    const changesPayload = calls.find((call) => call.endpoint === 'changes')?.payload
    expect(changesPayload).toMatchObject({ token: 'tok-1', waitMs: 50 })
    expect(changesPayload.waitMs).toBeLessThanOrEqual(MODELING_READ_MAX_WAIT_MS)
    pushChange(ok({ protocol: 1, snapshot: s2, changed: true }))
    await flushAsync()
    expect(controller.getState().snapshot?.tree[0].title).toBe('新任务')
    pushChange(ok({ protocol: 1, snapshot: s2, changed: false }))
    await flushAsync()
    expect(controller.getState().snapshot?.tree[0].title).toBe('新任务')
    pushChange(ok({ protocol: 1, snapshot: stale, changed: true }))
    await flushAsync()
    expect(controller.getState().snapshot?.tree[0].title).toBe('新任务')
    pushChange(fail('cursor_invalid', 'bad cursor'))
    await flushAsync()
    expect(snapshotCalls).toBe(1)
    expect(controller.getState().snapshot?.tree[0].title).toBe('重同步任务')
    const serialized = JSON.stringify(controller.getState())
    expect(serialized).not.toContain('tok-1')
    controller.stop()
    const callsAfterStop = calls.length
    await vi.advanceTimersByTimeAsync(500)
    expect(calls.length).toBe(callsAfterStop)
  })

  it('clears credentials on disconnect, reauthorizes on recovery, and reopens after expiry', async () => {
    vi.useFakeTimers()
    let now = 1_000_000
    const { connection, calls, handlers } = makeConnection()
    const s1 = makeSnapshot([makeNode({ title: '断连前任务' })], 1, 'a'.repeat(64))
    const s2 = makeSnapshot([makeNode({ title: '恢复后任务' })], 2, 'b'.repeat(64))
    let openCount = 0
    handlers.open = () => {
      openCount += 1
      if (openCount === 1)
        return ok({ protocol: 1, token: 'tok-1', expiresAt: now + 100, snapshot: s1 })
      if (openCount === 2)
        return ok({ protocol: 1, token: 'tok-2', expiresAt: now + 1000, snapshot: s2 })
      return ok({ protocol: 1, token: 'tok-3', expiresAt: now + 5000, snapshot: s2 })
    }
    let changesCount = 0
    handlers.changes = (payload, signal) => {
      changesCount += 1
      if (changesCount === 1) return fail('unavailable', 'connection lost')
      return new Promise((resolve) => {
        signal?.addEventListener('abort', () => resolve(fail('unavailable', 'aborted')), {
          once: true,
        })
      })
    }
    const controller = new TaskViewController({
      connection,
      now: () => now,
      pollWaitMs: 50,
      reconnectBaseMs: 20,
      reconnectMaxMs: 80,
      minPollGapMs: 5,
    })
    controller.start('session-a')
    await flushAsync()
    const down = controller.getState()
    expect(down.phase).toBe('unavailable')
    expect(down.error).toBeTruthy()
    expect(down.snapshot?.tree[0].title).toBe('断连前任务')
    expect(down.lastSuccessAt).toBe(now)
    expect(JSON.stringify(down)).not.toContain('tok-1')
    await vi.advanceTimersByTimeAsync(20)
    await flushAsync()
    expect(openCount).toBe(2)
    const recovered = controller.getState()
    expect(recovered.phase).toBe('live')
    expect(recovered.snapshot?.tree[0].title).toBe('恢复后任务')
    const latestChanges = [...calls].reverse().find((call) => call.endpoint === 'changes')
    expect(latestChanges?.payload.token).toBe('tok-2')
    now += 1000
    await vi.advanceTimersByTimeAsync(1000)
    await flushAsync()
    expect(controller.getState().phase).toBe('unavailable')
    expect(controller.getState().error).toBeTruthy()
    await vi.advanceTimersByTimeAsync(20)
    await flushAsync()
    expect(openCount).toBe(3)
    expect(controller.getState().phase).toBe('live')
    controller.stop()
    expect(controller.getState().snapshot).toBeNull()
    expect(controller.getState().lastSuccessAt).toBeNull()
  })

  it('does not busy-wait when changes returns unchanged immediately', async () => {
    vi.useFakeTimers()
    const { connection, calls, handlers } = makeConnection()
    const s1 = makeSnapshot([makeNode({ title: '静默任务' })], 1)
    handlers.open = () => ok({ protocol: 1, token: 'tok-1', expiresAt: 2_000_000, snapshot: s1 })
    handlers.changes = () => ok({ protocol: 1, snapshot: s1, changed: false })
    const controller = new TaskViewController({
      connection,
      now: () => 1_000_000,
      pollWaitMs: 10,
      minPollGapMs: 30,
      reconnectBaseMs: 20,
    })
    controller.start('session-a')
    await flushAsync()
    await vi.advanceTimersByTimeAsync(100)
    const count = calls.filter((call) => call.endpoint === 'changes').length
    expect(count).toBeGreaterThanOrEqual(1)
    expect(count).toBeLessThanOrEqual(6)
    controller.stop()
    const after = calls.filter((call) => call.endpoint === 'changes').length
    await vi.advanceTimersByTimeAsync(200)
    expect(calls.filter((call) => call.endpoint === 'changes').length).toBe(after)
  })

  it('clears old data on session and profile switch and ignores delayed old responses', async () => {
    vi.useFakeTimers()
    const { connection, calls, handlers } = makeConnection()
    const sa = makeSnapshot([makeNode({ title: '会话 A 任务' })], 1, 'a'.repeat(64))
    const sb = makeSnapshot([makeNode({ title: '会话 B 任务' })], 2, 'b'.repeat(64))
    const openBySession = new Map<string, unknown>()
    handlers.open = (payload) => ok(openBySession.get(payload.sessionId))
    openBySession.set('session-a', {
      protocol: 1,
      token: 'tok-a',
      expiresAt: 2_000_000,
      snapshot: sa,
    })
    openBySession.set('session-b', {
      protocol: 1,
      token: 'tok-b',
      expiresAt: 2_000_000,
      snapshot: sb,
    })
    const signals: AbortSignal[] = []
    handlers.changes = (payload, signal) => {
      if (signal) signals.push(signal)
      return new Promise((resolve) => {
        signal?.addEventListener('abort', () => resolve(fail('unavailable', 'aborted')), {
          once: true,
        })
      })
    }
    const controller = new TaskViewController({
      connection,
      profileKey: 'web',
      now: () => 1_000_000,
      pollWaitMs: 50,
      reconnectBaseMs: 20,
    })
    controller.start('session-a', 'web')
    await flushAsync()
    expect(controller.getState().snapshot?.tree[0].title).toBe('会话 A 任务')
    controller.start('session-b', 'web')
    expect(controller.getState().sessionId).toBe('session-b')
    expect(controller.getState().snapshot).toBeNull()
    expect(controller.getState().lastSuccessAt).toBeNull()
    expect(signals[0]?.aborted).toBe(true)
    await flushAsync()
    expect(controller.getState().snapshot?.tree[0].title).toBe('会话 B 任务')
    controller.setProfile('desktop')
    expect(controller.getState().profileKey).toBe('desktop')
    expect(controller.getState().snapshot).toBeNull()
    expect(controller.getState().lastSuccessAt).toBeNull()
    await flushAsync()
    expect(controller.getState().snapshot?.tree[0].title).toBe('会话 B 任务')
    const openCalls = calls.filter((call) => call.endpoint === 'open')
    expect(openCalls.map((call) => call.payload.sessionId)).toEqual([
      'session-a',
      'session-b',
      'session-b',
    ])
    controller.stop()
  })
})

describe('modeling task panel component and registration', () => {
  it('mounts only after the real status reports the panel available and renders the registered component', async () => {
    vi.useFakeTimers()
    const { connection, calls, handlers } = makeConnection()
    const snapshot = makeSnapshot(
      [
        makeNode({
          children: [
            makeNode({
              id: 'wheel',
              parentId: 'car',
              rootId: 'car',
              order: 0,
              title: '车轮',
              status: 'stale_done',
              done: false,
              staleDone: true,
              staleReasons: ['reopened'],
              reopened: {
                seq: 6,
                at: 2000,
                actor: { id: 'main-1', role: 'main' },
                reason: '补充倒角',
              },
              evidence: [
                {
                  id: 'ev-1',
                  kind: 'observation',
                  ref: 'asset:scene:wheel',
                  digest: 'a'.repeat(64),
                  resources: [],
                  ruleVersion: 'rules-v1',
                  acceptanceVersion: 1,
                  coverage: 'complete',
                  fresh: false,
                  staleReasons: ['reopened'],
                  submittedBy: { id: 'sub-1', role: 'sub' },
                  submittedAt: 1000,
                  seq: 3,
                },
              ],
            }),
          ],
        }),
      ],
      2,
      'b'.repeat(64),
      [
        {
          seq: 6,
          id: 'evt-1',
          type: 'task/reopened',
          at: 2000,
          actor: { id: 'main-1', role: 'main' },
          taskId: 'wheel',
          reason: '补充倒角',
        },
      ],
    )
    handlers.status = () =>
      ok({ protocol: 1, enabled: true, projection: true, transport: true, panel: true })
    handlers.open = () =>
      ok({ protocol: 1, token: 'secret-token-xyz', expiresAt: 2_000_000, snapshot })
    handlers.changes = (_payload, signal) =>
      new Promise((resolve) => {
        signal?.addEventListener('abort', () => resolve(fail('unavailable', 'aborted')), {
          once: true,
        })
      })
    const hook = createHookReact()
    const plugin = createWebPlugin(hook.react as unknown as ReactLike, {
      modelingTasks: { pollWaitMs: 50, reconnectBaseMs: 20, minPollGapMs: 5 },
    })
    const host = makeClientHost(connection)
    plugin.apply(host.ctx)
    expect(plugin.inject).toEqual(['slots', 'sidebarRight', 'sidebarRightTabs'])
    expect(host.tabs.map((tab) => tab.id)).toEqual(['blender-presence'])
    expect(host.slots.map((slot) => slot.name)).toEqual([
      'conversation.input.dock',
      'sidebar.right.pane.tab',
      'plugins.row.config',
      'settings.section',
    ])
    const connectionInjection = host.injections.find((entry) => entry.names[0] === 'connection')
    expect(connectionInjection).toBeTruthy()
    connectionInjection!.fn(host.scope)
    await flushAsync()
    const modelingTab = host.tabs.find((tab) => tab.id === MODELING_TASKS_TAB_ID)
    expect(modelingTab).toBeTruthy()
    expect(modelingTab).toMatchObject({
      id: MODELING_TASKS_TAB_ID,
      kind: MODELING_TASKS_TAB_ID,
      priority: 'extension',
    })
    expect((modelingTab!.title as () => string)()).toBe(MODELING_TASKS_TITLE)
    const guide = (modelingTab!.guide as Array<Record<string, unknown>>)[0]
    expect(guide).toMatchObject({ id: 'tasks', order: 41 })
    expect((guide.title as () => string)()).toBe(MODELING_TASKS_TITLE)
    expect((guide.description as () => string)()).toBe(MODELING_TASKS_DESCRIPTION)
    expect(guide.icon).toBeTypeOf('function')
    const modelingPanel = host.registrations.find(
      (entry) =>
        entry.options.name === 'sidebar.right.pane.tab' &&
        entry.options.key === MODELING_TASKS_TAB_ID,
    )
    expect(modelingPanel).toBeTruthy()
    expect(modelingPanel!.component).toBeTypeOf('function')
    expect(host.registrations.some((entry) => entry.options.key === 'blender-presence')).toBe(true)
    expect(host.opened).toEqual([])
    expect(calls[0]).toMatchObject({ channel: MODELING_READ_RPC_CHANNEL, endpoint: 'status' })

    const mounted = hook.mount(
      modelingPanel!.component as (input: Record<string, unknown>) => unknown,
      { sessionId: 'session-a' },
    )
    await flushAsync()
    const text = mounted.getText()
    expect(text).toContain(MODELING_TASKS_TITLE)
    expect(text).toContain('只读')
    expect(text).toContain('最后成功')
    expect(text).toContain('建模整车')
    expect(text).toContain('目标：制作可编辑整车模型')
    expect(text).toContain('验收 v1')
    expect(text).toContain('水密闭合')
    expect(text).toContain('车轮')
    expect(text).toContain('已过期')
    expect(text).toContain('已重开')
    expect(text).toContain('补充倒角')
    expect(text).toContain('证据 observation asset:scene:wheel')
    expect(text).toContain('子任务 sub-1')
    expect(text).toContain('重开记录')
    expect(text).not.toContain('secret-token-xyz')
    expect(
      calls.some((call) => call.endpoint === 'open' && call.payload.sessionId === 'session-a'),
    ).toBe(true)
    expect(calls.some((call) => call.endpoint === 'changes')).toBe(true)
    const nodes = elementNodes(mounted.getTree())
    const tags = nodes.map((node) => String(node.type))
    for (const forbidden of ['button', 'input', 'textarea', 'select', 'form', 'a']) {
      expect(tags).not.toContain(forbidden)
    }
    for (const node of nodes) {
      const props = node.props || {}
      expect(Object.hasOwn(props, 'dangerouslySetInnerHTML')).toBe(false)
      expect(Object.hasOwn(props, 'innerHTML')).toBe(false)
      expect(Object.hasOwn(props, 'onClick')).toBe(false)
      expect(Object.hasOwn(props, 'onSubmit')).toBe(false)
      expect(Object.hasOwn(props, 'contentEditable')).toBe(false)
    }
    mounted.unmount()
    expect(host.opened).toEqual([])
    host.ctx.sidebarRight.openTab(MODELING_TASKS_TAB_ID)
    expect(host.opened).toEqual([MODELING_TASKS_TAB_ID])
  })

  it('keeps the old surfaces and does not mount the tab when status is disabled or unavailable', async () => {
    const hook = createHookReact()
    const disabled = makeConnection()
    disabled.handlers.status = () =>
      ok({ protocol: 1, enabled: false, projection: true, transport: true, panel: false })
    const plugin = createWebPlugin(hook.react as unknown as ReactLike)
    const host = makeClientHost(disabled.connection)
    plugin.apply(host.ctx)
    host.injections.find((entry) => entry.names[0] === 'connection')!.fn(host.scope)
    await flushAsync()
    expect(host.tabs.map((tab) => tab.id)).toEqual(['blender-presence'])
    expect(host.registrations).toHaveLength(4)
    expect(host.opened).toEqual([])

    const unavailable = makeConnection()
    unavailable.handlers.status = () => fail('forbidden', 'owner required')
    const hook2 = createHookReact()
    const plugin2 = createWebPlugin(hook2.react as unknown as ReactLike)
    const host2 = makeClientHost(unavailable.connection)
    plugin2.apply(host2.ctx)
    host2.injections.find((entry) => entry.names[0] === 'connection')!.fn(host2.scope)
    await flushAsync()
    expect(host2.tabs.map((tab) => tab.id)).toEqual(['blender-presence'])
    expect(host2.registrations).toHaveLength(4)
  })

  it('renders untrusted text literally and never creates HTML elements from task content', async () => {
    const { connection, handlers } = makeConnection()
    const payload = '<img src=x onerror=alert(1)>'
    const snapshot = makeSnapshot([
      makeNode({
        title: payload,
        acceptance: {
          ...makeNode().acceptance,
          criteria: ['<b onmouseover=1>x</b>'],
          requirements: {
            ...makeNode().acceptance.requirements!,
            goal: '<script>alert(1)</script>',
          },
        },
        evidence: [
          {
            id: 'ev-x',
            kind: 'observation',
            ref: '<iframe src=javascript:alert(1)>',
            digest: null,
            resources: [],
            ruleVersion: 'rules-v1',
            acceptanceVersion: 1,
            coverage: null,
            fresh: true,
            staleReasons: [],
            submittedBy: { id: '<svg onload=1>', role: 'main' },
            submittedAt: null,
            seq: null,
          },
        ],
      }),
    ])
    handlers.open = () => ok({ protocol: 1, token: 'tok', expiresAt: 2_000_000, snapshot })
    handlers.changes = (_payload, signal) =>
      new Promise((resolve) => {
        signal?.addEventListener('abort', () => resolve(fail('unavailable', 'aborted')), {
          once: true,
        })
      })
    const hook = createHookReact()
    const view = createModelingTaskPanel(hook.react, {
      connection,
      profileOf: () => 'web',
      pollWaitMs: 50,
      reconnectBaseMs: 20,
    })
    const mounted = hook.mount(view.Panel, { sessionId: 'session-a' })
    await flushAsync()
    const text = mounted.getText()
    expect(text).toContain(payload)
    expect(text).toContain('<script>alert(1)</script>')
    expect(text).toContain('<iframe src=javascript:alert(1)>')
    const nodes = elementNodes(mounted.getTree())
    const tags = nodes.map((node) => String(node.type))
    expect(tags).not.toContain('img')
    expect(tags).not.toContain('script')
    expect(tags).not.toContain('iframe')
    expect(tags).not.toContain('svg')
    expect(tags).not.toContain('b')
    for (const node of nodes) {
      expect(Object.hasOwn(node.props || {}, 'dangerouslySetInnerHTML')).toBe(false)
      expect(Object.hasOwn(node.props || {}, 'innerHTML')).toBe(false)
    }
    mounted.unmount()
  })

  it('clears on session and profile switch, marks disconnected snapshots unavailable, and recovers by reauthorizing', async () => {
    vi.useFakeTimers()
    const now = 1_000_000
    let profile = 'web'
    const { connection, calls, handlers } = makeConnection()
    const sa = makeSnapshot([makeNode({ title: '会话 A 任务' })], 1, 'a'.repeat(64))
    const sb = makeSnapshot([makeNode({ title: '会话 B 任务' })], 2, 'b'.repeat(64))
    const sc = makeSnapshot([makeNode({ title: '切 Profile 后任务' })], 3, 'c'.repeat(64))
    const sd = makeSnapshot([makeNode({ title: '恢复后任务' })], 4, 'd'.repeat(64))
    let openCount = 0
    let failChanges = false
    const pendingChange: { current: ((value: unknown) => void) | null } = { current: null }
    handlers.open = (payload) => {
      openCount += 1
      const snapshot =
        payload.sessionId === 'session-a' ? sa : openCount === 2 ? sb : openCount === 3 ? sc : sd
      return ok({ protocol: 1, token: 'tok-' + openCount, expiresAt: now + 60_000, snapshot })
    }
    handlers.changes = (payload, signal) => {
      if (failChanges) return fail('unavailable', 'connection lost')
      return new Promise((resolve) => {
        pendingChange.current = resolve
        signal?.addEventListener('abort', () => resolve(fail('unavailable', 'aborted')), {
          once: true,
        })
      })
    }
    const hook = createHookReact()
    const view = createModelingTaskPanel(hook.react, {
      connection,
      profileOf: () => profile,
      now: () => now,
      pollWaitMs: 50,
      reconnectBaseMs: 20,
      minPollGapMs: 5,
    })
    const mounted = hook.mount(view.Panel, { sessionId: 'session-a' })
    await flushAsync()
    expect(mounted.getText()).toContain('会话 A 任务')
    mounted.rerender({ sessionId: 'session-b' })
    expect(mounted.getText()).not.toContain('会话 A 任务')
    await flushAsync()
    expect(mounted.getText()).toContain('会话 B 任务')
    profile = 'desktop'
    mounted.rerender({ sessionId: 'session-b' })
    expect(mounted.getText()).not.toContain('会话 B 任务')
    await flushAsync()
    expect(mounted.getText()).toContain('切 Profile 后任务')
    failChanges = true
    pendingChange.current?.(fail('unavailable', 'connection lost'))
    await flushAsync()
    expect(mounted.getText()).toContain('暂不可用')
    expect(mounted.getText()).toContain('最后成功')
    expect(mounted.getText()).toContain('切 Profile 后任务')
    failChanges = false
    await vi.advanceTimersByTimeAsync(20)
    await flushAsync()
    expect(mounted.getText()).toContain('恢复后任务')
    expect(mounted.getText()).not.toContain('暂不可用')
    expect(openCount).toBeGreaterThanOrEqual(4)
    const openPayloads = calls
      .filter((call) => call.endpoint === 'open')
      .map((call) => call.payload.sessionId)
    expect(openPayloads).toContain('session-b')
    mounted.unmount()
    const countAfterUnmount = calls.length
    await vi.advanceTimersByTimeAsync(200)
    expect(calls.length).toBe(countAfterUnmount)
  })

  it('shows empty and initial failure states explicitly', async () => {
    const empty = makeConnection()
    const emptySnapshot = makeSnapshot([], 1)
    empty.handlers.open = () =>
      ok({ protocol: 1, token: 'tok', expiresAt: 2_000_000, snapshot: emptySnapshot })
    empty.handlers.changes = (_payload, signal) =>
      new Promise((resolve) => {
        signal?.addEventListener('abort', () => resolve(fail('unavailable', 'aborted')), {
          once: true,
        })
      })
    const hook = createHookReact()
    const view = createModelingTaskPanel(hook.react, {
      connection: empty.connection,
      profileOf: () => 'web',
    })
    const mounted = hook.mount(view.Panel, { sessionId: 'session-a' })
    await flushAsync()
    expect(mounted.getText()).toContain('还没有建模任务记录')
    expect(mounted.getText()).toContain('只读')
    mounted.unmount()

    const denied = makeConnection()
    denied.handlers.open = () => fail('forbidden', 'owner required')
    const hook2 = createHookReact()
    const view2 = createModelingTaskPanel(hook2.react, {
      connection: denied.connection,
      profileOf: () => 'web',
      reconnectBaseMs: 1000,
    })
    const mounted2 = hook2.mount(view2.Panel, { sessionId: 'session-a' })
    await flushAsync()
    expect(mounted2.getText()).toContain('暂不可用')
    expect(mounted2.getText()).not.toContain('只读 · 实时')
    mounted2.unmount()
  })

  it('renders delivery gate summary and node delivery gaps without conflating completion with final pass', async () => {
    const { connection, handlers } = makeConnection()
    const root = makeNode({
      id: 'car',
      title: '已完成的整车任务',
      status: 'done',
      done: true,
      delivery: {
        status: 'blocked',
        clean: false,
        verdictState: 'degraded',
        reasons: ['coverage-incomplete', 'coverage-degraded', '<img src=x onerror=alert(1)>'],
        missingRules: ['budget-rule', '<b>bad</b>'],
        missingCoverage: ['evaluated-topology'],
        coverageGaps: [
          { domain: 'budget', reason: 'budget-requirement-missing', detail: '<script>x</script>' },
        ],
        evil: 'leak-me',
      },
    })
    const snapshot = {
      ...makeSnapshot([root], 1),
      deliveryGate: {
        status: 'blocked',
        clean: false,
        taskCount: 1,
        releasedCount: 0,
        blockedCount: 1,
        deferredCount: 0,
        reasons: ['coverage-incomplete', 'coverage-degraded', '<img src=x onerror=alert(1)>'],
        evil: 'gate-leak',
      },
    } as unknown as ModelingReadSnapshot
    handlers.open = () => ok({ protocol: 1, token: 'tok', expiresAt: 2_000_000, snapshot })
    handlers.changes = (_payload, signal) =>
      new Promise((resolve) => {
        signal?.addEventListener('abort', () => resolve(fail('unavailable', 'aborted')), {
          once: true,
        })
      })
    const hook = createHookReact()
    const view = createModelingTaskPanel(hook.react, {
      connection,
      profileOf: () => 'web',
      pollWaitMs: 50,
      reconnectBaseMs: 20,
    })
    const mounted = hook.mount(view.Panel, { sessionId: 'session-a' })
    await flushAsync()
    const text = mounted.getText()
    expect(text).toContain('已完成')
    expect(text).toContain('交付门')
    expect(text).toContain('阻断')
    expect(text).toContain('上次真实核验记录')
    expect(text).toContain('任务完成不等于最终通过')
    expect(text).toContain('任务 1')
    expect(text).toContain('覆盖不完整')
    expect(text).toContain('覆盖降级')
    expect(text).toContain('交付：阻断')
    expect(text).toContain('判定 降级')
    expect(text).toContain('budget-rule')
    expect(text).toContain('evaluated-topology')
    expect(text).toContain('budget（budget-requirement-missing）')
    expect(text).not.toContain('<img')
    expect(text).not.toContain('<b>')
    expect(text).not.toContain('<script')
    expect(text).not.toContain('leak-me')
    expect(text).not.toContain('gate-leak')
    expect(text).not.toContain('已放行')
    const nodes = elementNodes(mounted.getTree())
    const tags = nodes.map((node) => String(node.type))
    for (const forbidden of [
      'button',
      'input',
      'textarea',
      'select',
      'form',
      'img',
      'script',
      'b',
    ]) {
      expect(tags).not.toContain(forbidden)
    }
    mounted.unmount()
  })

  it('shows a clean released gate as the last real verification record while live', async () => {
    const { connection, handlers } = makeConnection()
    const snapshot = {
      ...makeSnapshot(
        [
          makeNode({
            status: 'done',
            done: true,
            delivery: {
              status: 'released',
              clean: true,
              verdictState: 'pass',
              reasons: [],
              missingRules: [],
              missingCoverage: [],
              coverageGaps: [],
            },
          }),
        ],
        1,
      ),
      deliveryGate: {
        status: 'released',
        clean: true,
        taskCount: 1,
        releasedCount: 1,
        blockedCount: 0,
        deferredCount: 0,
        reasons: [],
      },
    } as unknown as ModelingReadSnapshot
    handlers.open = () => ok({ protocol: 1, token: 'tok', expiresAt: 2_000_000, snapshot })
    handlers.changes = (_payload, signal) =>
      new Promise((resolve) => {
        signal?.addEventListener('abort', () => resolve(fail('unavailable', 'aborted')), {
          once: true,
        })
      })
    const hook = createHookReact()
    const view = createModelingTaskPanel(hook.react, {
      connection,
      profileOf: () => 'web',
      pollWaitMs: 50,
      reconnectBaseMs: 20,
    })
    const mounted = hook.mount(view.Panel, { sessionId: 'session-a' })
    await flushAsync()
    const text = mounted.getText()
    expect(text).toContain('交付门')
    expect(text).toContain('已放行')
    expect(text).toContain('上次真实核验记录')
    expect(text).toContain('放行 1')
    expect(text).toContain('只读 · 实时')
    expect(text).not.toContain('暂不可用')
    expect(text).not.toContain('不代表当前放行')
    mounted.unmount()
  })

  it('never presents an offline snapshot as a current release', async () => {
    const { connection, handlers } = makeConnection()
    const snapshot = {
      ...makeSnapshot(
        [
          makeNode({
            status: 'done',
            done: true,
            delivery: {
              status: 'released',
              clean: true,
              verdictState: 'pass',
              reasons: [],
            },
          }),
        ],
        1,
      ),
      deliveryGate: {
        status: 'released',
        clean: true,
        taskCount: 1,
        releasedCount: 1,
        blockedCount: 0,
        deferredCount: 0,
        reasons: [],
      },
    } as unknown as ModelingReadSnapshot
    handlers.open = () => ok({ protocol: 1, token: 'tok', expiresAt: 2_000_000, snapshot })
    handlers.changes = () => fail('unavailable', 'connection lost')
    const hook = createHookReact()
    const view = createModelingTaskPanel(hook.react, {
      connection,
      profileOf: () => 'web',
      pollWaitMs: 50,
      reconnectBaseMs: 1000,
    })
    const mounted = hook.mount(view.Panel, { sessionId: 'session-a' })
    await waitFor(() => mounted.getText().includes('暂不可用'))
    const text = mounted.getText()
    expect(text).toContain('上次真实核验记录')
    expect(text).toContain('离线快照')
    expect(text).toContain('不代表当前放行')
    expect(text).toContain('上次记录 · 已放行')
    expect(text).toContain('交付：上次记录 · 已放行')
    expect(text).not.toContain('交付：已放行')
    expect(text).not.toContain('只读 · 实时')
    expect(text).not.toContain('当前可交付')
    mounted.unmount()
  })

  it('renders legacy snapshots without delivery fields safely', async () => {
    const { connection, handlers } = makeConnection()
    const snapshot = makeSnapshot([makeNode({ title: '旧版快照任务' })], 1)
    handlers.open = () => ok({ protocol: 1, token: 'tok', expiresAt: 2_000_000, snapshot })
    handlers.changes = (_payload, signal) =>
      new Promise((resolve) => {
        signal?.addEventListener('abort', () => resolve(fail('unavailable', 'aborted')), {
          once: true,
        })
      })
    const hook = createHookReact()
    const view = createModelingTaskPanel(hook.react, {
      connection,
      profileOf: () => 'web',
      pollWaitMs: 50,
      reconnectBaseMs: 20,
    })
    const mounted = hook.mount(view.Panel, { sessionId: 'session-a' })
    await flushAsync()
    const text = mounted.getText()
    expect(text).toContain('旧版快照任务')
    expect(text).not.toContain('交付门')
    expect(text).not.toContain('交付：')
    expect(text).not.toContain('已放行')
    expect(text).not.toContain('当前可交付')
    mounted.unmount()
  })

  it('renders with a guarded Cordis context when the optional profile service is absent', () => {
    const guarded = (profile?: string) =>
      new Proxy(
        {
          get: (key: string) =>
            key === 'profileContext' && profile ? { name: profile } : undefined,
        },
        {
          get(target, key, receiver) {
            if (key === 'profileContext') throw new Error('cannot get property without inject')
            return Reflect.get(target, key, receiver)
          },
        },
      )
    expect(profileKeyOf(guarded(), guarded('desktop'))).toBe('desktop')
    expect(profileKeyOf(guarded('web'))).toBe('web')
    expect(profileKeyOf(guarded(), guarded())).toBe('default')
    expect(
      profileKeyOf({
        get: () => {
          throw new Error('service unavailable')
        },
      }),
    ).toBe('default')
  })

  it('reads the client profile key from profileContext or get()', () => {
    expect(profileKeyOf({ profileContext: { name: 'desktop' } })).toBe('desktop')
    expect(
      profileKeyOf({
        get: (name: string) => (name === 'profileContext' ? { name: 'web' } : undefined),
      }),
    ).toBe('web')
    expect(profileKeyOf({}, { get: () => ({ name: 'desktop' }) })).toBe('desktop')
    expect(profileKeyOf({})).toBe('default')
  })
})

describe('modeling task view over the real registered host transport (Host fixture, not a real DSH machine)', () => {
  function createFixture() {
    mkdirSync(artifactRoot, { recursive: true })
    const home = mkdtempSync(path.join(artifactRoot, 'home-'))
    homes.push(home)
    const profile = 'web' as const
    const sessionId = 'session-a'
    const env = {
      DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({
        [profile]: { version: ALPHA2, enable: [...PANEL_ENABLE] },
      }),
    }
    const file = resolveLedgerFile(home, profile, sessionId)
    mkdirSync(path.dirname(file), { recursive: true })
    const store = openLedgerStore(file)
    stores.push(store)
    const archives = new Map<string, EvidenceRecord>()
    const resources = new Map<string, ResourceStamp>()
    const rules = new Map<string, string>()
    const provider: RevisionProvider = {
      resolveEvidence: (taskId, evidenceId) => archives.get(taskId + '/' + evidenceId),
      currentResource: (resourceId) => resources.get(resourceId),
      currentRuleVersion: (taskId, kind) => rules.get(taskId + '/' + kind),
    }
    const mainCaller = { id: sessionId, role: 'main' as const }
    const subCaller = { id: 'sub-1', role: 'sub' as const, parentId: sessionId }
    const service = createTaskLedgerService(store, provider)
    service.createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '建模整车',
      required: true,
      acceptance: {
        version: 1,
        criteria: ['水密闭合'],
        source: 'user-request',
        reason: '用户要求',
        parentVersion: null,
        requirements: {
          goal: '制作可编辑整车模型',
          constraints: '保持水密',
          delivery: '可编辑交付',
          acceptance: '水密闭合',
          parameters: '单位毫米',
          budgets: [],
        },
      },
    })
    service.createTask(mainCaller, {
      taskId: 'shell',
      parentTaskId: 'car',
      order: 0,
      title: '车壳',
      required: true,
      acceptance: {
        version: 1,
        criteria: ['曲面平顺'],
        source: 'main-decision',
        reason: '拆分',
        parentVersion: null,
      },
    })
    service.reportProgress(mainCaller, { taskId: 'shell', note: '推进车壳', percent: 20 })
    service.createTask(mainCaller, {
      taskId: 'wheel',
      parentTaskId: 'car',
      order: 1,
      title: '车轮',
      required: true,
      acceptance: {
        version: 1,
        criteria: ['圆度'],
        source: 'main-decision',
        reason: '拆分',
        parentVersion: null,
      },
    })
    service.assign(mainCaller, { taskId: 'wheel', assignee: { id: 'sub-1', role: 'sub' } })
    const record: EvidenceRecord = {
      id: 'ev-1',
      kind: 'observation',
      ref: 'asset:scene:wheel',
      digest: 'a'.repeat(64),
      resources: [{ resourceId: RESOURCE_ID, revision: 1, kind: 'mesh', generation: 1 }],
      ruleVersion: 'rules-v1',
      acceptanceVersion: 1,
      coverage: 'complete',
    }
    archives.set('wheel/ev-1', record)
    rules.set('wheel/observation', 'rules-v1')
    resources.set(RESOURCE_ID, {
      resourceId: RESOURCE_ID,
      revision: 1,
      kind: 'mesh',
      generation: 1,
    })
    service.submitEvidence(subCaller, { taskId: 'wheel', evidence: record })
    service.recordCompletion(mainCaller, {
      taskId: 'wheel',
      acceptanceVersion: 1,
      evidenceIds: ['ev-1'],
    })
    service.reopen(mainCaller, { taskId: 'wheel', reason: '补充倒角' })
    store.close()
    stores.splice(stores.indexOf(store), 1)

    const agent = {
      id: sessionId,
      options: { subagentDepth: 0 },
      session: { id: sessionId, header: { id: sessionId, origin: 'main', delegationDepth: 0 } },
    }
    const agents = new Map<string, unknown>([[sessionId, agent]])
    const rootMap = new WeakMap<object, unknown>([[agent, agent]])
    let handler:
      | ((endpoint: string, payload: unknown, signal?: unknown, peer?: unknown) => Promise<unknown>)
      | null = null
    let channel = ''
    const on = () => () => {}
    const effect = (fn: () => unknown) => {
      const result = fn()
      return typeof result === 'function' ? result : () => {}
    }
    const scope = {
      connection: {
        rpc: {
          handle(name: string, fn: typeof handler) {
            channel = name
            handler = fn
            return () => {}
          },
        },
      },
      webServer: {},
      agents: { get: (id: string) => agents.get(id) },
      subagents: { rootOf: (value: unknown) => rootMap.get(value as object) ?? value },
      on,
      effect,
      get: () => undefined,
    }
    const hostCtx = {
      profileContext: { name: profile },
      inject: (_names: string[], callback: (value: unknown) => void) => callback(scope),
      get: () => undefined,
      on,
      effect,
      logger: { warn() {}, info() {}, error() {}, debug() {} },
    }
    const selectors = workflowSelectors(profile, env)
    const registration = registerModelingReadTransport(hostCtx as never, {
      profile,
      home,
      selectors,
      provider,
      pollIntervalMs: 10,
      maxWaitMs: 400,
    })
    disposers.push(() => registration?.dispose())
    const peer = () => ({
      id: 'browser-peer',
      principal: { kind: 'owner' },
      interactions: 'answer',
      ctx: {},
    })
    let failChanges = false
    let openCalls = 0
    const tokens: string[] = []
    const connection = {
      rpc: {
        call: async (callChannel: string, endpoint: string, payload: any, signal?: AbortSignal) => {
          if (callChannel !== MODELING_READ_RPC_CHANNEL) return fail('not_found', 'unknown channel')
          if (!handler) return fail('unavailable', 'missing handler')
          if (endpoint === 'open') openCalls += 1
          if (endpoint === 'changes') {
            if (typeof payload?.token === 'string') tokens.push(payload.token)
            if (failChanges) return fail('unavailable', 'connection lost')
          }
          return await handler(endpoint, payload, signal, peer())
        },
      },
    }
    const write = (run: (ledger: ReturnType<typeof createTaskLedgerService>) => void) => {
      const writer = openLedgerStore(file)
      stores.push(writer)
      try {
        run(createTaskLedgerService(writer, provider))
      } finally {
        writer.close()
        stores.splice(stores.indexOf(writer), 1)
      }
    }
    return {
      profile,
      sessionId,
      file,
      channel,
      connection,
      write,
      setFailChanges(value: boolean) {
        failChanges = value
      },
      getOpenCalls: () => openCalls,
      tokens,
      mainCaller,
    }
  }

  it('discovers via status, opens, renders live ledger updates, marks disconnect unavailable, and reauthorizes on recovery', async () => {
    const fixture = createFixture()
    expect(fixture.channel).toBe(MODELING_READ_RPC_CHANNEL)
    const hook = createHookReact()
    const plugin = createWebPlugin(hook.react as unknown as ReactLike, {
      modelingTasks: { pollWaitMs: 80, reconnectBaseMs: 15, reconnectMaxMs: 40, minPollGapMs: 5 },
    })
    const host = makeClientHost(fixture.connection)
    plugin.apply(host.ctx)
    host.injections.find((entry) => entry.names[0] === 'connection')!.fn(host.scope)
    await waitFor(() => host.tabs.some((tab) => tab.id === MODELING_TASKS_TAB_ID))
    const panel = host.registrations.find(
      (entry) =>
        entry.options.name === 'sidebar.right.pane.tab' &&
        entry.options.key === MODELING_TASKS_TAB_ID,
    )
    expect(panel).toBeTruthy()
    const mounted = hook.mount(panel!.component as (input: Record<string, unknown>) => unknown, {
      sessionId: fixture.sessionId,
    })
    await waitFor(() => {
      const text = mounted.getText()
      return (
        text.includes('建模整车') &&
        text.includes('车壳') &&
        text.includes('车轮') &&
        text.includes('制作可编辑整车模型') &&
        text.includes('水密闭合') &&
        text.includes('已重开') &&
        text.includes('补充倒角') &&
        text.includes('证据 observation asset:scene:wheel') &&
        text.includes('子任务 sub-1') &&
        text.includes('只读')
      )
    })
    expect(mounted.getText()).not.toContain('暂不可用')
    expect(fixture.getOpenCalls()).toBe(1)
    expect(fixture.tokens.length).toBeGreaterThanOrEqual(1)
    const firstToken = fixture.tokens[0]
    expect(firstToken.length).toBeGreaterThanOrEqual(32)

    fixture.write((ledger) =>
      ledger.reportProgress(fixture.mainCaller, {
        taskId: 'shell',
        note: '完成车壳',
        percent: 100,
      }),
    )
    await waitFor(() => mounted.getText().includes('完成车壳'))
    expect(mounted.getText()).toContain('建模整车')

    fixture.setFailChanges(true)
    await waitFor(() => mounted.getText().includes('暂不可用'))
    expect(mounted.getText()).toContain('建模整车')
    expect(mounted.getText()).toContain('最后成功')

    fixture.setFailChanges(false)
    await waitFor(() => {
      const text = mounted.getText()
      return !text.includes('暂不可用') && text.includes('只读') && text.includes('完成车壳')
    })
    expect(fixture.getOpenCalls()).toBeGreaterThanOrEqual(2)
    expect(fixture.tokens.some((token) => token !== firstToken)).toBe(true)
    mounted.unmount()
  })
})
