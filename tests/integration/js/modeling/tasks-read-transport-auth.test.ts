import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeContext } from '../../../helpers/fake-context'
import { pkgPath } from '../../../helpers/pkg'
import type { HostContext } from '../../../../src/host/context.js'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import { operatorSelectors, workflowSelectors } from '../../../../src/modeling/rollout.js'
import type { RevisionProvider } from '../../../../src/modeling/tasks/freshness.js'
import { createTaskInvokerBridge } from '../../../../src/modeling/tasks/invoker-bridge.js'
import { resolveLedgerFile } from '../../../../src/modeling/tasks/ledger-path.js'
import {
  createTaskLedgerService,
  type LedgerCaller,
} from '../../../../src/modeling/tasks/service.js'
import { openLedgerStore } from '../../../../src/modeling/tasks/store.js'
import type { EvidenceRecord, ResourceStamp } from '../../../../src/modeling/tasks/types.js'
import {
  MODELING_READ_RPC_CHANNEL,
  type ModelingReadFailure,
  type ModelingReadOpenValue,
  type ModelingReadResult,
  type ModelingReadUpdateValue,
} from '../../../../src/modeling/web/host-read-transport-contract.js'
import { registerModelingReadTransport } from '../../../../src/modeling/web/host-read-transport.js'
import { registerOp } from '../../../../src/tools/op/index.js'

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const ENABLE = ['4.1', '4.2', '3.6', '3.7', '3.8', '3.9'] as const
const RESOURCE_ID = '11111111-1111-4111-8111-111111111111'
const SHA = 'a'.repeat(64)
const artifactRoot = pkgPath('temp', 'test-artifacts', 'modeling-tasks-read-transport')
const homes: string[] = []
const fixtures: HostFixture[] = []

interface FixtureAgent {
  id: string
  options?: { subagentDepth?: number }
  session: { id: string; header: Record<string, unknown> }
}
interface ToolView {
  name: string
  execute(args: unknown, exec?: unknown): Promise<unknown>
}
type Handler = (
  endpoint: string,
  payload: unknown,
  signal?: unknown,
  peer?: unknown,
) => Promise<unknown>

interface HostFixture {
  profile: 'web' | 'desktop'
  ctx: HostContext
  fake: ReturnType<typeof createFakeContext>
  agents: Map<string, FixtureAgent>
  services: { sessionQuery?: unknown }
  injects: string[][]
  channel: string
  handler: Handler | null
  addMain(id: string): FixtureAgent
  addChild(id: string, rootId: string): FixtureAgent
  emit(name: string, ...args: unknown[]): Promise<void>
  call(
    endpoint: string,
    payload: unknown,
    peer?: unknown,
    signal?: AbortSignal,
  ): Promise<ModelingReadResult<unknown>>
  dispose(): void
}

function tempHome(): string {
  mkdirSync(artifactRoot, { recursive: true })
  const home = mkdtempSync(path.join(artifactRoot, 'home-'))
  homes.push(home)
  return home
}

function envFor(profile: 'web' | 'desktop', enable: readonly string[] = ENABLE): NodeJS.ProcessEnv {
  return { [KEY]: JSON.stringify({ [profile]: { version: ALPHA2, enable: [...enable] } }) }
}

