/**
 * 3.12 会话恢复与进程重启连续性集成夹具。
 *
 * 使用真实 Cordis Context、真实 @deepseek-ai/dsh-tools ToolRegistry、真实 plugin.apply、
 * 真实 SQLite 账本与真实子进程重启，覆盖：新上下文/新进程从同 profile 根账本恢复同一根任务
 * 与未完成节点、旧 done 在资源戳更新后派生 stale、历史与持久事件一致。
 *
 * 本文件是隔离 Host 夹具与离线受控 provider，不是真实 DSH Web / DSH Desktop 机器，
 * 也不替代 3.12 的真实宿主双端证据；真机证据边界见 docs/modeling/tasks-guide.md。
 */
import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolRegistry, type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import * as plugin from '../../../../src/index.js'
import { createFakeContext } from '../../../helpers/fake-context.js'
import { pkgPath } from '../../../helpers/pkg.js'
import type { HostContext } from '../../../../src/host/context.js'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import {
  activeDelegation,
  installNativeDelegation,
} from '../../../../src/host/native-delegation.js'
import { resetDnnHomeCache } from '../../../../src/features/dnn/home.js'
import { operatorSelectors } from '../../../../src/modeling/rollout.js'
import { createTaskInvokerBridge } from '../../../../src/modeling/tasks/invoker-bridge.js'
import { resolveLedgerFile } from '../../../../src/modeling/tasks/ledger-path.js'
import { openLedgerStore } from '../../../../src/modeling/tasks/store.js'
import { deriveLedger } from '../../../../src/modeling/tasks/reducer.js'
import { deriveFreshLedger } from '../../../../src/modeling/tasks/freshness.js'
import type { RecoveryProvider } from '../../../../src/modeling/tasks/rollup.js'
import type {
  DerivedTask,
  EvidenceRecord,
  ResourceKind,
  ResourceStamp,
  TaskEvent,
} from '../../../../src/modeling/tasks/types.js'
import { registerOp } from '../../../../src/tools/op/index.js'
import { freePort } from '../../../helpers/backend.js'

type Profile = 'web' | 'desktop'
type JsonRecord = Record<string, unknown>

interface FixtureAgent {
  id: string
  options: { subagentDepth: number }
  session: { id: string; header: Record<string, unknown> }
}

interface ToolView {
  name: string
  output?: { schema: unknown }
  execute(args: unknown, exec?: unknown): Promise<unknown>
}

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const ENABLE = ['4.1', '4.2', '3.6', '3.7'] as const
const RID1 = '11111111-2222-4333-8444-555555555555'
const SHA = 'a'.repeat(64)
const NOTE = 'continuity-unfinished: progress kept in the authoritative ledger'
const artifactRoot = pkgPath('temp', 'test-artifacts', 'modeling-tasks-session-recovery')
const storeUrl = pathToFileURL(pkgPath('lib', 'modeling', 'tasks', 'store.js')).href
const reducerUrl = pathToFileURL(pkgPath('lib', 'modeling', 'tasks', 'reducer.js')).href
const freshnessUrl = pathToFileURL(pkgPath('lib', 'modeling', 'tasks', 'freshness.js')).href
const homes: string[] = []
const cleanups: Array<() => unknown> = []

const ENV_KEYS = [
  'DSH_HOME',
  'DSH_BLENDER_HOME',
  'DSH_BLENDER_PROFILE_HOME',
  'DSH_BLENDER_PROFILE',
  'DSH_BLENDER_SHARED_HOME',
  'DSH_BLENDER_WORKDIR',
  KEY,
] as const
const BASELINE = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]))
let callSeq = 0

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      await cleanup()
    } catch {
      /* cleanup must not mask the assertion */
    }
  }
  for (const key of ENV_KEYS) {
    const value = BASELINE.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  resetDnnHomeCache()
  for (const home of homes.splice(0)) {
    try {
      rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      /* best-effort temp cleanup */
    }
  }
})

function asRecord(value: unknown): JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected object')
  }
  return value as JsonRecord
}

function tempHome(): string {
  mkdirSync(artifactRoot, { recursive: true })
  const home = mkdtempSync(path.join(artifactRoot, 'home-'))
  homes.push(home)
  return home
}

