import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import { createFakeContext } from '../../../helpers/fake-context'
import { pkgPath } from '../../../helpers/pkg'
import type { HostContext } from '../../../../src/host/context.js'
import { installNativeDelegation } from '../../../../src/host/native-delegation.js'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import { operatorSelectors } from '../../../../src/modeling/rollout.js'
import { createTaskInvokerBridge } from '../../../../src/modeling/tasks/invoker-bridge.js'
import { resolveLedgerFile } from '../../../../src/modeling/tasks/ledger-path.js'
import { readTaskProjection } from '../../../../src/modeling/tasks/read-api.js'
import type { RecoveryProvider } from '../../../../src/modeling/tasks/rollup.js'
import { openLedgerStore } from '../../../../src/modeling/tasks/store.js'
import type {
  EvidenceRecord,
  ResourceKind,
  ResourceStamp,
  TaskEvent,
} from '../../../../src/modeling/tasks/types.js'
import { registerToolSurface } from '../../../../src/plugin-surfaces.js'
import { registerOp } from '../../../../src/tools/op/index.js'

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const ENABLE = ['4.1', '4.2', '3.6', '3.7'] as const
const HOST_OPS = [
  'modeling_task_read',
  'modeling_task_create',
  'modeling_task_assign',
  'modeling_task_progress',
  'modeling_task_evidence',
  'modeling_task_complete',
  'modeling_task_reopen',
  'modeling_task_revise',
] as const
const SIX_TOOLS = [
  'blender_inspect',
  'blender_op',
  'blender_py',
  'blender_run',
  'blender_see',
  'blender_session',
] as const
const RID1 = '11111111-2222-4333-8444-555555555555'
const SHA = 'a'.repeat(64)
const SECRET = 'sk-live-secret-1234567890'
const RAW_PATH = 'C:\\Users\\secret\\car'

interface ToolView {
  name: string
  description?: string
  parameters?: unknown
  output?: { schema: JsonSchemaNode; render(args: unknown, value: unknown): unknown }
  execute(args: unknown, exec?: unknown): Promise<unknown>
}

interface FixtureAgent {
  id: string
  options?: { subagentDepth?: number }
  session: {
    id: string
    header: {
      id: string
      origin?: string
      parentSession?: string
      delegationDepth?: number
    }
  }
}

interface HostAccess {
  inject: string[][]
  on: string[]
  agentsGet: number
  rootOf: number
}

interface HostFixture {
  profile: 'web' | 'desktop'
  ctx: HostContext
  fake: ReturnType<typeof createFakeContext>
  gateway: GatewayBinding
  gatewayCalls: string[]
  access: HostAccess
  registerRoot(id: string): FixtureAgent
  registerChild(id: string, rootId: string): FixtureAgent
  registerRaw(agent: FixtureAgent, root?: FixtureAgent): void
  startSub(childId: string, rootId: string, runId?: string): void
  endSub(childId: string, runId?: string): void
  disposeAgent(agent: FixtureAgent): void
  installDelegation(): void
  dispose(): void
}

interface ProviderState {
  archive: Map<string, EvidenceRecord>
  resources: Map<string, ResourceStamp>
  rules: Map<string, string>
  throwResource?: Error
}

const artifactRoot = pkgPath('temp', 'test-artifacts', 'modeling-tasks-invoker')
const homes: string[] = []
const fixtures: HostFixture[] = []

afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.dispose()
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected object')
  }
  return value as Record<string, unknown>
}

function tempHome(): string {
  mkdirSync(artifactRoot, { recursive: true })
  const home = mkdtempSync(path.join(artifactRoot, 'home-'))
  homes.push(home)
  return home
}

function envFor(
  profile: 'web' | 'desktop',
  enable: readonly string[] = ENABLE,
  version = ALPHA2,
): NodeJS.ProcessEnv {
  return { [KEY]: JSON.stringify({ [profile]: { version, enable: [...enable] } }) }
}

function createHostFixture(profile: 'web' | 'desktop', withoutServices = false): HostFixture {
  const fake = createFakeContext()
  const agents = new Map<string, FixtureAgent>()
  const roots = new WeakMap<object, FixtureAgent>()
  const listeners = new Map<string, Set<(event: unknown) => void>>()
  const access: HostAccess = { inject: [], on: [], agentsGet: 0, rootOf: 0 }
  const gatewayCalls: string[] = []
  const providerInfo = { name: 'spawn', continuable: true, inheritsParentContext: false }
  const emit = (name: string, event: unknown) => {
    for (const listener of [...(listeners.get(name) ?? [])]) listener(event)
  }
  const on = (name: string, receive: (event: unknown) => void) => {
    access.on.push(name)
    const set = listeners.get(name) ?? new Set<(event: unknown) => void>()
    set.add(receive)
    listeners.set(name, set)
    return () => {
      set.delete(receive)
    }
  }
  const services = {
    agents: {
      get(id: string) {
        access.agentsGet += 1
        return agents.get(id)
      },
    },
    subagents: {
      rootOf(agent: FixtureAgent) {
        access.rootOf += 1
        return roots.get(agent) ?? agent
      },
      getProvider(name: string) {
        return name === 'spawn' ? providerInfo : undefined
      },
    },
    on,
    effect(install: () => () => void, label?: string) {
      return fake.ctx.effect(install, label)
    },
  }
  const scope = withoutServices
    ? { on, effect: services.effect }
    : { agents: services.agents, subagents: services.subagents, on, effect: services.effect }
  Object.assign(fake.ctx, {
    profileContext: { name: profile },
    inject(deps: string[], attach: (scope: unknown) => void) {
      access.inject.push([...deps])
      attach(scope)
    },
    on,
  })
  const gateway = {
    ensureReady: async () => {
      gatewayCalls.push('ensureReady')
      return {
        ok: false,
        failure: { code: 'gateway_unreachable', root_cause: 'fixture has no gateway', fix: 'none' },
      }
    },
    endpoint: () => ({ port: 0 }),
  } as unknown as GatewayBinding
  const ctx = fake.ctx as unknown as HostContext
  const fixture: HostFixture = {
    profile,
    ctx,
    fake,
    gateway,
    gatewayCalls,
    access,
    registerRoot(id: string) {
      const agent: FixtureAgent = {
        id,
        options: { subagentDepth: 0 },
        session: { id, header: { id, origin: 'main', delegationDepth: 0 } },
      }
      agents.set(id, agent)
      roots.set(agent, agent)
      return agent
    },
    registerChild(id: string, rootId: string) {
      const root = agents.get(rootId)
      if (!root) throw new Error('missing root ' + rootId)
      const agent: FixtureAgent = {
        id,
        options: { subagentDepth: 1 },
        session: {
          id,
          header: { id, origin: 'subagent', delegationDepth: 1, parentSession: rootId },
        },
      }
      agents.set(id, agent)
      roots.set(agent, root)
      return agent
    },
    registerRaw(agent: FixtureAgent, root?: FixtureAgent) {
      agents.set(agent.id, agent)
      roots.set(agent, root ?? agent)
    },
    startSub(childId: string, rootId: string, runId = 'run-1') {
      emit('subagent/start', {
        id: childId,
        parentSessionId: rootId,
        runId,
        local: true,
        provider: 'spawn',
      })
    },
    endSub(childId: string, runId = 'run-1') {
      emit('subagent/end', { id: childId, runId })
    },
    disposeAgent(agent: FixtureAgent) {
      emit('agent/disposed', { agent })
    },
    installDelegation() {
      installNativeDelegation(ctx)
    },
    dispose() {
      fake.dispose()
    },
  }
  fixtures.push(fixture)
  return fixture
}

function toolView(tool: unknown): ToolView {
  return tool as ToolView
}

function setupTool(
  fixture: HostFixture,
  home: string,
  env: NodeJS.ProcessEnv,
  provider?: RecoveryProvider,
): { bridge: unknown; tool: ToolView } {
  const bridge = createTaskInvokerBridge(
    fixture.ctx,
    home,
    operatorSelectors(fixture.profile, env),
    provider,
  )
  expect(bridge).toBeDefined()
  registerOp(fixture.ctx, fixture.gateway, bridge)
  const tool = fixture.fake.tools.find((entry) => entry.name === 'blender_op')
  if (!tool) throw new Error('blender_op was not registered')
  return { bridge, tool: toolView(tool) }
}

