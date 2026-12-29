import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { workflowSelectors } from '../../../../src/modeling/rollout.js'
import type { RevisionProvider } from '../../../../src/modeling/tasks/freshness.js'
import { resolveLedgerFile } from '../../../../src/modeling/tasks/ledger-path.js'
import {
  createTaskLedgerService,
  type LedgerCaller,
} from '../../../../src/modeling/tasks/service.js'
import { openLedgerStore, type LedgerStore } from '../../../../src/modeling/tasks/store.js'
import type {
  AcceptanceVersion,
  EvidenceRecord,
  ResourceStamp,
} from '../../../../src/modeling/tasks/types.js'
import {
  MODELING_READ_RPC_CHANNEL,
  callModelingRead,
  classifyModelingReadCursorUpdate,
  isModelingReadCursor,
  type ModelingReadCursor,
  type ModelingReadFailure,
  type ModelingReadOpenValue,
  type ModelingReadResult,
  type ModelingReadUpdateValue,
} from '../../../../src/modeling/web/host-read-transport-contract.js'
import {
  registerModelingReadTransport,
  type ModelingReadTransportOptions,
} from '../../../../src/modeling/web/host-read-transport.js'

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const TRANSPORT_ENABLE = ['4.1', '4.2', '3.6', '3.7', '3.8', '3.9'] as const
const PANEL_ENABLE = [...TRANSPORT_ENABLE, '3.10'] as const
const ROOT_ID = 'root-session-1'
const RESOURCE_ID = '11111111-1111-4111-8111-111111111111'
const mainCaller: LedgerCaller = { id: 'main-1', role: 'main' }
const subCaller: LedgerCaller = { id: 'sub-1', role: 'sub', parentId: 'main-1' }

interface FixtureAgent {
  id: string
  options?: { subagentDepth?: number }
  session: { id: string; header: Record<string, unknown> }
}

type Handler = (
  endpoint: string,
  payload: unknown,
  signal?: unknown,
  peer?: unknown,
) => Promise<unknown>
type Service = ReturnType<typeof createTaskLedgerService>

const roots: string[] = []
const stores: LedgerStore[] = []

function tempHome(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-tasks-read-transport-'))
  roots.push(dir)
  return dir
}

function envFor(
  profile: 'web' | 'desktop',
  enable: readonly string[] = TRANSPORT_ENABLE,
): NodeJS.ProcessEnv {
  return { [KEY]: JSON.stringify({ [profile]: { version: ALPHA2, enable: [...enable] } }) }
}

function ownerPeer(id = 'peer-1', signal = new AbortController().signal) {
  return { id, principal: { kind: 'owner' }, signal, interactions: 'answer', ctx: {} }
}
function guestPeer() {
  return { id: 'guest-1', principal: { kind: 'guest' }, signal: new AbortController().signal }
}

function acceptance(version = 1): AcceptanceVersion {
  return {
    version,
    criteria: ['水密闭合'],
    source: version === 1 ? 'user-request' : 'main-decision',
    reason: version === 1 ? '用户要求' : '补充验收',
    parentVersion: version === 1 ? null : version - 1,
  }
}

function evidence(id: string, ref: string, resources: ResourceStamp[]): EvidenceRecord {
  return {
    id,
    kind: 'observation',
    ref,
    digest: 'a'.repeat(64),
    resources,
    ruleVersion: 'rules-v1',
    acceptanceVersion: 1,
    coverage: 'complete',
  }
}

interface MutableProvider {
  provider: RevisionProvider
  archive(taskId: string, record: EvidenceRecord): void
  setRule(taskId: string, kind: string, version: string): void
  setResource(resourceId: string, revision: number): void
}
function mutableProvider(): MutableProvider {
  const archives = new Map<string, EvidenceRecord>()
  const rules = new Map<string, string>()
  const resources = new Map<string, ResourceStamp>()
  const provider: RevisionProvider = {
    resolveEvidence: (taskId, evidenceId) => archives.get(taskId + '/' + evidenceId),
    currentResource: (resourceId) => resources.get(resourceId),
    currentRuleVersion: (taskId, kind) => rules.get(taskId + '/' + kind),
  }
  return {
    provider,
    archive: (taskId, record) => archives.set(taskId + '/' + record.id, record),
    setRule: (taskId, kind, version) => rules.set(taskId + '/' + kind, version),
    setResource: (resourceId, revision) =>
      resources.set(resourceId, { resourceId, revision, kind: 'mesh', generation: 1 }),
  }
}