function configureProfileEnv(home: string, profile: Profile): void {
  delete process.env.DSH_BLENDER_HOME
  delete process.env.DSH_HOME
  process.env.DSH_BLENDER_PROFILE_HOME = home
  process.env.DSH_BLENDER_PROFILE = profile
  process.env.DSH_BLENDER_SHARED_HOME = path.join(home, 's')
  process.env.DSH_BLENDER_WORKDIR = path.join(home, 'w')
  process.env[KEY] = JSON.stringify({ [profile]: { version: ALPHA2, enable: [...ENABLE] } })
  resetDnnHomeCache()
}

function requirements(goal: string): JsonRecord {
  return {
    goal,
    constraints: '保持水密',
    delivery: '可编辑交付',
    acceptance: '水密闭合',
    parameters: '单位毫米',
    budgets: [],
  }
}

function evidenceInput(id: string): JsonRecord {
  return {
    id,
    kind: 'observation',
    reference: 'obs-' + id,
    content_sha256: SHA,
    revision_vector: [{ id: RID1, kind: 'mesh', revision: 1, generation: 0 }],
    rule_version: 'rules-v1',
    coverage: 'complete',
  }
}

function ledgerFiles(home: string): string[] {
  const dir = path.join(home, 'modeling', 'tasks')
  if (!existsSync(dir)) return []
  const out: string[] = []
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      const full = path.join(current, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (name.endsWith('.db')) out.push(full)
    }
  }
  walk(dir)
  return out
}

function readEvents(home: string): TaskEvent[] {
  const files = ledgerFiles(home)
  expect(files).toHaveLength(1)
  const store = openLedgerStore(files[0])
  try {
    return store.read()
  } finally {
    store.close()
  }
}

function sameProjectedState(readTask: JsonRecord, derived: DerivedTask): boolean {
  return (
    asRecord(readTask.state).done === derived.done &&
    asRecord(readTask.state).stale_done === derived.staleDone &&
    JSON.stringify(asRecord(readTask.state).stale_reasons) ===
      JSON.stringify(derived.staleReasons) &&
    readTask.acceptance_version === derived.acceptance.version &&
    (asRecord(readTask.progress ?? {}).note ?? null) === (derived.progress?.note ?? null) &&
    (readTask.evidence as unknown[]).length === derived.evidence.length &&
    JSON.stringify(asRecord(readTask.completion ?? {}).evidence_ids ?? []) ===
      JSON.stringify(derived.completion?.evidenceIds ?? [])
  )
}

async function runChildScript(script: string, args: string[]): Promise<JsonRecord> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.once('error', reject)
    child.once('close', (code, signal) => {
      if (code !== 0) {
        reject(
          new Error(
            'child failed code=' +
              String(code) +
              ' signal=' +
              String(signal) +
              ' ' +
              stderr.slice(0, 1200),
          ),
        )
        return
      }
      const line =
        stdout
          .trim()
          .split('\n')
          .filter((entry) => entry.trim() !== '')
          .pop() ?? ''
      try {
        resolve(asRecord(JSON.parse(line)))
      } catch (error) {
        reject(new Error('child output unreadable: ' + String(error) + ' ' + stdout.slice(-400)))
      }
    })
  })
}