async function callTask(
  tool: ToolView,
  op: string,
  modeling: Record<string, unknown>,
  agent: FixtureAgent,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const raw = await tool.execute(
    { op, modeling },
    { agent, signal: signal ?? new AbortController().signal, callId: 'call-' + op },
  )
  const receipt = asRecord(raw)
  if (!tool.output) throw new Error('tool output schema missing')
  expect(validateJsonSchemaValue(tool.output.schema, receipt)).toEqual([])
  return receipt
}

function expectOk(receipt: Record<string, unknown>, op: string): Record<string, unknown> {
  expect(receipt.version).toBe(1)
  expect(receipt.ok).toBe(true)
  expect(receipt.op).toBe(op)
  expect(receipt.failure).toBeNull()
  expect(asRecord(receipt.summary).ok).toBe(true)
  return asRecord(receipt.domain)
}

function expectFailure(
  receipt: Record<string, unknown>,
  op: string,
  code: string,
  domainNull = false,
): void {
  expect(receipt.version).toBe(1)
  expect(receipt.ok).toBe(false)
  expect(receipt.op).toBe(op)
  expect(receipt.failure).toEqual({
    code,
    scene_changed: false,
    recovery: 'rejected_before_write',
  })
  expect(receipt.targets).toEqual([])
  expect(receipt.affected).toEqual([])
  expect(asRecord(receipt.summary).ok).toBe(false)
  if (domainNull) expect(receipt.domain).toBeNull()
}

function taskOf(receipt: Record<string, unknown>): Record<string, unknown> {
  return asRecord(asRecord(asRecord(receipt.domain)).task)
}

function requirements(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    goal: '制作硬表面汽车',
    constraints: '保持水密',
    delivery: '可编辑交付',
    acceptance: '水密闭合',
    parameters: '单位毫米',
    budgets: [
      {
        kind: 'hard',
        metric: 'triangles',
        unit: 'count',
        scope: 'body',
        limit: 100000,
        source: 'user',
      },
    ],
    ...overrides,
  }
}

function evidenceInput(id = 'ev-1', overrides: Record<string, unknown> = {}) {
  return {
    id,
    kind: 'observation',
    reference: 'obs-' + id,
    content_sha256: SHA,
    revision_vector: [{ id: RID1, kind: 'mesh', revision: 1, generation: 0 }],
    rule_version: 'rules-v1',
    coverage: 'complete',
    ...overrides,
  }
}

function createProvider(state: ProviderState): RecoveryProvider {
  return {
    resolveEvidence: (taskId, evidenceId) => state.archive.get(taskId + ':' + evidenceId),
    currentResource: (resourceId) => {
      if (state.throwResource) throw state.throwResource
      return state.resources.get(resourceId)
    },
    currentRuleVersion: (taskId, kind) => state.rules.get(taskId + ':' + kind),
  }
}

function prepareEvidence(
  state: ProviderState,
  taskId: string,
  input: Record<string, unknown>,
  acceptanceVersion = 1,
): void {
  const vector = input.revision_vector as Array<{
    id: string
    kind: ResourceKind
    revision: number
    generation: number
  }>
  const record: EvidenceRecord = {
    id: String(input.id),
    kind: String(input.kind),
    ref: String(input.reference),
    digest: String(input.content_sha256),
    resources: vector.map((stamp) => ({
      resourceId: stamp.id,
      revision: stamp.revision,
      kind: stamp.kind,
      generation: stamp.generation,
    })),
    ruleVersion: String(input.rule_version),
    acceptanceVersion,
    coverage: input.coverage as EvidenceRecord['coverage'],
  }
  state.archive.set(taskId + ':' + record.id, record)
  for (const stamp of vector) {
    state.resources.set(stamp.id, {
      resourceId: stamp.id,
      revision: stamp.revision,
      kind: stamp.kind,
      generation: stamp.generation,
    })
  }
  state.rules.set(taskId + ':' + record.kind, record.ruleVersion)
}

function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...listFiles(full))
    else out.push(full)
  }
  return out
}

function ledgerFiles(home: string): string[] {
  return listFiles(home).filter((file) => file.endsWith('.db'))
}

function readLedgers(home: string): Array<{ file: string; events: TaskEvent[] }> {
  return ledgerFiles(home).map((file) => {
    const store = openLedgerStore(file)
    try {
      return { file, events: store.read() }
    } finally {
      store.close()
    }
  })
}

function eventsOf(home: string, taskId: string): TaskEvent[] {
  const found = readLedgers(home).find(({ events }) =>
    events.some((event) => event.taskId === taskId),
  )
  if (!found) throw new Error('ledger events not found for task ' + taskId)
  return found.events
}

function attemptsOf(events: TaskEvent[]): TaskEvent[] {
  return events.filter((event) => event.type === 'attempt/rejected')
}

async function createRootTask(
  tool: ToolView,
  agent: FixtureAgent,
  overrides: Record<string, unknown> = {},
): Promise<{ taskId: string; receipt: Record<string, unknown> }> {
  const receipt = await callTask(
    tool,
    'modeling_task_create',
    { requirements: requirements(overrides) },
    agent,
  )
  expectOk(receipt, 'modeling_task_create')
  return { taskId: String(taskOf(receipt).id), receipt }
}