function ownerPeer(id = 'browser-peer-1', signal = new AbortController().signal) {
  return { id, principal: { kind: 'owner' }, signal, interactions: 'answer', ctx: {} }
}
function guestPeer() {
  return { id: 'guest-peer', principal: { kind: 'guest' }, signal: new AbortController().signal }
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

function createHostFixture(profile: 'web' | 'desktop'): HostFixture {
  const fake = createFakeContext()
  const agents = new Map<string, FixtureAgent>()
  const rootMap = new WeakMap<object, FixtureAgent>()
  const listeners = new Map<string, Set<(...args: any[]) => unknown>>()
  const disposers: Array<() => unknown> = []
  const injects: string[][] = []
  const services: { sessionQuery?: unknown } = {}
  let channel = ''
  let handler: Handler | null = null
  const on = (name: string, listener: (...args: any[]) => unknown) => {
    const set = listeners.get(name) ?? new Set()
    set.add(listener)
    listeners.set(name, set)
    return () => set.delete(listener)
  }
  const effect = (fn: () => unknown) => {
    const disposer = fn()
    if (typeof disposer === 'function') disposers.push(disposer as () => void)
    return disposer
  }
  const get = (name: string) => (name === 'sessionQuery' ? services.sessionQuery : undefined)
  const scope = {
    connection: {
      rpc: {
        handle(name: string, fn: Handler) {
          channel = name
          handler = fn
          return () => {}
        },
      },
    },
    webServer: {},
    agents: { get: (id: string) => agents.get(id) },
    subagents: { rootOf: (agent: unknown) => rootMap.get(agent as object) ?? agent },
    on,
    effect,
    get,
  }
  const rawCtx = fake.ctx as unknown as Record<string, unknown>
  const tools = fake.ctx.tools as unknown as Record<string, unknown>
  tools.get = (name: string) => fake.tools.find((tool) => tool.name === name)
  Object.assign(rawCtx, {
    profileContext: { name: profile },
    inject(names: string[], callback: (s: unknown) => void) {
      injects.push([...names])
      callback(scope)
    },
    on,
    effect,
    get,
    logger: { warn() {}, info() {}, error() {}, debug() {} },
  })
  const fixture: HostFixture = {
    profile,
    ctx: fake.ctx as unknown as HostContext,
    fake,
    agents,
    services,
    injects,
    get channel() {
      return channel
    },
    get handler() {
      return handler
    },
    addMain(id) {
      const agent: FixtureAgent = {
        id,
        options: { subagentDepth: 0 },
        session: { id, header: { id, origin: 'main', delegationDepth: 0 } },
      }
      agents.set(id, agent)
      rootMap.set(agent, agent)
      return agent
    },
    addChild(id, rootId) {
      const root = agents.get(rootId)
      if (!root) throw new Error('missing root')
      const agent: FixtureAgent = {
        id,
        options: { subagentDepth: 1 },
        session: {
          id,
          header: { id, origin: 'subagent', delegationDepth: 1, parentSession: rootId },
        },
      }
      agents.set(id, agent)
      rootMap.set(agent, root)
      return agent
    },
    async emit(name, ...args) {
      for (const listener of [...(listeners.get(name) ?? [])]) await listener(...args)
    },
    async call(endpoint, payload, peer = ownerPeer(), signal) {
      if (!handler) throw new Error('handler was not registered')
      return (await handler(endpoint, payload, signal, peer)) as ModelingReadResult<unknown>
    },
    dispose() {
      while (disposers.length) {
        try {
          disposers.pop()?.()
        } catch {}
      }
      fake.dispose()
    },
  }
  fixtures.push(fixture)
  return fixture
}

function expectFailure(result: ModelingReadResult<unknown>, code: string): ModelingReadFailure {
  expect(result.ok).toBe(false)
  if (result.ok) throw new Error('expected failure ' + code)
  expect(result.error.code).toBe(code)
  expect(result.error.message.length).toBeGreaterThan(0)
  return result
}
function expectOk<T>(result: ModelingReadResult<T>): T {
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error('unexpected failure ' + result.error.code)
  return result.value
}

async function setupBridge(
  fixture: HostFixture,
  home: string,
  provider?: RevisionProvider,
): Promise<{ tool: ToolView; env: NodeJS.ProcessEnv }> {
  const env = envFor(fixture.profile)
  const gateway = {
    ensureReady: async () => ({
      ok: false,
      failure: { code: 'gateway_unreachable', root_cause: 'fixture', fix: 'none' },
    }),
    endpoint: () => ({ port: 0 }),
  } as unknown as GatewayBinding
  const bridge = createTaskInvokerBridge(
    fixture.ctx,
    home,
    operatorSelectors(fixture.profile, env),
    provider,
  )
  expect(bridge).toBeDefined()
  registerOp(fixture.ctx, gateway, bridge)
  const tool = fixture.fake.tools.find(
    (entry) => entry.name === 'blender_op',
  ) as unknown as ToolView
  expect(tool).toBeDefined()
  return { tool, env }
}

async function callCreate(
  fixture: HostFixture,
  tool: ToolView,
  agent: FixtureAgent,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const raw = await tool.execute(args, {
    agent,
    signal: new AbortController().signal,
    callId: 'call-' + agent.id + '-' + Date.now(),
  })
  const receipt = raw as Record<string, unknown>
  expect(receipt.ok).toBe(true)
  expect(receipt.version).toBe(1)
  await fixture.emit(
    'tools/post-execute',
    { name: 'blender_op', arguments: args, agent, callId: 'call-post-' + agent.id },
    { isError: false, value: receipt, content: [] },
    async () => ({ kind: 'accept' }),
  )
  return receipt
}

function registerModelingRead(
  fixture: HostFixture,
  home: string,
  env: NodeJS.ProcessEnv,
  options: {
    provider?: RevisionProvider
    now?: () => number
    capabilityTtlMs?: number
    maxWaitMs?: number
    pollIntervalMs?: number
  } = {},
) {
  registerModelingReadTransport(fixture.ctx, {
    profile: fixture.profile,
    home,
    selectors: workflowSelectors(fixture.profile, env),
    provider: options.provider,
    now: options.now,
    capabilityTtlMs: options.capabilityTtlMs,
    maxWaitMs: options.maxWaitMs,
    pollIntervalMs: options.pollIntervalMs,
  })
}

afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.dispose()
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe('modeling read transport host fixture (not real dual-device evidence)', () => {
  it.each(['web', 'desktop'] as const)(
    'registers native owner RPC, authorizes real 3.7 ledger ops and reads closed SQLite without side effects (%s)',
    async (profile) => {
      const home = tempHome()
      const fixture = createHostFixture(profile)
      const root = fixture.addMain('root-1')
      const { tool, env } = await setupBridge(fixture, home)
      const args = {
        op: 'modeling_task_create',
        modeling: { requirements: requirements('只读集成任务') },
      }
      const created = await callCreate(fixture, tool, root, args)
      const taskId = String(
        ((created.domain as Record<string, unknown>).task as Record<string, unknown>).id,
      )
      registerModelingRead(fixture, home, env)
      expect(fixture.injects).toContainEqual(['connection', 'webServer', 'agents', 'subagents'])
      expect(fixture.channel).toBe(MODELING_READ_RPC_CHANNEL)
      expect(fixture.handler).toBeTypeOf('function')
      const file = resolveLedgerFile(home, profile, 'root-1')
      expect(existsSync(file)).toBe(true)
      const dir = path.dirname(file)
      expect(readdirSync(dir)).toEqual([path.basename(file)])
      const bytes = readFileSync(file)
      const statBefore = statSync(file)
      const filesBefore = readdirSync(dir).sort()
      const peer = ownerPeer()

      const status = expectOk(await fixture.call('status', {}, peer)) as Record<string, unknown>
      expect(status).toEqual({
        protocol: 1,
        enabled: false,
        projection: true,
        transport: true,
        panel: false,
      })
      expectFailure(await fixture.call('status', {}, guestPeer()), 'forbidden')

      const opened = expectOk(
        await fixture.call('open', { sessionId: 'root-1' }, peer),
      ) as ModelingReadOpenValue
      expect(opened.snapshot.tree[0]).toMatchObject({ id: taskId, title: '只读集成任务' })
      expect(opened.snapshot.scope).toEqual({ taskId: null })
      const openedJson = JSON.stringify(opened)
      expect(openedJson).not.toContain(home)
      expect(opened.snapshot.scope).toEqual({ taskId: null })
      const unchanged = expectOk(
        await fixture.call(
          'snapshot',
          { token: opened.token, cursor: opened.snapshot.cursor },
          peer,
        ),
      ) as ModelingReadUpdateValue
      expect(unchanged.changed).toBe(false)
      const polled = expectOk(
        await fixture.call(
          'changes',
          { token: opened.token, cursor: opened.snapshot.cursor, waitMs: 0 },
          peer,
        ),
      ) as ModelingReadUpdateValue
      expect(polled.changed).toBe(false)
      expect(readFileSync(file).equals(bytes)).toBe(true)
      expect(statSync(file).mtimeMs).toBe(statBefore.mtimeMs)
      expect(readdirSync(dir).sort()).toEqual(filesBefore)
      expect(readdirSync(dir).some((name) => /-(wal|shm|journal)$/.test(name))).toBe(false)

      const childArgs = {
        op: 'modeling_task_create',
        modeling: { parent_id: taskId, requirements: requirements('子任务') },
      }
      const childReceipt = await callCreate(fixture, tool, root, childArgs)
      const childId = String(
        ((childReceipt.domain as Record<string, unknown>).task as Record<string, unknown>).id,
      )
      const childOpen = expectOk(
        await fixture.call('open', { sessionId: 'root-1', taskId: childId }, peer),
      ) as ModelingReadOpenValue
      expect(childOpen.snapshot.scope).toEqual({ taskId: childId })
      expect(childOpen.snapshot.roots).toEqual([childId])
      expect(childOpen.snapshot.tree.map((node) => node.id)).toEqual([childId])
      expect(childOpen.snapshot.events.every((event) => event.taskId === childId)).toBe(true)
      const childJson = JSON.stringify(childOpen.snapshot)
      expect(childJson).not.toContain(taskId)
      expect(childJson).not.toContain('只读集成任务')
      expectFailure(
        await fixture.call('open', { sessionId: 'root-1', taskId: 'ghost' }, peer),
        'task_unavailable',
      )
      const crossSession = expectFailure(
        await fixture.call('open', { sessionId: 'other-root' }, peer),
        'session_unavailable',
      )
      expect(JSON.stringify(crossSession)).not.toContain('other-root')
      expect(JSON.stringify(crossSession)).not.toContain(home)
      expectFailure(
        await fixture.call('snapshot', { token: opened.token, sessionId: 'other-root' }, peer),
        'invalid_params',
      )
      expectFailure(
        await fixture.call('snapshot', { token: opened.token }, guestPeer()),
        'forbidden',
      )
    },
  )

  it('fails closed for forged/subagent/disposed/deleted/expired/reconnected sessions and recovers persisted mains', async () => {
    let now = 5_000_000
    const home = tempHome()
    const fixture = createHostFixture('web')
    const root = fixture.addMain('root-1')
    const { tool, env } = await setupBridge(fixture, home)
    await callCreate(fixture, tool, root, {
      op: 'modeling_task_create',
      modeling: { requirements: requirements('根任务') },
    })
    registerModelingRead(fixture, home, env, { now: () => now, capabilityTtlMs: 100 })
    const controller = new AbortController()
    const peer = ownerPeer('browser-peer-1', controller.signal)
    const opened = expectOk(
      await fixture.call('open', { sessionId: 'root-1' }, peer),
    ) as ModelingReadOpenValue
    expect(expectOk(await fixture.call('snapshot', { token: opened.token }, peer))).toBeTruthy()
    now += 101
    expectFailure(
      await fixture.call('snapshot', { token: opened.token }, peer),
      'capability_expired',
    )

    const livePeer = ownerPeer('browser-peer-1')
    const live = expectOk(
      await fixture.call('open', { sessionId: 'root-1' }, livePeer),
    ) as ModelingReadOpenValue
    controller.abort()
    expectFailure(await fixture.call('snapshot', { token: opened.token }, peer), 'unavailable')
    const afterReconnect = expectOk(
      await fixture.call('snapshot', { token: live.token }, livePeer),
    ) as ModelingReadUpdateValue
    expect(afterReconnect.snapshot.tree[0]?.title).toBe('根任务')

    const child = fixture.addChild('sub-1', 'root-1')
    await fixture.emit(
      'tools/post-execute',
      {
        name: 'blender_op',
        arguments: { op: 'modeling_task_create', modeling: {} },
        agent: child,
      },
      { isError: false, value: { version: 1, ok: true, op: 'modeling_task_create' } },
      async () => ({ kind: 'accept' }),
    )
    expectFailure(
      await fixture.call('open', { sessionId: 'sub-1' }, livePeer),
      'session_unavailable',
    )

    const unknown = { ...root, id: 'ghost-agent' }
    await fixture.emit(
      'tools/post-execute',
      {
        name: 'blender_op',
        arguments: { op: 'modeling_task_create', modeling: {} },
        agent: unknown,
      },
      { isError: false, value: { version: 1, ok: true, op: 'modeling_task_create' } },
      async () => ({ kind: 'accept' }),
    )
    expectFailure(
      await fixture.call('open', { sessionId: 'ghost-agent' }, livePeer),
      'session_unavailable',
    )

    fixture.agents.delete('root-1')
    await fixture.emit('agent/disposed', { agent: root })
    expectFailure(
      await fixture.call('snapshot', { token: live.token }, livePeer),
      'capability_expired',
    )
    expectFailure(
      await fixture.call('open', { sessionId: 'root-1' }, livePeer),
      'session_unavailable',
    )

    const home2 = tempHome()
    const fixture2 = createHostFixture('web')
    const root2 = fixture2.addMain('root-2')
    const setup2 = await setupBridge(fixture2, home2)
    await callCreate(fixture2, setup2.tool, root2, {
      op: 'modeling_task_create',
      modeling: { requirements: requirements('可删除任务') },
    })
    registerModelingRead(fixture2, home2, setup2.env)
    const opened2 = expectOk(
      await fixture2.call('open', { sessionId: 'root-2' }, ownerPeer()),
    ) as ModelingReadOpenValue
    rmSync(resolveLedgerFile(home2, 'web', 'root-2'))
    expectFailure(
      await fixture2.call('snapshot', { token: opened2.token }, ownerPeer()),
      'session_unavailable',
    )
    expectFailure(
      await fixture2.call('open', { sessionId: 'root-2' }, ownerPeer()),
      'session_unavailable',
    )

    const home3 = tempHome()
    const fixture3 = createHostFixture('web')
    const setup3 = await setupBridge(fixture3, home3)
    const file3 = resolveLedgerFile(home3, 'web', 'persisted-root')
    mkdirSync(path.dirname(file3), { recursive: true })
    const store = openLedgerStore(file3)
    try {
      const service = createTaskLedgerService(store)
      service.createTask({ id: 'main-1', role: 'main' } as LedgerCaller, {
        taskId: 'car',
        parentTaskId: null,
        order: 0,
        title: '持久化主会话任务',
        required: true,
        acceptance: {
          version: 1,
          criteria: ['水密闭合'],
          source: 'user-request',
          reason: '用户要求',
          parentVersion: null,
        },
      })
    } finally {
      store.close()
    }
    fixture3.services.sessionQuery = {
      filterSessions: async () => [
        {
          header: { id: 'persisted-root', version: 1, createdAt: 1 },
          live: false,
          persisted: true,
        },
      ],
    }
    registerModelingRead(fixture3, home3, setup3.env)
    const persisted = expectOk(
      await fixture3.call('open', { sessionId: 'persisted-root' }, ownerPeer()),
    ) as ModelingReadOpenValue
    expect(persisted.snapshot.tree[0]?.title).toBe('持久化主会话任务')
    fixture3.services.sessionQuery = { filterSessions: async () => [] }
    expectFailure(
      await fixture3.call('snapshot', { token: persisted.token }, ownerPeer()),
      'capability_expired',
    )
  })

  it('propagates freshness changes and long-poll updates while leaving real SQLite unchanged', async () => {
    const archives = new Map<string, EvidenceRecord>()
    const rules = new Map<string, string>()
    const resources = new Map<string, ResourceStamp>()
    const provider: RevisionProvider = {
      resolveEvidence: (taskId, evidenceId) => archives.get(taskId + '/' + evidenceId),
      currentResource: (resourceId) => resources.get(resourceId),
      currentRuleVersion: (taskId, kind) => rules.get(taskId + '/' + kind),
    }
    const home = tempHome()
    const fixture = createHostFixture('web')
    const root = fixture.addMain('root-1')
    const { tool, env } = await setupBridge(fixture, home, provider)
    const args = {
      op: 'modeling_task_create',
      modeling: { requirements: requirements('新鲜度任务') },
    }
    const receipt = await callCreate(fixture, tool, root, args)
    const taskId = String(
      ((receipt.domain as Record<string, unknown>).task as Record<string, unknown>).id,
    )
    const file = resolveLedgerFile(home, 'web', 'root-1')
    const record: EvidenceRecord = {
      id: 'ev-1',
      kind: 'observation',
      ref: 'asset:scene:wheel',
      digest: SHA,
      resources: [{ resourceId: RESOURCE_ID, revision: 1, kind: 'mesh', generation: 1 }],
      ruleVersion: 'rules-v1',
      acceptanceVersion: 1,
      coverage: 'complete',
    }
    archives.set(taskId + '/' + record.id, record)
    rules.set(taskId + '/' + record.kind, record.ruleVersion)
    resources.set(RESOURCE_ID, {
      resourceId: RESOURCE_ID,
      revision: 1,
      kind: 'mesh',
      generation: 1,
    })
    const store = openLedgerStore(file)
    try {
      const service = createTaskLedgerService(store, provider)
      const main: LedgerCaller = { id: 'root-1', role: 'main' }
      service.submitEvidence(main, { taskId, evidence: record })
      service.recordCompletion(main, { taskId, acceptanceVersion: 1, evidenceIds: ['ev-1'] })
    } finally {
      store.close()
    }
    registerModelingRead(fixture, home, env, { provider })
    const peer = ownerPeer()
    const bytes = readFileSync(file)
    const statBefore = statSync(file)
    const dir = path.dirname(file)
    const filesBefore = readdirSync(dir).sort()
    const opened = expectOk(
      await fixture.call('open', { sessionId: 'root-1' }, peer),
    ) as ModelingReadOpenValue
    expect(opened.snapshot.tree[0]).toMatchObject({ status: 'done', done: true })
    const c1 = opened.snapshot.cursor
    resources.set(RESOURCE_ID, {
      resourceId: RESOURCE_ID,
      revision: 2,
      kind: 'mesh',
      generation: 1,
    })
    const changed = expectOk(
      await fixture.call('changes', { token: opened.token, cursor: c1, waitMs: 0 }, peer),
    ) as ModelingReadUpdateValue
    expect(changed.changed).toBe(true)
    expect(changed.snapshot.cursor.seq).toBe(c1.seq)
    expect(changed.snapshot.cursor.revision).not.toBe(c1.revision)
    expect(changed.snapshot.tree[0]).toMatchObject({ status: 'stale_done', staleDone: true })
    expect(changed.snapshot.tree[0]!.evidence[0]).toMatchObject({
      fresh: false,
      staleReasons: ['resource-revision'],
    })
    expect(readFileSync(file).equals(bytes)).toBe(true)
    expect(statSync(file).mtimeMs).toBe(statBefore.mtimeMs)
    expect(readdirSync(dir).sort()).toEqual(filesBefore)
    expect(readdirSync(dir).some((name) => /-(wal|shm|journal)$/.test(name))).toBe(false)
  })

  it('revalidates long-poll authorization and requires real SessionQuery visibility and peer ids', async () => {
    let now = 7_000_000
    const home = tempHome()
    const fixture = createHostFixture('web')
    const root = fixture.addMain('root-1')
    const { tool, env } = await setupBridge(fixture, home)
    await callCreate(fixture, tool, root, {
      op: 'modeling_task_create',
      modeling: { requirements: requirements('持续授权任务') },
    })
    registerModelingRead(fixture, home, env, {
      now: () => now,
      capabilityTtlMs: 1000,
      maxWaitMs: 300,
      pollIntervalMs: 10,
    })
    const peer = ownerPeer('browser-peer-1')
    const anonymousOwner = { principal: { kind: 'owner' }, signal: new AbortController().signal }
    expectFailure(await fixture.call('status', {}, anonymousOwner), 'forbidden')
    expectFailure(await fixture.call('open', { sessionId: 'root-1' }, anonymousOwner), 'forbidden')

    const first = expectOk(
      await fixture.call('open', { sessionId: 'root-1' }, peer),
    ) as ModelingReadOpenValue
    const expiryWait = fixture.call(
      'changes',
      { token: first.token, cursor: first.snapshot.cursor, waitMs: 120 },
      peer,
    )
    await new Promise((resolve) => setTimeout(resolve, 15))
    now += 2000
    expectFailure(await expiryWait, 'capability_expired')

    now = 7_000_000
    const second = expectOk(
      await fixture.call('open', { sessionId: 'root-1' }, peer),
    ) as ModelingReadOpenValue
    const selectorWait = fixture.call(
      'changes',
      { token: second.token, cursor: second.snapshot.cursor, waitMs: 120 },
      peer,
    )
    await new Promise((resolve) => setTimeout(resolve, 15))
    env[KEY] = JSON.stringify({
      web: { version: ALPHA2, enable: ['4.1', '4.2', '3.6', '3.7', '3.8'] },
    })
    expectFailure(await selectorWait, 'disabled')
    env[KEY] = envFor('web')[KEY] as string

    const third = expectOk(
      await fixture.call('open', { sessionId: 'root-1' }, peer),
    ) as ModelingReadOpenValue
    const liveWait = fixture.call(
      'changes',
      { token: third.token, cursor: third.snapshot.cursor, waitMs: 120 },
      peer,
    )
    await new Promise((resolve) => setTimeout(resolve, 15))
    fixture.agents.delete('root-1')
    expectFailure(await liveWait, 'capability_expired')

    const restored = fixture.addMain('root-1')
    await callCreate(fixture, tool, restored, {
      op: 'modeling_task_create',
      modeling: { requirements: requirements('恢复任务') },
    })
    fixture.services.sessionQuery = { filterSessions: async () => [] }
    expectFailure(await fixture.call('open', { sessionId: 'root-1' }, peer), 'session_unavailable')
    fixture.services.sessionQuery = {
      filterSessions: async () => [
        { header: { id: 'root-1', version: 1, createdAt: 1 }, live: true, persisted: false },
      ],
    }
    expect(expectOk(await fixture.call('open', { sessionId: 'root-1' }, peer))).toBeTruthy()
  })
})