/** Real plugin.apply + real Cordis Context + real ToolRegistry host fixture (per profile). */
async function createPluginHost(profile: Profile) {
  const root = new Context()
  const agents = new Map<string, FixtureAgent>()
  const rootsByAgent = new WeakMap<object, FixtureAgent>()
  const provide = (name: string, value: unknown): void => {
    ;(root as unknown as { provide(name: string, value: unknown): unknown }).provide(name, value)
  }
  const emit = (name: string, event: unknown): void => {
    ;(root as unknown as { emit(name: string, event: unknown): void }).emit(name, event)
  }
  provide('systemPrompt', { tools() {}, section() {} })
  provide('agents', { get: (id: string) => agents.get(id) })
  const spawnProvider = Object.freeze({
    name: 'spawn',
    continuable: true,
    inheritsParentContext: false,
  })
  provide('subagents', {
    rootOf: (agent: FixtureAgent) => rootsByAgent.get(agent) ?? agent,
    getProvider: (name: string) => (name === 'spawn' ? spawnProvider : undefined),
  })
  ;(root as unknown as HostContext).profileContext = { name: profile }
  const toolsFiber = root.plugin(ToolRegistry as never, { mode: 'native' } as never)
  await toolsFiber
  const port = await freePort()
  const pluginFiber = root.plugin(
    {
      name: 'dsh-blender-plugin-session-recovery-fixture',
      inject: plugin.inject,
      apply(ctx: unknown) {
        plugin.apply(ctx as HostContext, { autoStart: false, tui: false, port })
      },
    } as never,
    {} as never,
  )
  await pluginFiber
  let disposed = false
  const fixture = {
    root,
    registerRoot(id: string): FixtureAgent {
      const agent: FixtureAgent = {
        id,
        options: { subagentDepth: 0 },
        session: { id, header: { id, origin: 'main', delegationDepth: 0 } },
      }
      agents.set(id, agent)
      rootsByAgent.set(agent, agent)
      return agent
    },
    registerChild(id: string, rootId: string): FixtureAgent {
      const parent = agents.get(rootId)
      if (!parent) throw new Error('missing root ' + rootId)
      const agent: FixtureAgent = {
        id,
        options: { subagentDepth: 1 },
        session: {
          id,
          header: { id, origin: 'subagent', delegationDepth: 1, parentSession: rootId },
        },
      }
      agents.set(id, agent)
      rootsByAgent.set(agent, parent)
      return agent
    },
    startSub(childId: string, rootId: string, runId = 'run-1'): void {
      emit('subagent/start', {
        id: childId,
        parentSessionId: rootId,
        runId,
        local: true,
        provider: 'spawn',
      })
    },
    call(args: JsonRecord, agent: FixtureAgent): Promise<ToolExecutionResult> {
      callSeq += 1
      return root.tools.execute({
        callId: ('session-recovery-' + String(callSeq)) as never,
        name: 'blender_op',
        arguments: args,
        agent: agent as never,
        signal: new AbortController().signal,
      })
    },
    async dispose(): Promise<void> {
      if (disposed) return
      disposed = true
      await pluginFiber.dispose()
      await toolsFiber.dispose()
    },
  }
  cleanups.push(() => fixture.dispose())
  return fixture
}

function valueOf(result: ToolExecutionResult): JsonRecord {
  if (result.isError) throw new Error('tool failed: ' + result.error.message)
  return asRecord(result.value)
}

function expectOk(value: JsonRecord, op: string): JsonRecord {
  expect(value.version).toBe(1)
  expect(value.ok, op + ' ' + JSON.stringify(value.failure)).toBe(true)
  expect(value.op).toBe(op)
  expect(value.failure).toBeNull()
  return asRecord(value.domain)
}

function expectFailure(value: JsonRecord, op: string, code: string): void {
  expect(value.version).toBe(1)
  expect(value.ok).toBe(false)
  expect(value.op).toBe(op)
  expect(asRecord(value.failure).code).toBe(code)
  expect(asRecord(value.failure).scene_changed).toBe(false)
  expect(asRecord(value.failure).recovery).toBe('rejected_before_write')
}

interface ProviderState {
  archive: Map<string, EvidenceRecord>
  resources: Map<string, ResourceStamp>
  rules: Map<string, string>
}

function createProvider(state: ProviderState): RecoveryProvider {
  return {
    resolveEvidence: (taskId, evidenceId) => state.archive.get(taskId + ':' + evidenceId),
    currentResource: (resourceId) => state.resources.get(resourceId),
    currentRuleVersion: (taskId, kind) => state.rules.get(taskId + ':' + kind),
  }
}

function stateFromEvents(events: readonly TaskEvent[], revision: number): ProviderState {
  const archive = new Map<string, EvidenceRecord>()
  const rules = new Map<string, string>()
  const resources = new Map<string, ResourceStamp>()
  for (const event of events) {
    if (event.type !== 'evidence/submitted') continue
    archive.set(event.taskId + ':' + event.evidence.id, event.evidence)
    rules.set(event.taskId + ':' + event.evidence.kind, event.evidence.ruleVersion)
    for (const stamp of event.evidence.resources) {
      resources.set(stamp.resourceId, { ...stamp, revision })
    }
  }
  return { archive, resources, rules }
}