describe('blender_op task invocation bridge', () => {
  it('keeps the real six-tool surface and legacy blender_op path intact', async () => {
    const fixture = createHostFixture('web')
    registerToolSurface(fixture.ctx, fixture.gateway)
    const names = fixture.fake.tools.map((tool) => tool.name).sort()
    expect(names).toEqual([...SIX_TOOLS].sort())
    const op = fixture.fake.tools.find((tool) => tool.name === 'blender_op')
    if (!op) throw new Error('blender_op missing')
    const tool = toolView(op)
    const help = asRecord(await tool.execute({ action: 'help' }, {}))
    expect(String(help.text)).toContain('blender_op 动作')
    expect(fixture.gatewayCalls).toEqual([])
    const legacy = asRecord(await tool.execute({ action: 'plan', op: 'catalog' }, {}))
    expect(asRecord(legacy.envelope).code).toBe('gateway_unreachable')
    expect(fixture.gatewayCalls).toEqual(['ensureReady'])
  })

  it.each(['web', 'desktop'] as const)(
    'keeps task invocation off for default, partial, wrong-version and other-target plans without services or stores (%s)',
    async (profile) => {
      const home = tempHome()
      const fixture = createHostFixture(profile)
      fixture.installDelegation()
      const injects = fixture.access.inject.length
      const gets = fixture.access.agentsGet
      const other = profile === 'web' ? 'desktop' : 'web'
      const offPlans: NodeJS.ProcessEnv[] = [
        {},
        { [KEY]: 'not-json' },
        envFor(profile, ['4.1', '4.2']),
        envFor(profile, ['4.1', '4.2', '3.6']),
        envFor(profile, ['4.1', '4.2', '3.6', '3.7'], '0.4.0-alpha.3'),
        envFor(profile, ['4.1', '4.2', '3.6', '3.7'], '0.4.0-alpha.20'),
        envFor(other, ENABLE),
      ]
      for (const env of offPlans) {
        expect(
          createTaskInvokerBridge(fixture.ctx, home, operatorSelectors(profile, env)),
          JSON.stringify(env),
        ).toBeUndefined()
      }
      const enabledEnv = envFor(profile, ENABLE)
      expect(
        createTaskInvokerBridge(
          fixture.ctx,
          'relative-home',
          operatorSelectors(profile, enabledEnv),
        ),
      ).toBeUndefined()
      expect(fixture.access.inject).toHaveLength(injects)
      expect(fixture.access.agentsGet).toBe(gets)
      expect(existsSync(path.join(home, 'modeling', 'tasks'))).toBe(false)
      expect(ledgerFiles(home)).toEqual([])

      const root = fixture.registerRoot('root-1')
      const bridge = createTaskInvokerBridge(
        fixture.ctx,
        home,
        operatorSelectors(profile, enabledEnv),
      )
      expect(bridge).toBeDefined()
      expect(bridge?.ops).toEqual([...HOST_OPS])
      expect(fixture.access.inject).toHaveLength(injects + 1)
      registerOp(fixture.ctx, fixture.gateway, bridge)
      const tool = toolView(fixture.fake.tools.find((entry) => entry.name === 'blender_op'))
      const properties = asRecord(asRecord(tool.parameters).properties)
      const opEnum = asRecord(properties.op).enum as string[]
      for (const op of HOST_OPS) expect(opEnum).toContain(op)
      const created = await createRootTask(tool, root)
      expect(created.taskId).toMatch(/^[0-9a-f-]{36}$/)
      expect(fixture.gatewayCalls).toEqual([])
      const files = ledgerFiles(home)
      expect(files).toHaveLength(1)
      expect(path.dirname(files[0])).toBe(path.join(home, 'modeling', 'tasks'))
      expect(path.basename(files[0])).toMatch(/^ledger-[0-9a-f]{64}\.db$/)
      expect(path.basename(files[0])).not.toContain('root-1')
      const otherFixture = createHostFixture(other)
      expect(
        createTaskInvokerBridge(otherFixture.ctx, home, operatorSelectors(other, enabledEnv)),
      ).toBeUndefined()
    },
  )

  it('maps the real main exec context to a root ledger and isolates stores by profile and root hash', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    fixture.installDelegation()
    const root = fixture.registerRoot('root-1')
    const env = envFor('web', ENABLE)
    const { tool } = setupTool(fixture, home, env)
    const { taskId } = await createRootTask(tool, root)
    const events = eventsOf(home, taskId)
    expect(events[0]).toMatchObject({
      type: 'task/created',
      taskId,
      actor: { id: 'root-1', role: 'main' },
    })
    const read = await callTask(tool, 'modeling_task_read', { task_id: taskId }, root)
    expectOk(read, 'modeling_task_read')
    expect(taskOf(read).id).toBe(taskId)
    expect(fixture.gatewayCalls).toEqual([])
    const files = ledgerFiles(home)
    expect(files).toHaveLength(1)
    expect(path.basename(files[0])).not.toContain('root-1')
    expect(path.basename(files[0])).not.toContain('web')

    const desktop = createHostFixture('desktop')
    desktop.installDelegation()
    const desktopRoot = desktop.registerRoot('root-1')
    const desktopSetup = setupTool(desktop, home, envFor('desktop', ENABLE))
    const desktopTask = await createRootTask(desktopSetup.tool, desktopRoot)
    expect(desktopTask.taskId).not.toBe(taskId)
    const crossProfile = await callTask(
      desktopSetup.tool,
      'modeling_task_read',
      { task_id: taskId },
      desktopRoot,
    )
    expectFailure(crossProfile, 'modeling_task_read', 'modeling_task_missing')
    expect(ledgerFiles(home)).toHaveLength(2)
    for (const file of ledgerFiles(home)) {
      expect(path.basename(file)).toMatch(/^ledger-[0-9a-f]{64}\.db$/)
    }
  })

  it('reads the closed ledger created by the 3.7 bridge through the shared path function without side effects', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    fixture.installDelegation()
    const root = fixture.registerRoot('root-1')
    const { tool } = setupTool(fixture, home, envFor('web', ENABLE))
    const { taskId } = await createRootTask(tool, root, { goal: '只读复用' })
    const events = eventsOf(home, taskId)
    const expectedFile = resolveLedgerFile(home, 'web', 'root-1')
    expect(ledgerFiles(home)).toEqual([expectedFile])
    const dir = path.dirname(expectedFile)
    expect(readdirSync(dir)).toEqual([path.basename(expectedFile)])
    // Capture real, checkpointed sidecars without changing the task history.
    const writer = new DatabaseSync(expectedFile)
    let walLeftover: Buffer
    let shmLeftover: Buffer
    try {
      writer.exec('PRAGMA journal_mode=WAL')
      const current = Number(writer.prepare('PRAGMA user_version').get()!.user_version)
      writer.exec(`PRAGMA user_version=${current}`)
      const check = writer.prepare('PRAGMA wal_checkpoint(FULL)').get()!
      expect(check.busy).toBe(0)
      expect(check.log).toBeGreaterThan(0)
      expect(check.checkpointed).toBe(check.log)
      walLeftover = readFileSync(expectedFile + '-wal')
      shmLeftover = readFileSync(expectedFile + '-shm')
    } finally {
      writer.close()
    }
    const bytesBefore = readFileSync(expectedFile)
    const statBefore = statSync(expectedFile)
    const filesBefore = listFiles(home).sort()

    const read = readTaskProjection({
      home,
      scope: { profile: 'web', sessionId: 'root-1', rootId: 'root-1' },
    })
    expect(read.ok).toBe(true)
    if (!read.ok) throw new Error('unexpected projection failure: ' + read.code)
    expect(read.snapshot.tree[0]).toMatchObject({ id: taskId, title: '只读复用' })
    expect(read.snapshot.cursor.seq).toBe(events[events.length - 1]!.seq)
    expect(readFileSync(expectedFile).equals(bytesBefore)).toBe(true)
    expect(statSync(expectedFile).size).toBe(statBefore.size)
    expect(statSync(expectedFile).mtimeMs).toBe(statBefore.mtimeMs)
    expect(listFiles(home).sort()).toEqual(filesBefore)
    expect(readdirSync(dir).some((name) => /-(wal|shm|journal)$/.test(name))).toBe(false)

    writeFileSync(expectedFile + '-wal', walLeftover)
    writeFileSync(expectedFile + '-shm', shmLeftover)
    const sidecarsBefore = readdirSync(dir).sort()
    const afterLeftover = readTaskProjection({
      home,
      scope: { profile: 'web', sessionId: 'root-1', rootId: 'root-1' },
      cursor: read.snapshot.cursor,
    })
    expect(afterLeftover.ok).toBe(true)
    if (!afterLeftover.ok) throw new Error('unexpected projection failure: ' + afterLeftover.code)
    expect(afterLeftover.unchanged).toBe(true)
    expect(afterLeftover.snapshot).toEqual(read.snapshot)
    expect(readFileSync(expectedFile).equals(bytesBefore)).toBe(true)
    expect(readFileSync(expectedFile + '-wal').equals(walLeftover)).toBe(true)
    expect(readFileSync(expectedFile + '-shm').equals(shmLeftover)).toBe(true)
    expect(readdirSync(dir).sort()).toEqual(sidecarsBefore)

    const corrupt = Buffer.from('leftover-wal-bytes')
    writeFileSync(expectedFile + '-wal', corrupt)
    const damaged = readTaskProjection({
      home,
      scope: { profile: 'web', sessionId: 'root-1', rootId: 'root-1' },
      cursor: read.snapshot.cursor,
    })
    expect(damaged).toMatchObject({ ok: false, code: 'ledger_unavailable' })
    expect(readFileSync(expectedFile)).toEqual(bytesBefore)
    expect(readFileSync(expectedFile + '-wal')).toEqual(corrupt)
    expect(readFileSync(expectedFile + '-shm')).toEqual(shmLeftover)
    expect(readdirSync(dir).sort()).toEqual(sidecarsBefore)

    const traversalHome = home + path.sep + '..' + path.sep + 'escape'
    expect(
      createTaskInvokerBridge(
        fixture.ctx,
        traversalHome,
        operatorSelectors('web', envFor('web', ENABLE)),
      ),
    ).toBeUndefined()
    expect(existsSync(traversalHome)).toBe(false)
    expect(ledgerFiles(home)).toEqual([expectedFile])
  })

  it('binds sub progress to live delegation and leaves exactly one rejection audit per scope denial', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    fixture.installDelegation()
    const root = fixture.registerRoot('root-1')
    const sub = fixture.registerChild('sub-1', 'root-1')
    fixture.startSub('sub-1', 'root-1', 'run-1')
    const env = envFor('web', ENABLE)
    const { tool } = setupTool(fixture, home, env)
    const { taskId: rootId } = await createRootTask(tool, root)
    const childReceipt = await callTask(
      tool,
      'modeling_task_create',
      { requirements: requirements({ goal: '车轮子任务' }), parent_id: rootId },
      root,
    )
    expectOk(childReceipt, 'modeling_task_create')
    const childId = String(taskOf(childReceipt).id)
    const assigned = await callTask(
      tool,
      'modeling_task_assign',
      { task_id: childId, acceptance_version: 1, assignee: 'sub-1' },
      root,
    )
    expectOk(assigned, 'modeling_task_assign')

    const subRead = await callTask(tool, 'modeling_task_read', { task_id: childId }, sub)
    expectOk(subRead, 'modeling_task_read')
    expect(taskOf(subRead).id).toBe(childId)
    const progress = await callTask(
      tool,
      'modeling_task_progress',
      { task_id: childId, acceptance_version: 1, state: 'in_progress', note: '子代理推进' },
      sub,
    )
    expectOk(progress, 'modeling_task_progress')
    expect(taskOf(progress).progress).toMatchObject({
      note: '子代理推进',
      actor: { id: 'sub-1', role: 'sub' },
    })

    const beforeRead = eventsOf(home, rootId)
    const deniedRead = await callTask(tool, 'modeling_task_read', { task_id: rootId }, sub)
    expectFailure(deniedRead, 'modeling_task_read', 'scope_forbidden')
    const afterRead = eventsOf(home, rootId)
    expect(afterRead).toHaveLength(beforeRead.length + 1)
    expect(afterRead.slice(0, -1)).toEqual(beforeRead)
    expect(afterRead[afterRead.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId: rootId,
      attempted: 'read',
      actor: { id: 'sub-1', role: 'sub' },
    })

    const beforeAssign = eventsOf(home, childId)
    const deniedAssign = await callTask(
      tool,
      'modeling_task_assign',
      { task_id: childId, acceptance_version: 1, assignee: 'sub-1' },
      sub,
    )
    expectFailure(deniedAssign, 'modeling_task_assign', 'scope_forbidden', true)
    const afterAssign = eventsOf(home, childId)
    expect(afterAssign).toHaveLength(beforeAssign.length + 1)
    expect(afterAssign[afterAssign.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId: childId,
      attempted: 'assign',
      actor: { id: 'sub-1', role: 'sub' },
    })

    const beforeComplete = eventsOf(home, childId)
    const deniedComplete = await callTask(
      tool,
      'modeling_task_complete',
      { task_id: childId, acceptance_version: 1, evidence_ids: ['ev-x'] },
      sub,
    )
    expectFailure(deniedComplete, 'modeling_task_complete', 'scope_forbidden', true)
    const afterComplete = eventsOf(home, childId)
    expect(afterComplete).toHaveLength(beforeComplete.length + 1)
    expect(afterComplete[afterComplete.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId: childId,
      attempted: 'recordCompletion',
      actor: { id: 'sub-1', role: 'sub' },
    })

    const beforeProgress = eventsOf(home, rootId)
    const deniedProgress = await callTask(
      tool,
      'modeling_task_progress',
      { task_id: rootId, acceptance_version: 1, state: 'in_progress', note: '越权推进' },
      sub,
    )
    expectFailure(deniedProgress, 'modeling_task_progress', 'scope_forbidden')
    const afterProgress = eventsOf(home, rootId)
    expect(afterProgress).toHaveLength(beforeProgress.length + 1)
    expect(afterProgress[afterProgress.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId: rootId,
      attempted: 'reportProgress',
      actor: { id: 'sub-1', role: 'sub' },
    })

    const beforeEvidence = eventsOf(home, rootId)
    const deniedEvidence = await callTask(
      tool,
      'modeling_task_evidence',
      { task_id: rootId, acceptance_version: 1, evidence: evidenceInput('ev-denied') },
      sub,
    )
    expectFailure(deniedEvidence, 'modeling_task_evidence', 'scope_forbidden')
    const afterEvidence = eventsOf(home, rootId)
    expect(afterEvidence).toHaveLength(beforeEvidence.length + 1)
    expect(afterEvidence[afterEvidence.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId: rootId,
      attempted: 'submitEvidence',
      actor: { id: 'sub-1', role: 'sub' },
    })

    const beforeGhost = eventsOf(home, childId)
    const ghostAssign = await callTask(
      tool,
      'modeling_task_assign',
      { task_id: childId, acceptance_version: 1, assignee: 'ghost-agent' },
      root,
    )
    expectFailure(ghostAssign, 'modeling_task_assign', 'scope_forbidden')
    const afterGhost = eventsOf(home, childId)
    expect(afterGhost).toHaveLength(beforeGhost.length + 1)
    expect(afterGhost[afterGhost.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId: childId,
      attempted: 'assign',
      actor: { id: 'root-1', role: 'main' },
    })
    expect(attemptsOf(afterGhost).filter((event) => event.taskId === childId)).toHaveLength(3)

    const finalRead = await callTask(tool, 'modeling_task_read', { task_id: childId }, root)
    expectOk(finalRead, 'modeling_task_read')
    expect(taskOf(finalRead).assignee).toEqual({ id: 'sub-1', role: 'sub' })
    expect(taskOf(finalRead).progress).toMatchObject({ note: '子代理推进' })
    expect(asRecord(taskOf(finalRead).state).done).toBe(false)
  })

  it('rejects forged, unknown, session-mismatched, service-less and parameter identity attempts without opening stores', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    fixture.installDelegation()
    const root = fixture.registerRoot('root-1')
    const env = envFor('web', ENABLE)
    const { tool } = setupTool(fixture, home, env)

    const forged = await callTask(
      tool,
      'modeling_task_read',
      { task_id: 'task-1' },
      {
        ...root,
      },
    )
    expectFailure(forged, 'modeling_task_read', 'caller_identity_required', true)
    const unknown = await callTask(
      tool,
      'modeling_task_read',
      { task_id: 'task-1' },
      {
        id: 'ghost',
        options: { subagentDepth: 0 },
        session: { id: 'ghost', header: { id: 'ghost', origin: 'main', delegationDepth: 0 } },
      },
    )
    expectFailure(unknown, 'modeling_task_read', 'caller_identity_required', true)
    const mismatched: FixtureAgent = {
      id: 'root-mismatch',
      options: { subagentDepth: 0 },
      session: {
        id: 'other-session',
        header: { id: 'root-mismatch', origin: 'main', delegationDepth: 0 },
      },
    }
    fixture.registerRaw(mismatched, mismatched)
    const crossSession = await callTask(
      tool,
      'modeling_task_read',
      { task_id: 'task-1' },
      mismatched,
    )
    expectFailure(crossSession, 'modeling_task_read', 'caller_identity_required', true)

    const adapterForged = asRecord(
      await tool.execute(
        {
          op: 'modeling_task_read',
          modeling: { task_id: 'task-1' },
          agentId: 'root-1',
          session_id: 'forged',
        },
        { agent: root, signal: new AbortController().signal },
      ),
    )
    expectFailure(adapterForged, 'modeling_task_read', 'invalid_params', true)
    await expect(
      tool.execute(
        {
          op: 'modeling_task_read',
          modeling: { task_id: 'task-1', agentId: 'root-1', role: 'main' },
        },
        { agent: root, signal: new AbortController().signal },
      ),
    ).rejects.toThrow()
    await expect(
      tool.execute(
        {
          op: 'modeling_task_read',
          modeling: { task_id: 'task-1', caller: { id: 'root-1', role: 'main' } },
        },
        { agent: root, signal: new AbortController().signal },
      ),
    ).rejects.toThrow()
    for (const placeholder of ['unknown-agent', 'unknown-session']) {
      const agent: FixtureAgent = {
        id: placeholder,
        options: { subagentDepth: 0 },
        session: {
          id: placeholder,
          header: { id: placeholder, origin: 'main', delegationDepth: 0 },
        },
      }
      fixture.registerRaw(agent, agent)
      const rejected = await callTask(tool, 'modeling_task_read', { task_id: 'task-1' }, agent)
      expectFailure(rejected, 'modeling_task_read', 'caller_identity_required', true)
    }
    expect(existsSync(path.join(home, 'modeling', 'tasks'))).toBe(false)
    expect(ledgerFiles(home)).toEqual([])

    const noServiceHome = tempHome()
    const bare = createHostFixture('web', true)
    bare.installDelegation()
    const bareRoot = bare.registerRoot('root-1')
    const bareSetup = setupTool(bare, noServiceHome, envFor('web', ENABLE))
    const noService = await callTask(
      bareSetup.tool,
      'modeling_task_create',
      { requirements: requirements() },
      bareRoot,
    )
    expectFailure(noService, 'modeling_task_create', 'caller_identity_required', true)
    expect(ledgerFiles(noServiceHome)).toEqual([])
  })

  it('rejects wrong parents, revoked delegations, disposed hosts and cross-root access without writes', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    fixture.installDelegation()
    const root1 = fixture.registerRoot('root-1')
    const root2 = fixture.registerRoot('root-2')
    const sub = fixture.registerChild('sub-1', 'root-1')
    fixture.startSub('sub-1', 'root-1', 'run-1')
    const env = envFor('web', ENABLE)
    const { tool } = setupTool(fixture, home, env)
    const { taskId: rootTask1 } = await createRootTask(tool, root1)
    const root2Task = await createRootTask(tool, root2)
    expect(root2Task.taskId).not.toBe(rootTask1)
    expect(ledgerFiles(home)).toHaveLength(2)
    const crossRoot = await callTask(
      tool,
      'modeling_task_read',
      { task_id: root2Task.taskId },
      root1,
    )
    expectFailure(crossRoot, 'modeling_task_read', 'modeling_task_missing')
    const childReceipt = await callTask(
      tool,
      'modeling_task_create',
      { requirements: requirements({ goal: '子任务' }), parent_id: rootTask1 },
      root1,
    )
    expectOk(childReceipt, 'modeling_task_create')
    const childId = String(taskOf(childReceipt).id)
    const assigned = await callTask(
      tool,
      'modeling_task_assign',
      { task_id: childId, acceptance_version: 1, assignee: 'sub-1' },
      root1,
    )
    expectOk(assigned, 'modeling_task_assign')

    const wrongParentOriginal = sub.session.header.parentSession
    sub.session.header.parentSession = 'root-2'
    const beforeWrong = eventsOf(home, childId)
    const wrongParent = await callTask(
      tool,
      'modeling_task_progress',
      { task_id: childId, acceptance_version: 1, state: 'in_progress', note: '错父' },
      sub,
    )
    expectFailure(wrongParent, 'modeling_task_progress', 'scope_forbidden', true)
    expect(eventsOf(home, childId)).toEqual(beforeWrong)
    sub.session.header.parentSession = wrongParentOriginal
    fixture.startSub('sub-1', 'root-1', 'run-2')
    const resumed = await callTask(
      tool,
      'modeling_task_progress',
      { task_id: childId, acceptance_version: 1, state: 'in_progress', note: '恢复委派' },
      sub,
    )
    expectOk(resumed, 'modeling_task_progress')

    fixture.endSub('sub-1', 'run-2')
    const beforeRevoked = eventsOf(home, childId)
    const revoked = await callTask(
      tool,
      'modeling_task_progress',
      { task_id: childId, acceptance_version: 1, state: 'in_progress', note: '撤销后' },
      sub,
    )
    expectFailure(revoked, 'modeling_task_progress', 'scope_forbidden', true)
    expect(eventsOf(home, childId)).toEqual(beforeRevoked)

    const profileName = fixture.ctx.profileContext?.name
    if (fixture.ctx.profileContext) fixture.ctx.profileContext.name = 'desktop'
    const beforeProfile = eventsOf(home, rootTask1)
    const crossProfile = await callTask(tool, 'modeling_task_read', { task_id: rootTask1 }, root1)
    expectFailure(crossProfile, 'modeling_task_read', 'scope_forbidden', true)
    expect(eventsOf(home, rootTask1)).toEqual(beforeProfile)
    if (fixture.ctx.profileContext) fixture.ctx.profileContext.name = profileName

    fixture.dispose()
    const beforeDisposed = eventsOf(home, rootTask1)
    const disposed = await callTask(tool, 'modeling_task_read', { task_id: rootTask1 }, root1)
    expectFailure(disposed, 'modeling_task_read', 'caller_identity_required', true)
    expect(eventsOf(home, rootTask1)).toEqual(beforeDisposed)
  })

  it('rechecks signal, delegation, identity and switch after async gaps before any transaction', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    fixture.installDelegation()
    const root = fixture.registerRoot('root-1')
    const sub = fixture.registerChild('sub-1', 'root-1')
    fixture.startSub('sub-1', 'root-1', 'run-1')
    const env = envFor('web', ENABLE)
    const { tool } = setupTool(fixture, home, env)
    const { taskId } = await createRootTask(tool, root)
    const childReceipt = await callTask(
      tool,
      'modeling_task_create',
      { requirements: requirements({ goal: '异步重核' }), parent_id: taskId },
      root,
    )
    expectOk(childReceipt, 'modeling_task_create')
    const childId = String(taskOf(childReceipt).id)
    const assigned = await callTask(
      tool,
      'modeling_task_assign',
      { task_id: childId, acceptance_version: 1, assignee: 'sub-1' },
      root,
    )
    expectOk(assigned, 'modeling_task_assign')

    const aborted = new AbortController()
    aborted.abort()
    const beforeAborted = eventsOf(home, childId)
    const abortedReceipt = await callTask(
      tool,
      'modeling_task_progress',
      { task_id: childId, acceptance_version: 1, state: 'in_progress', note: '已中止' },
      sub,
      aborted.signal,
    )
    expectFailure(abortedReceipt, 'modeling_task_progress', 'invalid_params', true)
    expect(eventsOf(home, childId)).toEqual(beforeAborted)

    const pendingRevoke = tool.execute(
      {
        op: 'modeling_task_progress',
        modeling: {
          task_id: childId,
          acceptance_version: 1,
          state: 'in_progress',
          note: '竞态撤销',
        },
      },
      { agent: sub, signal: new AbortController().signal },
    )
    fixture.endSub('sub-1', 'run-1')
    const revokedReceipt = asRecord(await pendingRevoke)
    expectFailure(revokedReceipt, 'modeling_task_progress', 'scope_forbidden', true)
    expect(eventsOf(home, childId)).toEqual(beforeAborted)

    fixture.startSub('sub-1', 'root-1', 'run-2')
    const pendingSwitch = tool.execute(
      {
        op: 'modeling_task_progress',
        modeling: {
          task_id: childId,
          acceptance_version: 1,
          state: 'in_progress',
          note: '竞态关旗',
        },
      },
      { agent: sub, signal: new AbortController().signal },
    )
    env[KEY] = JSON.stringify({ web: { version: ALPHA2, enable: ['4.1', '4.2', '3.6'] } })
    const switchedReceipt = asRecord(await pendingSwitch)
    expectFailure(switchedReceipt, 'modeling_task_progress', 'unsupported', true)
    expect(eventsOf(home, childId)).toEqual(beforeAborted)
    env[KEY] = envFor('web', ENABLE)[KEY]
    const reenabled = await callTask(
      tool,
      'modeling_task_progress',
      { task_id: childId, acceptance_version: 1, state: 'in_progress', note: '重新开启' },
      sub,
    )
    expectOk(reenabled, 'modeling_task_progress')

    const mutable = { task_id: taskId }
    const pendingRead = tool.execute(
      { op: 'modeling_task_read', modeling: mutable },
      { agent: sub, signal: new AbortController().signal },
    )
    mutable.task_id = childId
    const readReceipt = asRecord(await pendingRead)
    expectFailure(readReceipt, 'modeling_task_read', 'scope_forbidden')
    const rootEvents = eventsOf(home, taskId)
    expect(rootEvents[rootEvents.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId,
      attempted: 'read',
      actor: { id: 'sub-1', role: 'sub' },
    })
    expect(attemptsOf(eventsOf(home, childId)).filter((event) => event.taskId === childId)).toEqual(
      [],
    )

    const controller = new AbortController()
    const pendingAbort = tool.execute(
      {
        op: 'modeling_task_progress',
        modeling: {
          task_id: childId,
          acceptance_version: 1,
          state: 'in_progress',
          note: '竞态中止',
        },
      },
      { agent: sub, signal: controller.signal },
    )
    controller.abort()
    const abortedRace = asRecord(await pendingAbort)
    expectFailure(abortedRace, 'modeling_task_progress', 'invalid_params', true)
    const events = eventsOf(home, childId)
    const reported = events.filter((event) => event.type === 'progress/reported')
    expect(reported).toHaveLength(1)
    expect(reported[0]).toMatchObject({ note: '重新开启' })
  })

  it('keeps an unavailable provider explicit while create, read, assign and progress still work', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    fixture.installDelegation()
    const root = fixture.registerRoot('root-1')
    const sub = fixture.registerChild('sub-1', 'root-1')
    fixture.startSub('sub-1', 'root-1', 'run-1')
    const { tool } = setupTool(fixture, home, envFor('web', ENABLE))
    const { taskId } = await createRootTask(tool, root)
    const read = await callTask(tool, 'modeling_task_read', { task_id: taskId }, root)
    expectOk(read, 'modeling_task_read')
    const assigned = await callTask(
      tool,
      'modeling_task_assign',
      { task_id: taskId, acceptance_version: 1, assignee: 'sub-1' },
      root,
    )
    expectOk(assigned, 'modeling_task_assign')
    const progress = await callTask(
      tool,
      'modeling_task_progress',
      { task_id: taskId, acceptance_version: 1, state: 'in_progress', note: '仍可推进' },
      sub,
    )
    expectOk(progress, 'modeling_task_progress')

    const beforeEvidence = eventsOf(home, taskId)
    const evidence = await callTask(
      tool,
      'modeling_task_evidence',
      { task_id: taskId, acceptance_version: 1, evidence: evidenceInput('ev-no-provider') },
      root,
    )
    expectFailure(evidence, 'modeling_task_evidence', 'modeling_evidence_missing')
    const complete = await callTask(
      tool,
      'modeling_task_complete',
      { task_id: taskId, acceptance_version: 1, evidence_ids: ['ev-no-provider'] },
      root,
    )
    expectFailure(complete, 'modeling_task_complete', 'modeling_evidence_missing')
    expect(eventsOf(home, taskId)).toEqual(beforeEvidence)
    expect(attemptsOf(eventsOf(home, taskId))).toEqual([])
  })

  it('submits trusted evidence, completes, rejects stale versions and hides provider errors', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    fixture.installDelegation()
    const root = fixture.registerRoot('root-1')
    const state: ProviderState = { archive: new Map(), resources: new Map(), rules: new Map() }
    const { tool } = setupTool(fixture, home, envFor('web', ENABLE), createProvider(state))
    const { taskId } = await createRootTask(tool, root)
    const evidence = evidenceInput('ev-1')
    prepareEvidence(state, taskId, evidence, 1)
    const submitted = await callTask(
      tool,
      'modeling_task_evidence',
      { task_id: taskId, acceptance_version: 1, evidence },
      root,
    )
    const submittedDomain = expectOk(submitted, 'modeling_task_evidence')
    expect(asRecord(submittedDomain).artifacts).toEqual([
      { id: 'ev-1', kind: 'observation', reference: 'obs-ev-1' },
    ])
    const completed = await callTask(
      tool,
      'modeling_task_complete',
      { task_id: taskId, acceptance_version: 1, evidence_ids: ['ev-1'] },
      root,
    )
    expectOk(completed, 'modeling_task_complete')
    expect(asRecord(taskOf(completed).state).done).toBe(true)

    const revised = await callTask(
      tool,
      'modeling_task_revise',
      {
        task_id: taskId,
        acceptance_version: 1,
        requirements: requirements({ goal: '第二版验收' }),
        reason: '需求变更',
        source: '来源原文',
      },
      root,
    )
    expectOk(revised, 'modeling_task_revise')
    expect(taskOf(revised).acceptance_version).toBe(2)
    const beforeStale = eventsOf(home, taskId)
    const staleAttempts: Array<[string, Record<string, unknown>]> = [
      ['modeling_task_assign', { task_id: taskId, acceptance_version: 1, assignee: 'sub-1' }],
      [
        'modeling_task_progress',
        { task_id: taskId, acceptance_version: 1, state: 'in_progress', note: '旧版本' },
      ],
      ['modeling_task_evidence', { task_id: taskId, acceptance_version: 1, evidence }],
      [
        'modeling_task_complete',
        { task_id: taskId, acceptance_version: 1, evidence_ids: ['ev-1'] },
      ],
      ['modeling_task_reopen', { task_id: taskId, acceptance_version: 1, reason: '旧版本重开' }],
      [
        'modeling_task_revise',
        {
          task_id: taskId,
          acceptance_version: 1,
          requirements: requirements(),
          reason: '旧版本修订',
          source: '来源',
        },
      ],
    ]
    for (const [op, args] of staleAttempts) {
      const receipt = await callTask(tool, op, args, root)
      expectFailure(receipt, op, 'modeling_task_stale')
      expect(eventsOf(home, taskId)).toEqual(beforeStale)
    }
    const progressV2 = await callTask(
      tool,
      'modeling_task_progress',
      { task_id: taskId, acceptance_version: 2, state: 'in_progress', note: '新版本推进' },
      root,
    )
    expectOk(progressV2, 'modeling_task_progress')

    const brokenHome = tempHome()
    const broken = createHostFixture('web')
    broken.installDelegation()
    const brokenRoot = broken.registerRoot('root-1')
    const brokenState: ProviderState = {
      archive: new Map(),
      resources: new Map(),
      rules: new Map(),
      throwResource: new Error('SECRET_PROVIDER ' + brokenHome),
    }
    const brokenSetup = setupTool(
      broken,
      brokenHome,
      envFor('web', ENABLE),
      createProvider(brokenState),
    )
    const brokenTask = await createRootTask(brokenSetup.tool, brokenRoot)
    const brokenEvidence = evidenceInput('ev-throw')
    prepareEvidence(brokenState, brokenTask.taskId, brokenEvidence, 1)
    const beforeBroken = eventsOf(brokenHome, brokenTask.taskId)
    const brokenReceipt = await callTask(
      brokenSetup.tool,
      'modeling_task_evidence',
      { task_id: brokenTask.taskId, acceptance_version: 1, evidence: brokenEvidence },
      brokenRoot,
    )
    expectFailure(brokenReceipt, 'modeling_task_evidence', 'modeling_evidence_missing')
    const text = JSON.stringify(brokenReceipt)
    expect(text).not.toContain(brokenHome)
    expect(text).not.toContain('SECRET_PROVIDER')
    expect(text).not.toContain(' at ')
    expect(eventsOf(brokenHome, brokenTask.taskId)).toEqual(beforeBroken)
  })

  it('persists across reopened bindings and isolates concurrent main and sub calls', async () => {
    const home = tempHome()
    const env = envFor('web', ENABLE)
    const first = createHostFixture('web')
    first.installDelegation()
    const root1 = first.registerRoot('root-1')
    const sub1 = first.registerChild('sub-1', 'root-1')
    first.startSub('sub-1', 'root-1', 'run-1')
    const setup1 = setupTool(first, home, env)
    const { taskId } = await createRootTask(setup1.tool, root1)
    const child = await callTask(
      setup1.tool,
      'modeling_task_create',
      { requirements: requirements({ goal: '持久子任务' }), parent_id: taskId },
      root1,
    )
    expectOk(child, 'modeling_task_create')
    const childId = String(taskOf(child).id)
    const assigned = await callTask(
      setup1.tool,
      'modeling_task_assign',
      { task_id: childId, acceptance_version: 1, assignee: 'sub-1' },
      root1,
    )
    expectOk(assigned, 'modeling_task_assign')
    const firstProgress = await callTask(
      setup1.tool,
      'modeling_task_progress',
      { task_id: childId, acceptance_version: 1, state: 'in_progress', note: '首次推进' },
      sub1,
    )
    expectOk(firstProgress, 'modeling_task_progress')
    const countBefore = eventsOf(home, taskId).length
    first.dispose()

    const second = createHostFixture('web')
    second.installDelegation()
    const root2 = second.registerRoot('root-1')
    second.registerChild('sub-1', 'root-1')
    second.startSub('sub-1', 'root-1', 'run-2')
    const setup2 = setupTool(second, home, env)
    const reopened = await callTask(setup2.tool, 'modeling_task_read', { task_id: taskId }, root2)
    expectOk(reopened, 'modeling_task_read')
    expect(taskOf(reopened).id).toBe(taskId)
    expect(eventsOf(home, taskId)).toHaveLength(countBefore)
    const reopenedChild = await callTask(
      setup2.tool,
      'modeling_task_read',
      { task_id: childId },
      root2,
    )
    expectOk(reopenedChild, 'modeling_task_read')
    expect(taskOf(reopenedChild).progress).toMatchObject({ note: '首次推进' })
    expect(ledgerFiles(home)).toHaveLength(1)

    const third = createHostFixture('web')
    third.installDelegation()
    third.registerRoot('root-1')
    const sub3 = third.registerChild('sub-1', 'root-1')
    third.startSub('sub-1', 'root-1', 'run-3')
    const setup3 = setupTool(third, home, env)
    const calls: Array<Promise<Record<string, unknown>>> = []
    for (let index = 0; index < 4; index += 1) {
      calls.push(
        callTask(
          setup2.tool,
          'modeling_task_progress',
          {
            task_id: index % 2 === 0 ? taskId : childId,
            acceptance_version: 1,
            state: 'in_progress',
            note: 'main-' + String(index),
          },
          root2,
        ),
      )
      calls.push(
        callTask(
          setup3.tool,
          'modeling_task_progress',
          {
            task_id: childId,
            acceptance_version: 1,
            state: 'in_progress',
            note: 'sub-' + String(index),
          },
          sub3,
        ),
      )
    }
    const receipts = await Promise.all(calls)
    for (const receipt of receipts) expectOk(receipt, 'modeling_task_progress')
    const events = eventsOf(home, taskId)
    expect(events).toHaveLength(countBefore + 8)
    expect(events.map((event) => event.seq)).toEqual(
      Array.from({ length: events.length }, (_, index) => index),
    )
    const notes = events
      .filter((event) => event.type === 'progress/reported')
      .map((event) => ({
        note: event.note,
        actor: event.actor,
      }))
    for (let index = 0; index < 4; index += 1) {
      expect(notes).toContainEqual({
        note: 'main-' + String(index),
        actor: { id: 'root-1', role: 'main' },
      })
      expect(notes).toContainEqual({
        note: 'sub-' + String(index),
        actor: { id: 'sub-1', role: 'sub' },
      })
    }
    expect(attemptsOf(events)).toEqual([])
  })

  it('renders a second safe task summary block without leaking arbitrary domain, history, secrets or paths', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    fixture.installDelegation()
    const root = fixture.registerRoot('root-1')
    const state: ProviderState = { archive: new Map(), resources: new Map(), rules: new Map() }
    const { tool } = setupTool(fixture, home, envFor('web', ENABLE), createProvider(state))
    const { taskId } = await createRootTask(tool, root, {
      goal: '制作汽车 ' + RAW_PATH + ' ' + SECRET,
      acceptance: '水密闭合',
    })
    const evidence = evidenceInput('ev-1')
    prepareEvidence(state, taskId, evidence, 1)
    const submitted = await callTask(
      tool,
      'modeling_task_evidence',
      { task_id: taskId, acceptance_version: 1, evidence },
      root,
    )
    expectOk(submitted, 'modeling_task_evidence')
    const progress = await callTask(
      tool,
      'modeling_task_progress',
      {
        task_id: taskId,
        acceptance_version: 1,
        state: 'in_progress',
        note: '进度 50% ' + RAW_PATH + ' ' + SECRET,
      },
      root,
    )
    expectOk(progress, 'modeling_task_progress')
    const revised = await callTask(
      tool,
      'modeling_task_revise',
      {
        task_id: taskId,
        acceptance_version: 1,
        requirements: requirements({
          goal: '制作汽车 ' + RAW_PATH + ' ' + SECRET,
          acceptance: '水密闭合',
        }),
        reason: '补充验收',
        source: '来源 ' + RAW_PATH + ' ' + SECRET,
      },
      root,
    )
    expectOk(revised, 'modeling_task_revise')
    const read = await callTask(tool, 'modeling_task_read', { task_id: taskId }, root)
    expectOk(read, 'modeling_task_read')
    const args = { op: 'modeling_task_read', modeling: { task_id: taskId } }
    if (!tool.output) throw new Error('output schema missing')
    const blocks = tool.output.render(args, read)
    expect(Array.isArray(blocks)).toBe(true)
    const list = blocks as Array<{ type: string; text: string }>
    expect(list).toHaveLength(2)
    const first = asRecord(JSON.parse(list[0].text))
    expect(first.version).toBe(1)
    expect(first.ok).toBe(true)
    expect(first.op).toBe('modeling_task_read')
    const second = asRecord(JSON.parse(list[1].text))
    const summary = asRecord(second.task)
    expect(summary.id).toBe(taskId)
    expect(asRecord(summary.state).done).toBe(false)
    expect(asRecord(summary.progress).note).toContain('进度 50%')
    expect(asRecord(summary.acceptance).version).toBe(2)
    expect(asRecord(asRecord(summary.acceptance).requirements).acceptance).toBe('水密闭合')
    expect((summary.evidence as Array<Record<string, unknown>>)[0]).toMatchObject({
      id: 'ev-1',
      reference: 'obs-ev-1',
      fresh: false,
      stale_reasons: ['acceptance-version'],
    })

    const polluted = JSON.parse(JSON.stringify(read)) as Record<string, unknown>
    const pollutedDomain = asRecord(polluted.domain)
    pollutedDomain.private_blob = { secret: 'PRIVATE_RAW_SCENE', raw_scene: 'PRIVATE_SCENE' }
    const pollutedTask = asRecord(pollutedDomain.task)
    pollutedTask.history = [{ type: 'attempt/rejected', reason: 'PRIVATE_HISTORY' }]
    pollutedDomain.events = [{ type: 'secret', value: 'PRIVATE_EVENTS' }]
    const pollutedBlocks = tool.output.render(args, polluted)
    const renderedText = JSON.stringify(pollutedBlocks)
    for (const forbidden of [
      RAW_PATH,
      SECRET,
      home,
      'PRIVATE_RAW_SCENE',
      'PRIVATE_SCENE',
      'PRIVATE_HISTORY',
      'PRIVATE_EVENTS',
    ]) {
      expect(renderedText, forbidden).not.toContain(forbidden)
    }
    expect(renderedText).toContain(taskId)
    expect(renderedText).toContain('制作汽车')
    expect(renderedText).toContain('进度 50%')
    expect(renderedText).toContain('水密闭合')
    expect(renderedText).toContain('ev-1')
    expect(renderedText).toContain('obs-ev-1')
    expect(renderedText).toContain('[path]')
    expect(renderedText).toContain('[secret]')

    const missing = await callTask(tool, 'modeling_task_read', { task_id: 'missing-task' }, root)
    expectFailure(missing, 'modeling_task_read', 'modeling_task_missing')
    const failureBlocks = tool.output.render(args, missing)
    expect(Array.isArray(failureBlocks)).toBe(true)
    expect(failureBlocks as unknown[]).toHaveLength(1)
  })

  it('redacts spaced Windows, POSIX and UNC paths without swallowing secrets or approval text', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    fixture.installDelegation()
    const root = fixture.registerRoot('root-1')
    const { tool } = setupTool(fixture, home, envFor('web', ENABLE))
    const winUser = 'C:\\Users\\Jane Doe\\car\\private.blend'
    const winProgram = 'C:\\Program Files\\Blender Foundation\\Blender 4.2\\scripts'
    const winLong = 'C:\\Users\\New Alpha Test Person\\Car\\body.blend'
    const posix = '/home/jane doe/car/scene.blend'
    const unc = '\\\\fileserver\\Team Share\\Jane Doe\\car\\private.blend'
    const goal =
      'Approved ' + winUser + ' for delivery; ' + winProgram + ' done; ' + winLong + ' ready'
    const note =
      '进度 ' +
      posix +
      ' ' +
      SECRET +
      ' 待复核 ' +
      unc +
      ' 继续; 长/宽 3/4，mm/s，预算/范围后 ' +
      winLong +
      ' 完成; URL https://example.com/a/b?x=1'
    const { taskId } = await createRootTask(tool, root, { goal, acceptance: '水密闭合' })
    const progress = await callTask(
      tool,
      'modeling_task_progress',
      { task_id: taskId, acceptance_version: 1, state: 'in_progress', note },
      root,
    )
    expectOk(progress, 'modeling_task_progress')
    const read = await callTask(tool, 'modeling_task_read', { task_id: taskId }, root)
    expectOk(read, 'modeling_task_read')
    if (!tool.output) throw new Error('output schema missing')
    const blocks = tool.output.render(
      { op: 'modeling_task_read', modeling: { task_id: taskId } },
      read,
    )
    const list = blocks as Array<{ type: string; text: string }>
    expect(list).toHaveLength(2)
    const summary = asRecord(asRecord(JSON.parse(list[1].text)).task)
    expect(asRecord(summary.progress).note).toBe(
      '进度 [path] [secret] 待复核 [path] 继续; 长/宽 3/4，mm/s，预算/范围后 [path] 完成; URL https://example.com/a/b?x=1',
    )
    expect(asRecord(asRecord(summary.acceptance).requirements).goal).toBe(
      'Approved [path] for delivery; [path] done; [path] ready',
    )
    const renderedText = JSON.stringify(blocks)
    for (const forbidden of [
      winUser,
      winProgram,
      winLong,
      posix,
      unc,
      'Jane Doe',
      'Doe\\car',
      'private.blend',
      'Program Files',
      'Blender Foundation',
      'Blender 4.2',
      'New Alpha',
      'Alpha Test',
      'Test Person',
      'Person\\Car',
      'body.blend',
      'jane doe',
      'doe/car',
      'scene.blend',
      'Team Share',
      'share\\Jane',
      'fileserver',
    ]) {
      expect(renderedText, forbidden).not.toContain(forbidden)
    }
    for (const kept of [
      'Approved',
      'for delivery',
      'done',
      'ready',
      '待复核',
      '继续',
      '完成',
      '长/宽 3/4',
      'mm/s',
      '预算/范围后',
      'https://example.com/a/b?x=1',
      '[secret]',
    ]) {
      expect(renderedText, kept).toContain(kept)
    }

    const plainGoal = '普通文本 长/宽 3/4，mm/s，预算/范围，URL https://example.com/a/b?x=1 无路径'
    const plainNote = '普通进展 3/4 mm/s 无路径'
    const plainTask = await createRootTask(tool, root, {
      goal: plainGoal,
      acceptance: '保持原样',
    })
    const plainProgress = await callTask(
      tool,
      'modeling_task_progress',
      { task_id: plainTask.taskId, acceptance_version: 1, state: 'in_progress', note: plainNote },
      root,
    )
    expectOk(plainProgress, 'modeling_task_progress')
    const plainRead = await callTask(
      tool,
      'modeling_task_read',
      { task_id: plainTask.taskId },
      root,
    )
    expectOk(plainRead, 'modeling_task_read')
    const plainBlocks = tool.output.render(
      { op: 'modeling_task_read', modeling: { task_id: plainTask.taskId } },
      plainRead,
    )
    const plainSummary = asRecord(
      asRecord(JSON.parse((plainBlocks as Array<{ text: string }>)[1].text)).task,
    )
    expect(asRecord(plainSummary.progress).note).toBe(plainNote)
    expect(asRecord(asRecord(plainSummary.acceptance).requirements).goal).toBe(plainGoal)
  })

  it('keeps fresh-root rejections and missing reads off disk while preserving existing-ledger audits', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    fixture.installDelegation()
    const root = fixture.registerRoot('root-1')
    const sub = fixture.registerChild('sub-1', 'root-1')
    fixture.startSub('sub-1', 'root-1', 'run-1')
    const { tool } = setupTool(fixture, home, envFor('web', ENABLE))
    const ledgerDir = path.join(home, 'modeling', 'tasks')

    const subCreate = await callTask(
      tool,
      'modeling_task_create',
      { requirements: requirements() },
      sub,
    )
    expectFailure(subCreate, 'modeling_task_create', 'scope_forbidden', true)
    const subRead = await callTask(tool, 'modeling_task_read', { task_id: 'missing-node' }, sub)
    expectFailure(subRead, 'modeling_task_read', 'modeling_task_missing')
    const subProgress = await callTask(
      tool,
      'modeling_task_progress',
      { task_id: 'missing-node', acceptance_version: 1, state: 'in_progress', note: '越权' },
      sub,
    )
    expectFailure(subProgress, 'modeling_task_progress', 'modeling_task_missing')
    const subAssign = await callTask(
      tool,
      'modeling_task_assign',
      { task_id: 'missing-node', acceptance_version: 1, assignee: 'sub-1' },
      sub,
    )
    expectFailure(subAssign, 'modeling_task_assign', 'scope_forbidden', true)
    const subComplete = await callTask(
      tool,
      'modeling_task_complete',
      { task_id: 'missing-node', acceptance_version: 1, evidence_ids: ['ev-x'] },
      sub,
    )
    expectFailure(subComplete, 'modeling_task_complete', 'scope_forbidden', true)
    const mainRead = await callTask(tool, 'modeling_task_read', { task_id: 'missing-node' }, root)
    expectFailure(mainRead, 'modeling_task_read', 'modeling_task_missing')
    const mainProgress = await callTask(
      tool,
      'modeling_task_progress',
      { task_id: 'missing-node', acceptance_version: 1, state: 'in_progress', note: 'missing' },
      root,
    )
    expectFailure(mainProgress, 'modeling_task_progress', 'modeling_task_missing')
    const invalidCreate = await callTask(
      tool,
      'modeling_task_create',
      { requirements: requirements({ goal: '   ' }) },
      root,
    )
    expectFailure(invalidCreate, 'modeling_task_create', 'invalid_params')
    const orphanCreate = await callTask(
      tool,
      'modeling_task_create',
      { requirements: requirements(), parent_id: 'missing-parent' },
      root,
    )
    expectFailure(orphanCreate, 'modeling_task_create', 'modeling_task_missing')
    expect(existsSync(ledgerDir)).toBe(false)
    expect(ledgerFiles(home)).toEqual([])

    const created = await createRootTask(tool, root)
    expect(existsSync(ledgerDir)).toBe(true)
    expect(ledgerFiles(home)).toHaveLength(1)
    const eventsBefore = eventsOf(home, created.taskId)
    const denied = await callTask(tool, 'modeling_task_read', { task_id: created.taskId }, sub)
    expectFailure(denied, 'modeling_task_read', 'scope_forbidden')
    const eventsAfter = eventsOf(home, created.taskId)
    expect(eventsAfter).toHaveLength(eventsBefore.length + 1)
    expect(eventsAfter[eventsAfter.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId: created.taskId,
      attempted: 'read',
      actor: { id: 'sub-1', role: 'sub' },
    })
  })
})