interface Harness {
  home: string
  profile: 'web' | 'desktop'
  env: NodeJS.ProcessEnv
  file: string
  agents: Map<string, FixtureAgent>
  tools: Map<string, unknown>
  injects: string[][]
  channel: string
  handler: Handler | null
  sessionQuery: { current?: unknown }
  registration: ReturnType<typeof registerModelingReadTransport>
  write<T>(run: (service: Service) => T): T
  addMain(id?: string): FixtureAgent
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

function createHarness(
  options: {
    profile?: 'web' | 'desktop'
    enable?: readonly string[]
    rootId?: string
    provider?: RevisionProvider
    now?: () => number
    capabilityTtlMs?: number
    maxWaitMs?: number
    pollIntervalMs?: number
  } = {},
): Harness {
  const profile = options.profile ?? 'web'
  const home = tempHome()
  const rootId = options.rootId ?? ROOT_ID
  const env = envFor(profile, options.enable ?? TRANSPORT_ENABLE)
  const file = resolveLedgerFile(home, profile, rootId)
  const agents = new Map<string, FixtureAgent>()
  const rootMap = new WeakMap<object, FixtureAgent>()
  const listeners = new Map<string, Set<(...args: any[]) => unknown>>()
  const disposers: Array<() => unknown> = []
  const injects: string[][] = []
  const tools = new Map<string, unknown>()
  const sessionQuery: { current?: unknown } = {}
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
  const get = (name: string) => (name === 'sessionQuery' ? sessionQuery.current : undefined)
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
  const ctx = {
    profileContext: { name: profile },
    tools: {
      get: (name: string) => tools.get(name),
      register: (tool: unknown) => tool,
      guard: () => () => {},
    },
    inject(names: string[], callback: (s: unknown) => void) {
      injects.push([...names])
      callback(scope)
    },
    on,
    effect,
    get,
    logger: { warn() {} },
  }
  const selectors = workflowSelectors(profile, env)
  const registration = registerModelingReadTransport(
    ctx as never,
    {
      profile,
      home,
      selectors,
      provider: options.provider,
      now: options.now,
      capabilityTtlMs: options.capabilityTtlMs,
      maxWaitMs: options.maxWaitMs,
      pollIntervalMs: options.pollIntervalMs,
    } as ModelingReadTransportOptions,
  )
  const harness: Harness = {
    home,
    profile,
    env,
    file,
    agents,
    tools,
    injects,
    get channel() {
      return channel
    },
    get handler() {
      return handler
    },
    sessionQuery,
    registration,
    write(run) {
      mkdirSync(path.dirname(file), { recursive: true })
      const store = openLedgerStore(file)
      stores.push(store)
      try {
        return run(createTaskLedgerService(store, options.provider))
      } finally {
        store.close()
      }
    },
    addMain(id = 'root-1') {
      const agent: FixtureAgent = {
        id,
        options: { subagentDepth: 0 },
        session: { id, header: { id, origin: 'main', delegationDepth: 0 } },
      }
      agents.set(id, agent)
      rootMap.set(agent, agent)
      return agent
    },
    addChild(id, rootIdValue) {
      const root = agents.get(rootIdValue)
      if (!root) throw new Error('missing root')
      const agent: FixtureAgent = {
        id,
        options: { subagentDepth: 1 },
        session: {
          id,
          header: { id, origin: 'subagent', delegationDepth: 1, parentSession: rootIdValue },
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
      registration?.dispose()
      while (disposers.length) {
        try {
          disposers.pop()?.()
        } catch {}
      }
    },
  }
  return harness
}

async function authorizeCreate(
  h: Harness,
  agent: FixtureAgent,
  op = 'modeling_task_create',
  result: unknown = { isError: false, value: { version: 1, ok: true, op } },
): Promise<void> {
  h.tools.set('blender_op', { name: 'blender_op' })
  await h.emit(
    'tools/post-execute',
    { name: 'blender_op', arguments: { op, modeling: {} }, agent, callId: 'call-1' },
    result,
    async () => ({ kind: 'accept' }),
  )
}

function createCar(h: Harness): void {
  h.write((service) => {
    service.createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '建模整车',
      required: true,
      acceptance: acceptance(1),
    })
  })
}

function seedTree(h: Harness): void {
  h.write((service) => {
    service.createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '建模整车',
      required: true,
      acceptance: acceptance(1),
    })
    service.createTask(mainCaller, {
      taskId: 'shell',
      parentTaskId: 'car',
      order: 0,
      title: '车壳',
      required: true,
      acceptance: acceptance(1),
    })
    service.createTask(mainCaller, {
      taskId: 'wheel',
      parentTaskId: 'car',
      order: 1,
      title: '车轮',
      required: true,
      acceptance: acceptance(1),
    })
    service.reportProgress(mainCaller, { taskId: 'shell', note: '推进车壳', percent: 20 })
  })
}

function expectFailure(result: ModelingReadResult<unknown>, code: string): ModelingReadFailure {
  expect(result.ok).toBe(false)
  if (result.ok) throw new Error('expected failure ' + code)
  expect(result.error.code).toBe(code)
  expect(result.error.message.length).toBeGreaterThan(0)
  expect(Object.getPrototypeOf(result.error.details)).toBe(Object.prototype)
  return result
}
function expectOk<T>(result: ModelingReadResult<T>): T {
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error('unexpected failure ' + result.error.code)
  return result.value
}

afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.close()
    } catch {}
  }
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe('modeling read host transport', () => {
  it('registers on its own channel with injected services and reports lazy selector status to owners only', async () => {
    const h = createHarness()
    expect(h.injects).toContainEqual(['connection', 'webServer', 'agents', 'subagents'])
    expect(h.channel).toBe(MODELING_READ_RPC_CHANNEL)
    expect(MODELING_READ_RPC_CHANNEL).toBe('/dsh-blender-modeling')
    expect(h.handler).toBeTypeOf('function')
    const status = expectOk(await h.call('status', {}, ownerPeer())) as Record<string, unknown>
    expect(status).toEqual({
      protocol: 1,
      enabled: false,
      projection: true,
      transport: true,
      panel: false,
    })
    expectFailure(await h.call('status', {}, guestPeer()), 'forbidden')
    expectFailure(await h.call('status', { extra: true }, ownerPeer()), 'invalid_params')
    expectFailure(await h.call('unknown', {}, ownerPeer()), 'not_found')
    expectFailure(await h.call('open', { sessionId: ROOT_ID }, guestPeer()), 'forbidden')

    h.env[KEY] = JSON.stringify({ web: { version: ALPHA2, enable: [...PANEL_ENABLE] } })
    const panelStatus = expectOk(await h.call('status', {}, ownerPeer())) as Record<string, unknown>
    expect(panelStatus).toEqual({
      protocol: 1,
      enabled: true,
      projection: true,
      transport: true,
      panel: true,
    })

    h.env[KEY] = JSON.stringify({
      web: { version: ALPHA2, enable: ['4.1', '4.2', '3.6', '3.7', '3.8'] },
    })
    expectFailure(await h.call('open', { sessionId: ROOT_ID }, ownerPeer()), 'disabled')
    const disabledStatus = expectOk(await h.call('status', {}, ownerPeer())) as Record<
      string,
      unknown
    >
    expect(disabledStatus).toMatchObject({ transport: false, panel: false })

    expect(
      registerModelingReadTransport(
        { inject: () => {}, get: () => undefined, on: () => () => {}, effect: () => {} } as never,
        {
          profile: 'web',
          home: 'relative-home',
          selectors: workflowSelectors('web', envFor('web')),
        },
      ),
    ).toBeUndefined()
  })

  it('authorizes main sessions from successful registered ledger operations and scopes open to full tree or one task', async () => {
    const h = createHarness()
    seedTree(h)
    expectFailure(await h.call('open', { sessionId: ROOT_ID }, ownerPeer()), 'session_unavailable')
    const main = h.addMain(ROOT_ID)
    await authorizeCreate(h, main)
    const opened = expectOk(
      await h.call('open', { sessionId: ROOT_ID }, ownerPeer()),
    ) as ModelingReadOpenValue
    expect(opened.protocol).toBe(1)
    expect(opened.token.length).toBeGreaterThanOrEqual(32)
    expect(opened.expiresAt).toBeGreaterThan(Date.now())
    expect(opened.snapshot.scope).toEqual({ taskId: null })
    expect(opened.snapshot.tree.map((node) => node.id)).toEqual(['car'])
    expect(opened.snapshot.tree[0]!.children.map((node) => node.id)).toEqual(['shell', 'wheel'])
    expect(JSON.stringify(opened.snapshot)).not.toContain(h.home)
    expect(JSON.stringify(opened.snapshot)).not.toContain(ROOT_ID)
    expect(opened.snapshot.cursor.version).toBe(1)
    expect(opened.snapshot.cursor.revision).toMatch(/^[0-9a-f]{64}$/)

    const taskOpened = expectOk(
      await h.call('open', { sessionId: ROOT_ID, taskId: 'shell' }, ownerPeer()),
    ) as ModelingReadOpenValue
    expect(taskOpened.snapshot.scope).toEqual({ taskId: 'shell' })
    expect(taskOpened.snapshot.roots).toEqual(['shell'])
    expect(taskOpened.snapshot.tree.map((node) => node.id)).toEqual(['shell'])
    expect(taskOpened.snapshot.events.every((event) => event.taskId === 'shell')).toBe(true)
    expect(JSON.stringify(taskOpened.snapshot)).not.toContain('"wheel"')
    expectFailure(
      await h.call('open', { sessionId: ROOT_ID, taskId: 'ghost' }, ownerPeer()),
      'task_unavailable',
    )
    expectFailure(
      await h.call('open', { sessionId: ROOT_ID, profile: 'desktop' }, ownerPeer()),
      'invalid_params',
    )
    expectFailure(await h.call('open', { sessionId: '' }, ownerPeer()), 'invalid_params')

    const mainNoRegistry = { ...main, id: 'other' }
    await h.emit(
      'tools/post-execute',
      {
        name: 'blender_op',
        arguments: { op: 'modeling_task_create', modeling: {} },
        agent: mainNoRegistry,
      },
      { isError: false, value: { version: 1, ok: true, op: 'modeling_task_create' } },
      async () => ({ kind: 'accept' }),
    )
    expectFailure(await h.call('open', { sessionId: 'other' }, ownerPeer()), 'session_unavailable')

    const child = h.addChild('sub-1', ROOT_ID)
    await authorizeCreate(h, child)
    expectFailure(await h.call('open', { sessionId: 'sub-1' }, ownerPeer()), 'session_unavailable')

    await h.emit(
      'tools/post-execute',
      { name: 'blender_op', arguments: { op: 'modeling_task_create', modeling: {} }, agent: main },
      { isError: true, value: { version: 1, ok: true, op: 'modeling_task_create' } },
      async () => ({ kind: 'accept' }),
    )
    await h.emit(
      'tools/post-execute',
      { name: 'run_code', arguments: { op: 'modeling_task_create' }, agent: main },
      { isError: false, value: { version: 1, ok: true, op: 'modeling_task_create' } },
      async () => ({ kind: 'accept' }),
    )
    expect(expectOk(await h.call('open', { sessionId: ROOT_ID }, ownerPeer()))).toBeTruthy()
  })

  it('binds short-lived capabilities to peer, profile, session and task and invalidates on expiry, abort and disposal', async () => {
    let now = 1_000_000
    const h = createHarness({ now: () => now, capabilityTtlMs: 100 })
    seedTree(h)
    const main = h.addMain(ROOT_ID)
    await authorizeCreate(h, main)
    const controller = new AbortController()
    const peer = ownerPeer('peer-a', controller.signal)
    const opened = expectOk(
      await h.call('open', { sessionId: ROOT_ID }, peer),
    ) as ModelingReadOpenValue
    const token = opened.token

    const first = expectOk(await h.call('snapshot', { token }, peer)) as ModelingReadUpdateValue
    expect(first.changed).toBe(true)
    expect(first.snapshot.cursor).toEqual(opened.snapshot.cursor)
    const same = expectOk(
      await h.call('snapshot', { token, cursor: first.snapshot.cursor }, peer),
    ) as ModelingReadUpdateValue
    expect(same.changed).toBe(false)
    expect(same.snapshot.cursor).toEqual(first.snapshot.cursor)

    expectFailure(await h.call('snapshot', { token }, ownerPeer('peer-b')), 'capability_invalid')
    expectFailure(await h.call('snapshot', { token }, guestPeer()), 'forbidden')
    expectFailure(await h.call('snapshot', { token, sessionId: 'other' }, peer), 'invalid_params')
    expectFailure(await h.call('snapshot', { token: 'unknown-token' }, peer), 'capability_invalid')
    expectFailure(
      await h.call('snapshot', { token, cursor: { version: 1, seq: 0, revision: 'x' } }, peer),
      'cursor_invalid',
    )
    expectFailure(
      await h.call(
        'snapshot',
        { token, cursor: { version: 1, seq: 99, revision: '0'.repeat(64) } },
        peer,
      ),
      'cursor_invalid',
    )

    const other = createHarness({ profile: 'desktop' })
    expectFailure(
      await other.call('snapshot', { token }, ownerPeer('peer-a')),
      'capability_invalid',
    )

    now += 101
    expectFailure(await h.call('snapshot', { token }, peer), 'capability_expired')

    const reopened = expectOk(
      await h.call('open', { sessionId: ROOT_ID }, peer),
    ) as ModelingReadOpenValue
    controller.abort()
    expectFailure(await h.call('snapshot', { token: reopened.token }, peer), 'unavailable')

    const liveController = new AbortController()
    const livePeer = ownerPeer('peer-live', liveController.signal)
    const live = expectOk(
      await h.call('open', { sessionId: ROOT_ID }, livePeer),
    ) as ModelingReadOpenValue
    h.agents.delete(ROOT_ID)
    await h.emit('agent/disposed', { agent: main })
    expectFailure(await h.call('snapshot', { token: live.token }, livePeer), 'capability_expired')
    expectFailure(await h.call('open', { sessionId: ROOT_ID }, livePeer), 'session_unavailable')
  })

  it('recovers persisted main sessions via sessionQuery and rejects subagent or deleted sessions', async () => {
    const h = createHarness({ rootId: 'persisted-root' })
    h.write((service) => {
      service.createTask(mainCaller, {
        taskId: 'car',
        parentTaskId: null,
        order: 0,
        title: '持久化根任务',
        required: true,
        acceptance: acceptance(1),
      })
    })
    const header = { id: 'persisted-root', version: 1, createdAt: 1 }
    h.sessionQuery.current = {
      filterSessions: async () => [{ header, live: false, persisted: true }],
    }
    const opened = expectOk(
      await h.call('open', { sessionId: 'persisted-root' }, ownerPeer()),
    ) as ModelingReadOpenValue
    expect(opened.snapshot.tree[0]?.title).toBe('持久化根任务')

    h.sessionQuery.current = {
      filterSessions: async () => [
        {
          header: { ...header, origin: 'subagent', parentSession: 'parent-1' },
          live: false,
          persisted: true,
        },
      ],
    }
    expectFailure(
      await h.call('open', { sessionId: 'persisted-root' }, ownerPeer()),
      'session_unavailable',
    )

    h.sessionQuery.current = {
      filterSessions: async () => [{ header, live: false, persisted: true }],
    }
    const second = expectOk(
      await h.call('open', { sessionId: 'persisted-root' }, ownerPeer()),
    ) as ModelingReadOpenValue
    h.sessionQuery.current = { filterSessions: async () => [] }
    expectFailure(
      await h.call('snapshot', { token: second.token }, ownerPeer()),
      'capability_expired',
    )

    const live = createHarness({ rootId: 'live-root' })
    live.write((service) => {
      service.createTask(mainCaller, {
        taskId: 'car',
        parentTaskId: null,
        order: 0,
        title: '活跃根任务',
        required: true,
        acceptance: acceptance(1),
      })
    })
    live.addMain('live-root')
    expect(expectOk(await live.call('open', { sessionId: 'live-root' }, ownerPeer()))).toBeTruthy()
  })

  it('serves real changes, rejects old/ahead cursors, supports bounded long polling and freshness updates', async () => {
    const provider = mutableProvider()
    const h = createHarness({ provider: provider.provider, pollIntervalMs: 10, maxWaitMs: 500 })
    h.write((service) => {
      service.createTask(mainCaller, {
        taskId: 'wheel',
        parentTaskId: null,
        order: 0,
        title: '建模车轮',
        required: true,
        acceptance: acceptance(1),
      })
      service.assign(mainCaller, { taskId: 'wheel', assignee: { id: 'sub-1', role: 'sub' } })
      const record = evidence('ev-1', 'asset:scene:wheel', [
        { resourceId: RESOURCE_ID, revision: 1, kind: 'mesh', generation: 1 },
      ])
      provider.archive('wheel', record)
      provider.setRule('wheel', 'observation', 'rules-v1')
      provider.setResource(RESOURCE_ID, 1)
      service.submitEvidence(subCaller, { taskId: 'wheel', evidence: record })
      service.recordCompletion(mainCaller, {
        taskId: 'wheel',
        acceptanceVersion: 1,
        evidenceIds: ['ev-1'],
      })
    })
    const main = h.addMain(ROOT_ID)
    await authorizeCreate(h, main, 'modeling_task_read')
    const peer = ownerPeer()
    const opened = expectOk(
      await h.call('open', { sessionId: ROOT_ID }, peer),
    ) as ModelingReadOpenValue
    expect(opened.snapshot.tree[0]).toMatchObject({ status: 'done', done: true })
    const c1 = opened.snapshot.cursor

    const noChange = expectOk(
      await h.call('changes', { token: opened.token, cursor: c1, waitMs: 0 }, peer),
    ) as ModelingReadUpdateValue
    expect(noChange.changed).toBe(false)
    expect(noChange.snapshot.cursor).toEqual(c1)

    const pending = h.call('changes', { token: opened.token, cursor: c1, waitMs: 250 }, peer)
    await new Promise((resolve) => setTimeout(resolve, 15))
    h.write((service) =>
      service.reportProgress(mainCaller, { taskId: 'wheel', note: '推进', percent: 50 }),
    )
    const updated = expectOk(await pending) as ModelingReadUpdateValue
    expect(updated.changed).toBe(true)
    expect(updated.snapshot.cursor.seq).toBeGreaterThan(c1.seq)
    const c2 = updated.snapshot.cursor
    expect(classifyModelingReadCursorUpdate(c1, c2)).toBe('newer')
    expect(classifyModelingReadCursorUpdate(c2, c2)).toBe('same')
    expect(classifyModelingReadCursorUpdate(c2, c1)).toBe('stale')
    const staleRead = expectOk(
      await h.call('changes', { token: opened.token, cursor: c1, waitMs: 0 }, peer),
    ) as ModelingReadUpdateValue
    expect(staleRead.snapshot.cursor).toEqual(c2)

    const ahead: ModelingReadCursor = { version: 1, seq: c2.seq + 5, revision: '0'.repeat(64) }
    expectFailure(
      await h.call('changes', { token: opened.token, cursor: ahead }, peer),
      'cursor_invalid',
    )

    const timedOut = expectOk(
      await h.call('changes', { token: opened.token, cursor: c2, waitMs: 25 }, peer),
    ) as ModelingReadUpdateValue
    expect(timedOut.changed).toBe(false)
    expect(timedOut.snapshot.cursor).toEqual(c2)

    provider.setResource(RESOURCE_ID, 2)
    const fresh = expectOk(
      await h.call('changes', { token: opened.token, cursor: c2, waitMs: 0 }, peer),
    ) as ModelingReadUpdateValue
    expect(fresh.changed).toBe(true)
    expect(fresh.snapshot.cursor.seq).toBe(c2.seq)
    expect(fresh.snapshot.cursor.revision).not.toBe(c2.revision)
    expect(fresh.snapshot.tree[0]).toMatchObject({ status: 'stale_done', staleDone: true })
    expect(fresh.snapshot.tree[0]!.evidence[0]).toMatchObject({
      fresh: false,
      staleReasons: ['resource-revision'],
    })

    const abort = new AbortController()
    const waiting = h.call(
      'changes',
      { token: opened.token, cursor: fresh.snapshot.cursor, waitMs: 300 },
      peer,
      abort.signal,
    )
    setTimeout(() => abort.abort(), 10)
    expectFailure(await waiting, 'unavailable')
    const reread = expectOk(
      await h.call('snapshot', { token: opened.token }, peer),
    ) as ModelingReadUpdateValue
    expect(reread.snapshot.tree[0]).toMatchObject({ status: 'stale_done' })
  })

  it('keeps SQLite untouched, redacts responses and exposes a client-safe contract helper', async () => {
    const h = createHarness()
    h.write((service) => {
      service.createTask(mainCaller, {
        taskId: 'car',
        parentTaskId: null,
        order: 0,
        title: '修复 C:\\Users\\alice\\secret.blend 使用 sk-live-1234567890abcdef',
        required: true,
        acceptance: acceptance(1),
      })
    })
    const bytes = readFileSync(h.file)
    const statBefore = statSync(h.file)
    const dir = path.dirname(h.file)
    const filesBefore = readdirSync(dir).sort()
    const main = h.addMain(ROOT_ID)
    await authorizeCreate(h, main, 'modeling_task_read')
    const peer = ownerPeer()
    const opened = expectOk(
      await h.call('open', { sessionId: ROOT_ID }, peer),
    ) as ModelingReadOpenValue
    const json = JSON.stringify(opened)
    expect(json).not.toContain('C:\\Users')
    expect(json).not.toContain('sk-live-1234567890abcdef')
    expect(json).not.toContain(h.home)
    expect(json).not.toContain(ROOT_ID)
    expect(readFileSync(h.file).equals(bytes)).toBe(true)
    expect(statSync(h.file).mtimeMs).toBe(statBefore.mtimeMs)
    expect(readdirSync(dir).sort()).toEqual(filesBefore)
    expect(existsSync(path.join(h.home, 'modeling', 'tasks', 'ledger-extra.db'))).toBe(false)

    const error = expectFailure(
      await h.call('open', { sessionId: 'missing-session' }, peer),
      'session_unavailable',
    )
    expect(JSON.stringify(error)).not.toContain(h.home)
    expect(JSON.stringify(error)).not.toContain('missing-session')

    const calls: Array<{ channel: string; endpoint: string; payload: unknown }> = []
    const connection = {
      rpc: {
        async call(channel: string, endpoint: string, payload: unknown) {
          calls.push({ channel, endpoint, payload })
          return await h.call(endpoint, payload, peer)
        },
      },
    }
    const viaClient = expectOk(
      await callModelingRead<ModelingReadUpdateValue>(connection, 'snapshot', {
        token: opened.token,
      }),
    )
    expect(viaClient.snapshot.tree[0]?.id).toBe('car')
    expect(calls[0]).toMatchObject({ channel: '/dsh-blender-modeling', endpoint: 'snapshot' })
    const missingRpc = expectFailure(await callModelingRead(null, 'status', {}), 'unavailable')
    expect(missingRpc.error.message.length).toBeGreaterThan(0)
    expectFailure(
      await callModelingRead({ rpc: { call: async () => ({ nope: true }) } }, 'status', {}),
      'unavailable',
    )
    expect(isModelingReadCursor(opened.snapshot.cursor)).toBe(true)
    expect(isModelingReadCursor({ version: 1, seq: -1, revision: '0'.repeat(64) })).toBe(true)
    expect(isModelingReadCursor({ version: 2, seq: 0, revision: '0'.repeat(64) })).toBe(false)
    expect(classifyModelingReadCursorUpdate(null, opened.snapshot.cursor)).toBe('initial')
  })

  it('revalidates authorization after each long-poll wait and after async visibility checks', async () => {
    let now = 1_000_000
    const h = createHarness({
      now: () => now,
      capabilityTtlMs: 1000,
      pollIntervalMs: 10,
      maxWaitMs: 300,
    })
    seedTree(h)
    const main = h.addMain(ROOT_ID)
    await authorizeCreate(h, main)
    const peer = ownerPeer()
    const open = async () =>
      expectOk(await h.call('open', { sessionId: ROOT_ID }, peer)) as ModelingReadOpenValue

    const first = await open()
    const expiryWait = h.call(
      'changes',
      { token: first.token, cursor: first.snapshot.cursor, waitMs: 120 },
      peer,
    )
    await new Promise((resolve) => setTimeout(resolve, 15))
    now += 2000
    expectFailure(await expiryWait, 'capability_expired')

    now = 1_000_000
    const second = await open()
    const selectorWait = h.call(
      'changes',
      { token: second.token, cursor: second.snapshot.cursor, waitMs: 120 },
      peer,
    )
    await new Promise((resolve) => setTimeout(resolve, 15))
    h.env[KEY] = JSON.stringify({
      web: { version: ALPHA2, enable: ['4.1', '4.2', '3.6', '3.7', '3.8'] },
    })
    expectFailure(await selectorWait, 'disabled')
    h.env[KEY] = envFor('web')[KEY] as string

    const third = await open()
    const liveWait = h.call(
      'changes',
      { token: third.token, cursor: third.snapshot.cursor, waitMs: 120 },
      peer,
    )
    await new Promise((resolve) => setTimeout(resolve, 15))
    h.agents.delete(ROOT_ID)
    expectFailure(await liveWait, 'capability_expired')

    const restored = h.addMain(ROOT_ID)
    await authorizeCreate(h, restored)
    const abortController = new AbortController()
    const abortPeer = ownerPeer('peer-abort', abortController.signal)
    const fourth = expectOk(
      await h.call('open', { sessionId: ROOT_ID }, abortPeer),
    ) as ModelingReadOpenValue
    const abortWait = h.call(
      'changes',
      { token: fourth.token, cursor: fourth.snapshot.cursor, waitMs: 120 },
      abortPeer,
    )
    await new Promise((resolve) => setTimeout(resolve, 15))
    abortController.abort()
    expectFailure(await abortWait, 'unavailable')

    const persisted = createHarness({
      rootId: 'persisted-root',
      pollIntervalMs: 10,
      maxWaitMs: 300,
    })
    createCar(persisted)
    const persistedHeader = { id: 'persisted-root', version: 1, createdAt: 1 }
    persisted.sessionQuery.current = {
      filterSessions: async () => [{ header: persistedHeader, live: false, persisted: true }],
    }
    const persistedOpen = expectOk(
      await persisted.call('open', { sessionId: 'persisted-root' }, peer),
    ) as ModelingReadOpenValue
    const persistedWait = persisted.call(
      'changes',
      { token: persistedOpen.token, cursor: persistedOpen.snapshot.cursor, waitMs: 120 },
      peer,
    )
    await new Promise((resolve) => setTimeout(resolve, 15))
    persisted.sessionQuery.current = { filterSessions: async () => [] }
    expectFailure(await persistedWait, 'capability_expired')

    let raceNow = 2_000_000
    const race = createHarness({
      rootId: 'race-root',
      now: () => raceNow,
      capabilityTtlMs: 100,
      pollIntervalMs: 10,
      maxWaitMs: 200,
    })
    createCar(race)
    const raceHeader = { id: 'race-root', version: 1, createdAt: 1 }
    race.sessionQuery.current = {
      filterSessions: async () => [{ header: raceHeader, live: false, persisted: true }],
    }
    const raceOpen = expectOk(
      await race.call('open', { sessionId: 'race-root' }, peer),
    ) as ModelingReadOpenValue
    let resolvePersisted: (value: unknown) => void = () => {}
    race.sessionQuery.current = {
      filterSessions: () =>
        new Promise((resolve) => {
          resolvePersisted = resolve
        }),
    }
    const pendingSnapshot = race.call('snapshot', { token: raceOpen.token }, peer)
    await new Promise((resolve) => setTimeout(resolve, 5))
    raceNow += 500
    resolvePersisted([{ header: raceHeader, live: false, persisted: true }])
    expectFailure(await pendingSnapshot, 'capability_expired')

    const liveRace = createHarness({ rootId: ROOT_ID })
    createCar(liveRace)
    liveRace.addMain(ROOT_ID)
    liveRace.sessionQuery.current = {
      filterSessions: async () => [
        { header: { id: ROOT_ID, version: 1, createdAt: 1 }, live: true, persisted: false },
      ],
    }
    const liveRaceOpen = expectOk(
      await liveRace.call('open', { sessionId: ROOT_ID }, peer),
    ) as ModelingReadOpenValue
    let resolveLive: (value: unknown) => void = () => {}
    liveRace.sessionQuery.current = {
      filterSessions: () =>
        new Promise((resolve) => {
          resolveLive = resolve
        }),
    }
    const livePending = liveRace.call('snapshot', { token: liveRaceOpen.token }, peer)
    await new Promise((resolve) => setTimeout(resolve, 5))
    liveRace.agents.delete(ROOT_ID)
    resolveLive([
      { header: { id: ROOT_ID, version: 1, createdAt: 1 }, live: true, persisted: false },
    ])
    expectFailure(await livePending, 'capability_expired')
  })

  it('requires an official peer id for owner calls and rejects anonymous owner sharing', async () => {
    const h = createHarness()
    seedTree(h)
    const main = h.addMain(ROOT_ID)
    await authorizeCreate(h, main)
    const anonymousOwner = { principal: { kind: 'owner' }, signal: new AbortController().signal }
    expectFailure(await h.call('status', {}, anonymousOwner), 'forbidden')
    expectFailure(await h.call('open', { sessionId: ROOT_ID }, anonymousOwner), 'forbidden')
    const peer = ownerPeer('browser-peer', new AbortController().signal)
    const opened = expectOk(
      await h.call('open', { sessionId: ROOT_ID }, peer),
    ) as ModelingReadOpenValue
    expectFailure(await h.call('snapshot', { token: opened.token }, anonymousOwner), 'forbidden')
    expectFailure(
      await h.call(
        'changes',
        { token: opened.token, cursor: opened.snapshot.cursor, waitMs: 0 },
        anonymousOwner,
      ),
      'forbidden',
    )
    expectFailure(
      await h.call('snapshot', { token: opened.token }, ownerPeer('browser-peer-2')),
      'capability_invalid',
    )
    expect(expectOk(await h.call('snapshot', { token: opened.token }, peer))).toBeTruthy()
  })

  it('requires SessionQuery live visibility for live sessions and persisted visibility for cold recovery', async () => {
    const h = createHarness()
    createCar(h)
    h.addMain(ROOT_ID)
    const header = { id: ROOT_ID, version: 1, createdAt: 1 }
    const openWith = async (query: unknown) => {
      h.sessionQuery.current = query
      return await h.call('open', { sessionId: ROOT_ID }, ownerPeer())
    }
    expectFailure(await openWith({ filterSessions: async () => [] }), 'session_unavailable')
    expectFailure(
      await openWith({
        filterSessions: async () => [{ header, live: false, persisted: true }],
      }),
      'session_unavailable',
    )
    expectFailure(
      await openWith({
        filterSessions: async () => [
          { header: { ...header, origin: 'side' }, live: true, persisted: false },
        ],
      }),
      'session_unavailable',
    )
    expectFailure(
      await openWith({
        filterSessions: async () => [
          { header: { ...header, parentSession: 'parent-1' }, live: true, persisted: false },
        ],
      }),
      'session_unavailable',
    )
    expectFailure(
      await openWith({
        filterSessions: async () => [
          { header: { ...header, id: 'other' }, live: true, persisted: false },
        ],
      }),
      'session_unavailable',
    )
    expectFailure(
      await openWith({
        filterSessions: async () => {
          throw new Error('query failed')
        },
      }),
      'session_unavailable',
    )
    expect(
      expectOk(
        await openWith({
          filterSessions: async () => [{ header, live: true, persisted: false }],
        }),
      ),
    ).toBeTruthy()

    h.addChild('ui-sub-1', ROOT_ID)
    expectFailure(
      await openWith({
        filterSessions: async () => [
          {
            header: {
              id: 'ui-sub-1',
              version: 1,
              createdAt: 1,
              origin: 'subagent',
              parentSession: ROOT_ID,
            },
            live: true,
            persisted: false,
          },
        ],
      }),
      'session_unavailable',
    )
    expectFailure(
      await h.call('open', { sessionId: 'ui-sub-1' }, ownerPeer()),
      'session_unavailable',
    )

    const cold = createHarness({ rootId: 'cold-root' })
    createCar(cold)
    const coldHeader = { id: 'cold-root', version: 1, createdAt: 1 }
    cold.sessionQuery.current = {
      filterSessions: async () => [{ header: coldHeader, live: true, persisted: false }],
    }
    expectFailure(
      await cold.call('open', { sessionId: 'cold-root' }, ownerPeer()),
      'session_unavailable',
    )
    cold.sessionQuery.current = {
      filterSessions: async () => [{ header: coldHeader, live: false, persisted: true }],
    }
    expect(expectOk(await cold.call('open', { sessionId: 'cold-root' }, ownerPeer()))).toBeTruthy()
  })

  it('keeps default full roots while task-scoped snapshots drop parent, sibling and other-tree data', async () => {
    const h = createHarness()
    const SHELL_RES = '11111111-1111-4111-8111-111111111111'
    const PANEL_RES = '22222222-2222-4222-8222-222222222222'
    const WHEEL_RES = '33333333-3333-4333-8333-333333333333'
    const OTHER_RES = '44444444-4444-4444-8444-444444444444'
    h.write((service) => {
      const mk = (
        taskId: string,
        parentTaskId: string | null,
        order: number,
        title: string,
      ): void => {
        service.createTask(mainCaller, {
          taskId,
          parentTaskId,
          order,
          title,
          required: true,
          acceptance: acceptance(1),
        })
      }
      mk('car', null, 0, '建模整车')
      mk('shell', 'car', 0, '车壳')
      mk('wheel', 'car', 1, '车轮')
      mk('seat', 'car', 2, '座椅')
      mk('panel', 'shell', 0, '门板')
      mk('other-tree', null, 1, '其它树')
      service.reportProgress(mainCaller, { taskId: 'shell', note: '车壳进度', percent: 10 })
      service.reportProgress(mainCaller, { taskId: 'wheel', note: '车轮进度', percent: 20 })
      service.reportProgress(mainCaller, { taskId: 'other-tree', note: '其它树进度', percent: 30 })
      service.reportBlocked(mainCaller, {
        taskId: 'shell',
        reason: '等待车轮',
        dependsOn: ['wheel'],
      })
      service.submitEvidence(mainCaller, {
        taskId: 'shell',
        evidence: evidence('ev-shell', 'asset:scene:shell', [
          { resourceId: SHELL_RES, revision: 1 },
        ]),
      })
      service.submitEvidence(mainCaller, {
        taskId: 'panel',
        evidence: evidence('ev-panel', 'asset:scene:panel', [
          { resourceId: PANEL_RES, revision: 1 },
        ]),
      })
      service.submitEvidence(mainCaller, {
        taskId: 'wheel',
        evidence: evidence('ev-wheel', 'asset:scene:wheel', [
          { resourceId: WHEEL_RES, revision: 1 },
        ]),
      })
      service.submitEvidence(mainCaller, {
        taskId: 'other-tree',
        evidence: evidence('ev-other', 'asset:scene:other', [
          { resourceId: OTHER_RES, revision: 1 },
        ]),
      })
    })
    const store = openLedgerStore(h.file)
    stores.push(store)
    try {
      const seq0 = store.read().length
      const actor = { id: 'main-1', role: 'main' as const }
      const ids = [SHELL_RES, PANEL_RES, WHEEL_RES, OTHER_RES]
      ids.forEach((resourceId, index) => {
        store.append({
          seq: seq0 + index,
          id: 'res-' + index,
          at: 1_700_000_000_000 + index,
          actor,
          type: 'resource/revised',
          taskId: null,
          resourceId,
          revision: 1,
        })
      })
    } finally {
      store.close()
    }
    const main = h.addMain(ROOT_ID)
    await authorizeCreate(h, main)
    const peer = ownerPeer()
    const full = expectOk(
      await h.call('open', { sessionId: ROOT_ID }, peer),
    ) as ModelingReadOpenValue
    expect(full.snapshot.roots).toEqual(['car', 'other-tree'])
    expect(full.snapshot.tree.map((node) => node.id)).toEqual(['car', 'other-tree'])
    expect(Object.keys(full.snapshot.resourceRevisions).sort()).toEqual(
      [SHELL_RES, PANEL_RES, WHEEL_RES, OTHER_RES].sort(),
    )

    const scoped = expectOk(
      await h.call('open', { sessionId: ROOT_ID, taskId: 'shell' }, peer),
    ) as ModelingReadOpenValue
    const shell = scoped.snapshot.tree[0]!
    expect(scoped.snapshot.roots).toEqual(['shell'])
    expect(shell).toMatchObject({ id: 'shell', parentId: null, rootId: 'shell' })
    expect(shell.children.map((node) => node.id)).toEqual(['panel'])
    expect(shell.children[0]).toMatchObject({ id: 'panel', parentId: 'shell', rootId: 'shell' })
    expect(shell.blockers.dependsOn).toEqual([])
    expect(shell.unmetChildren).toEqual(['panel'])
    expect(
      scoped.snapshot.events.every((event) => event.taskId === 'shell' || event.taskId === 'panel'),
    ).toBe(true)
    const blockedEvent = scoped.snapshot.events.find((event) => event.type === 'task/blocked')
    expect(blockedEvent?.dependsOn).toEqual([])
    expect(Object.keys(scoped.snapshot.resourceRevisions).sort()).toEqual(
      [SHELL_RES, PANEL_RES].sort(),
    )
    const json = JSON.stringify(scoped.snapshot)
    for (const forbidden of [
      'car',
      'wheel',
      'seat',
      'other-tree',
      WHEEL_RES,
      OTHER_RES,
      '车轮进度',
      '其它树进度',
      '建模整车',
      '其它树',
    ]) {
      expect(json).not.toContain(forbidden)
    }

    const leaf = expectOk(
      await h.call('open', { sessionId: ROOT_ID, taskId: 'panel' }, peer),
    ) as ModelingReadOpenValue
    expect(leaf.snapshot.tree[0]).toMatchObject({ id: 'panel', parentId: null, rootId: 'panel' })
    const leafJson = JSON.stringify(leaf.snapshot)
    for (const forbidden of [
      'car',
      'shell',
      'wheel',
      'seat',
      'other-tree',
      SHELL_RES,
      WHEEL_RES,
      OTHER_RES,
      '车壳进度',
    ]) {
      expect(leafJson).not.toContain(forbidden)
    }
    expect(Object.keys(leaf.snapshot.resourceRevisions)).toEqual([PANEL_RES])
    expectFailure(
      await h.call('snapshot', { token: scoped.token, taskId: 'wheel' }, peer),
      'invalid_params',
    )
    const sameScoped = expectOk(
      await h.call('snapshot', { token: scoped.token, cursor: scoped.snapshot.cursor }, peer),
    ) as ModelingReadUpdateValue
    expect(sameScoped.changed).toBe(false)
    expect(sameScoped.snapshot.tree[0]).toMatchObject({
      id: 'shell',
      parentId: null,
      rootId: 'shell',
    })
  })
})