function prepareEvidence(
  state: ProviderState,
  taskId: string,
  input: JsonRecord,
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

/** Fake host context + real task bridge + controlled trusted provider (done/stale path). */
function createBridgeHost(profile: Profile, provider: RecoveryProvider) {
  const fake = createFakeContext()
  const agents = new Map<string, FixtureAgent>()
  const roots = new WeakMap<object, FixtureAgent>()
  const listeners = new Map<string, Set<(event: unknown) => void>>()
  const emit = (name: string, event: unknown): void => {
    for (const listener of [...(listeners.get(name) ?? [])]) listener(event)
  }
  const on = (name: string, receive: (event: unknown) => void) => {
    const set = listeners.get(name) ?? new Set<(event: unknown) => void>()
    set.add(receive)
    listeners.set(name, set)
    return () => {
      set.delete(receive)
    }
  }
  const effect = (install: () => () => void, label?: string) => fake.ctx.effect(install, label)
  const spawnProvider = Object.freeze({
    name: 'spawn',
    continuable: true,
    inheritsParentContext: false,
  })
  const services = {
    agents: { get: (id: string) => agents.get(id) },
    subagents: {
      rootOf: (agent: FixtureAgent) => roots.get(agent) ?? agent,
      getProvider: (name: string) => (name === 'spawn' ? spawnProvider : undefined),
    },
  }
  Object.assign(fake.ctx, {
    profileContext: { name: profile },
    inject(_deps: string[], attach: (scope: unknown) => void) {
      attach({ ...services, on, effect })
    },
    on,
  })
  const gateway = {
    ensureReady: async () => ({
      ok: false,
      failure: { code: 'gateway_unreachable', root_cause: 'fixture has no gateway', fix: 'none' },
    }),
    endpoint: () => ({ port: 0 }),
  } as unknown as GatewayBinding
  const ctx = fake.ctx as unknown as HostContext
  installNativeDelegation(ctx)
  const home = process.env.DSH_BLENDER_PROFILE_HOME as string
  const env = process.env
  const bridge = createTaskInvokerBridge(ctx, home, operatorSelectors(profile, env), provider)
  expect(bridge).toBeDefined()
  registerOp(ctx, gateway, bridge)
  const tool = fake.tools.find((entry) => entry.name === 'blender_op') as unknown as ToolView
  if (!tool) throw new Error('blender_op was not registered')
  const fixture = {
    ctx,
    tool,
    registerRoot(id: string): FixtureAgent {
      const agent: FixtureAgent = {
        id,
        options: { subagentDepth: 0 },
        session: { id, header: { id, origin: 'main', delegationDepth: 0 } },
      }
      agents.set(id, agent)
      roots.set(agent, agent)
      return agent
    },
    registerChild(id: string, rootId: string): FixtureAgent {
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
    startSub(childId: string, rootId: string, runId = 'run-1'): void {
      emit('subagent/start', {
        id: childId,
        parentSessionId: rootId,
        runId,
        local: true,
        provider: 'spawn',
      })
    },
    async call(op: string, modeling: JsonRecord, agent: FixtureAgent): Promise<JsonRecord> {
      callSeq += 1
      const raw = await tool.execute(
        { op, modeling },
        { agent, signal: new AbortController().signal, callId: 'bridge-' + String(callSeq) },
      )
      return asRecord(raw)
    },
    dispose(): void {
      fake.dispose()
    },
  }
  cleanups.push(() => fixture.dispose())
  return fixture
}

function readChildScript(mode: 'plain' | 'fresh', _payload: string): string {
  return [
    "import { writeSync } from 'node:fs'",
    'const { openLedgerStore } = await import(' + JSON.stringify(storeUrl) + ')',
    'const { deriveLedger } = await import(' + JSON.stringify(reducerUrl) + ')',
    'const { deriveFreshLedger } = await import(' + JSON.stringify(freshnessUrl) + ')',
    'const store = openLedgerStore(process.argv[2])',
    'const events = store.read()',
    'store.close()',
    'const payload = JSON.parse(process.argv[3])',
    mode === 'plain'
      ? 'const derived = deriveLedger(events)'
      : [
          'const archive = new Map(Object.entries(payload.archive))',
          'const rules = new Map(Object.entries(payload.rules))',
          'const resources = new Map(Object.entries(payload.resources))',
          'const provider = {',
          '  resolveEvidence: (taskId, evidenceId) => archive.get(taskId + ":" + evidenceId),',
          '  currentResource: (resourceId) => resources.get(resourceId),',
          '  currentRuleVersion: (taskId, kind) => rules.get(taskId + ":" + kind),',
          '}',
          'const derived = deriveFreshLedger(events, provider)',
        ].join('\n'),
    'const project = (id) => {',
    '  const task = derived.tasks[id]',
    '  return task ? { done: task.done, staleDone: task.staleDone, staleReasons: task.staleReasons, progressNote: task.progress ? task.progress.note : null, evidenceCount: task.evidence.length, completionEvidenceIds: task.completion ? task.completion.evidenceIds : [] } : null',
    '}',
    'const tasks = Object.fromEntries(payload.ids.map((id) => [id, project(id)]))',
    'writeSync(1, JSON.stringify({ eventCount: events.length, tasks }) + "\\n")',
  ].join('\n')
}

describe('3.12 modeling task ledger continuity across context handoff and process restart', () => {
  it.each(['web', 'desktop'] as const)(
    'resumes the same profile/root ledger in a new process and recovers the same root, unfinished node and history (%s)',
    async (profile) => {
      const home = tempHome()
      configureProfileEnv(home, profile)
      const rootId = 'root-session-1'

      const hostA = await createPluginHost(profile)
      const mainA = hostA.registerRoot(rootId)
      const subA = hostA.registerChild('sub-1', rootId)
      hostA.startSub('sub-1', rootId)
      expect(activeDelegation(subA)).toBeDefined()

      const rootCreated = expectOk(
        valueOf(
          await hostA.call(
            {
              action: 'plan',
              op: 'modeling_task_create',
              modeling: { requirements: requirements('总任务：整车') },
            },
            mainA,
          ),
        ),
        'modeling_task_create',
      )
      const rootTaskId = String(asRecord(rootCreated.task).id)
      const childCreated = expectOk(
        valueOf(
          await hostA.call(
            {
              action: 'plan',
              op: 'modeling_task_create',
              modeling: {
                requirements: requirements('子任务：车壳'),
                parent_id: rootTaskId,
                mandatory: true,
              },
            },
            mainA,
          ),
        ),
        'modeling_task_create',
      )
      const childTaskId = String(asRecord(childCreated.task).id)
      expectOk(
        valueOf(
          await hostA.call(
            {
              action: 'plan',
              op: 'modeling_task_assign',
              modeling: { task_id: childTaskId, acceptance_version: 1, assignee: 'sub-1' },
            },
            mainA,
          ),
        ),
        'modeling_task_assign',
      )
      expectOk(
        valueOf(
          await hostA.call(
            {
              action: 'plan',
              op: 'modeling_task_progress',
              modeling: {
                task_id: childTaskId,
                acceptance_version: 1,
                state: 'in_progress',
                note: NOTE,
              },
            },
            subA,
          ),
        ),
        'modeling_task_progress',
      )
      await hostA.dispose()

      const expectedFile = resolveLedgerFile(home, profile, rootId)
      expect(ledgerFiles(home)).toEqual([expectedFile])
      const persisted = readEvents(home)
      const derivedBefore = deriveLedger(persisted)
      expect(derivedBefore.tasks[rootTaskId]).toMatchObject({
        done: false,
        staleDone: false,
        parentId: null,
      })
      expect(derivedBefore.tasks[childTaskId]).toMatchObject({
        done: false,
        staleDone: false,
        parentId: rootTaskId,
        rootId: rootTaskId,
        progress: { note: NOTE, actor: { id: 'sub-1', role: 'sub' } },
      })
      expect(derivedBefore.tasks[rootTaskId].unmetChildren).toEqual([childTaskId])

      const script = path.join(home, 'read-ledger.mjs')
      writeFileSync(
        script,
        readChildScript('plain', JSON.stringify({ ids: [rootTaskId, childTaskId] })),
        'utf8',
      )
      const childResult = await runChildScript(script, [
        expectedFile,
        JSON.stringify({ ids: [rootTaskId, childTaskId] }),
      ])
      const childTasks = asRecord(childResult.tasks)
      expect(childResult.eventCount).toBe(persisted.length)
      expect(childTasks[rootTaskId]).toMatchObject({
        done: false,
        staleDone: false,
        progressNote: null,
        evidenceCount: 0,
        completionEvidenceIds: [],
      })
      expect(childTasks[childTaskId]).toMatchObject({
        done: false,
        staleDone: false,
        progressNote: NOTE,
        evidenceCount: 0,
        completionEvidenceIds: [],
      })

      // New host/plugin instance with the resumed session identity (new process context).
      const hostB = await createPluginHost(profile)
      const mainB = hostB.registerRoot(rootId)
      const rootRead = expectOk(
        valueOf(
          await hostB.call(
            { action: 'plan', op: 'modeling_task_read', modeling: { task_id: rootTaskId } },
            mainB,
          ),
        ),
        'modeling_task_read',
      )
      const childRead = expectOk(
        valueOf(
          await hostB.call(
            { action: 'plan', op: 'modeling_task_read', modeling: { task_id: childTaskId } },
            mainB,
          ),
        ),
        'modeling_task_read',
      )
      const rootTask = asRecord(rootRead.task)
      const childTask = asRecord(childRead.task)
      expect(rootTask.id).toBe(rootTaskId)
      expect(rootTask.root_id).toBe(rootTaskId)
      expect(rootTask.parent_id).toBeNull()
      expect(asRecord(rootTask.state).unmet_children).toEqual([childTaskId])
      expect(childTask.id).toBe(childTaskId)
      expect(childTask.parent_id).toBe(rootTaskId)
      expect(childTask.root_id).toBe(rootTaskId)
      expect(asRecord(childTask.progress).note).toBe(NOTE)
      expect(asRecord(childTask.state).done).toBe(false)
      expect(asRecord(childTask.state).stale_done).toBe(false)
      expect(sameProjectedState(rootTask, derivedBefore.tasks[rootTaskId])).toBe(true)
      expect(sameProjectedState(childTask, derivedBefore.tasks[childTaskId])).toBe(true)
      expect(ledgerFiles(home)).toEqual([expectedFile])
      await hostB.dispose()
    },
    30000,
  )

  it.each(['web', 'desktop'] as const)(
    'derives old done as stale after a resource stamp update and keeps the history across a new process (%s)',
    async (profile) => {
      const home = tempHome()
      configureProfileEnv(home, profile)
      const rootId = 'root-1'
      const state: ProviderState = { archive: new Map(), resources: new Map(), rules: new Map() }
      const provider = createProvider(state)
      const hostA = createBridgeHost(profile, provider)
      const mainA = hostA.registerRoot(rootId)
      const subA = hostA.registerChild('sub-1', rootId)
      hostA.startSub('sub-1', rootId)

      const rootCreated = expectOk(
        await hostA.call(
          'modeling_task_create',
          { requirements: requirements('总任务：整车') },
          mainA,
        ),
        'modeling_task_create',
      )
      const rootTaskId = String(asRecord(rootCreated.task).id)
      const childCreated = expectOk(
        await hostA.call(
          'modeling_task_create',
          { requirements: requirements('子任务：车壳'), parent_id: rootTaskId, mandatory: true },
          mainA,
        ),
        'modeling_task_create',
      )
      const childTaskId = String(asRecord(childCreated.task).id)
      expectOk(
        await hostA.call(
          'modeling_task_assign',
          { task_id: childTaskId, acceptance_version: 1, assignee: 'sub-1' },
          mainA,
        ),
        'modeling_task_assign',
      )
      expectOk(
        await hostA.call(
          'modeling_task_progress',
          { task_id: childTaskId, acceptance_version: 1, state: 'in_progress', note: NOTE },
          subA,
        ),
        'modeling_task_progress',
      )

      const childEvidence = evidenceInput('ev-child-1')
      prepareEvidence(state, childTaskId, childEvidence)
      expectOk(
        await hostA.call(
          'modeling_task_evidence',
          { task_id: childTaskId, acceptance_version: 1, evidence: childEvidence },
          subA,
        ),
        'modeling_task_evidence',
      )
      expectOk(
        await hostA.call(
          'modeling_task_complete',
          { task_id: childTaskId, acceptance_version: 1, evidence_ids: ['ev-child-1'] },
          mainA,
        ),
        'modeling_task_complete',
      )
      const rootEvidence = evidenceInput('ev-root-1')
      prepareEvidence(state, rootTaskId, rootEvidence)
      expectOk(
        await hostA.call(
          'modeling_task_evidence',
          { task_id: rootTaskId, acceptance_version: 1, evidence: rootEvidence },
          mainA,
        ),
        'modeling_task_evidence',
      )
      expectOk(
        await hostA.call(
          'modeling_task_complete',
          { task_id: rootTaskId, acceptance_version: 1, evidence_ids: ['ev-root-1'] },
          mainA,
        ),
        'modeling_task_complete',
      )

      // Resource stamp advances r1 -> r2 after completion.
      state.resources.set(RID1, {
        resourceId: RID1,
        revision: 2,
        kind: 'mesh',
        generation: 0,
      })
      const childAfter = expectOk(
        await hostA.call('modeling_task_read', { task_id: childTaskId }, mainA),
        'modeling_task_read',
      )
      const rootAfter = expectOk(
        await hostA.call('modeling_task_read', { task_id: rootTaskId }, mainA),
        'modeling_task_read',
      )
      expect(asRecord(asRecord(childAfter.task).state)).toMatchObject({
        done: false,
        stale_done: true,
      })
      expect(asRecord(asRecord(childAfter.task).state).stale_reasons).toContain('resource-revision')
      expect(asRecord(asRecord(rootAfter.task).state)).toMatchObject({
        done: false,
        stale_done: true,
      })
      expect(asRecord(asRecord(rootAfter.task).state).stale_reasons).toContain('resource-revision')
      const refused = await hostA.call(
        'modeling_task_complete',
        { task_id: rootTaskId, acceptance_version: 1, evidence_ids: ['ev-root-1'] },
        mainA,
      )
      expectFailure(refused, 'modeling_task_complete', 'modeling_task_blocked')

      const persisted = readEvents(home)
      const ledgerFile = resolveLedgerFile(home, profile, rootId)
      expect(ledgerFiles(home)).toEqual([ledgerFile])
      const rebuilt = stateFromEvents(persisted, 2)
      const derivedFresh = deriveFreshLedger(persisted, createProvider(rebuilt))
      expect(derivedFresh.tasks[childTaskId]).toMatchObject({ done: false, staleDone: true })
      expect(derivedFresh.tasks[rootTaskId]).toMatchObject({ done: false, staleDone: true })
      expect(derivedFresh.tasks[childTaskId].staleReasons).toContain('resource-revision')
      expect(derivedFresh.tasks[rootTaskId].staleReasons).toContain('resource-revision')
      expect(derivedFresh.tasks[childTaskId].progress).toMatchObject({ note: NOTE })
      expect(derivedFresh.tasks[rootTaskId].evidence).toHaveLength(1)
      expect(derivedFresh.tasks[childTaskId].evidence).toHaveLength(1)
      await hostA.dispose()

      // Real separate process re-opens the persisted ledger with the updated trusted stamp.
      const payload = {
        ids: [rootTaskId, childTaskId],
        archive: Object.fromEntries(rebuilt.archive),
        rules: Object.fromEntries(rebuilt.rules),
        resources: Object.fromEntries(rebuilt.resources),
      }
      const script = path.join(home, 'read-fresh.mjs')
      writeFileSync(script, readChildScript('fresh', JSON.stringify(payload)), 'utf8')
      const childResult = await runChildScript(script, [ledgerFile, JSON.stringify(payload)])
      expect(childResult.eventCount).toBe(persisted.length)
      expect(asRecord(asRecord(childResult.tasks)[childTaskId])).toMatchObject({
        done: false,
        staleDone: true,
        progressNote: NOTE,
        evidenceCount: 1,
        completionEvidenceIds: ['ev-child-1'],
      })
      expect(asRecord(asRecord(childResult.tasks)[rootTaskId])).toMatchObject({
        done: false,
        staleDone: true,
        evidenceCount: 1,
        completionEvidenceIds: ['ev-root-1'],
      })

      // New host bridge/plugin instance on the same profile/root reads the same stale state.
      const hostB = createBridgeHost(profile, createProvider(rebuilt))
      const mainB = hostB.registerRoot(rootId)
      const childRestart = expectOk(
        await hostB.call('modeling_task_read', { task_id: childTaskId }, mainB),
        'modeling_task_read',
      )
      const rootRestart = expectOk(
        await hostB.call('modeling_task_read', { task_id: rootTaskId }, mainB),
        'modeling_task_read',
      )
      expect(sameProjectedState(asRecord(childRestart.task), derivedFresh.tasks[childTaskId])).toBe(
        true,
      )
      expect(sameProjectedState(asRecord(rootRestart.task), derivedFresh.tasks[rootTaskId])).toBe(
        true,
      )
      expect(asRecord(asRecord(childRestart.task).state).stale_reasons).toContain(
        'resource-revision',
      )
      expect(ledgerFiles(home)).toEqual([ledgerFile])
      hostB.dispose()
    },
    30000,
  )
})
