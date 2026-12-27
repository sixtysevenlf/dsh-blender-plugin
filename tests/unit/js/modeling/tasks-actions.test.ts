import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { registerTaskActions } from '../../../../src/modeling/operators/descriptors.js'
import { createOperatorInvoker } from '../../../../src/modeling/operators/invoker.js'
import { createOperatorRegistry } from '../../../../src/modeling/operators/registry.js'
import type {
  OperatorCaller,
  OperatorInvoker,
  OperatorReceipt,
  OperatorRegistry,
} from '../../../../src/modeling/operators/types.js'
import { operatorSelectors, type OperatorSelectors } from '../../../../src/modeling/rollout.js'
import type { TaskActionSession, WithTaskSession } from '../../../../src/modeling/tasks/actions.js'
import { createEvidenceLedger } from '../../../../src/modeling/tasks/evidence.js'
import type { RecoveryProvider, RecoveryProof } from '../../../../src/modeling/tasks/rollup.js'
import type { LedgerCaller } from '../../../../src/modeling/tasks/service.js'
import { openLedgerStore, type LedgerStore } from '../../../../src/modeling/tasks/store.js'
import type {
  EvidenceRecord,
  ResourceKind,
  ResourceStamp,
  TaskRequirements,
} from '../../../../src/modeling/tasks/types.js'

const ALPHA2 = '0.4.0-alpha.2'
const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const TASK_ENABLE = ['4.1', '4.2', '3.6']
const HOST_OPS = [
  'modeling_task_read',
  'modeling_task_create',
  'modeling_task_assign',
  'modeling_task_progress',
  'modeling_task_evidence',
  'modeling_task_complete',
  'modeling_task_reopen',
  'modeling_task_revise',
]
const MAIN: OperatorCaller = { id: 'main-1', role: 'main' }
const SUB: OperatorCaller = { id: 'sub-1', role: 'sub' }
const OTHER_MAIN: OperatorCaller = { id: 'main-2', role: 'main' }
const RID = (n: number): string => n.toString(16).padStart(8, '0') + '-0000-4000-8000-000000000000'
const SHA = 'a'.repeat(64)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

interface RevisionRef {
  id: string
  kind: ResourceKind
  revision: number
  generation: number
}

interface EvidenceInput {
  id: string
  kind: 'observation' | 'artifact' | 'receipt' | 'image'
  reference: string
  content_sha256: string
  revision_vector: RevisionRef[]
  rule_version: string
  coverage: 'complete' | 'partial' | 'unavailable'
}

interface ProjectedTask {
  id: string
  parent_id: string | null
  root_id: string | null
  order: number
  title: string
  required: boolean
  acceptance_version: number
  requirements: TaskRequirements | null
  acceptance: {
    version: number
    criteria: string[]
    source: string
    reason: string
    parent_version: number | null
    requirements?: TaskRequirements
    source_text?: string
  }
  state: {
    done: boolean
    stale_done: boolean
    stale_reasons: string[]
    blocked: boolean
    needs_recovery: boolean
    unmet_children: string[]
  }
  assignee: { id: string; role: string } | null
  progress: {
    note: string
    percent: number | null
    at: number
    actor: { id: string; role: string }
  } | null
  completion: {
    acceptance_version: number
    evidence_ids: string[]
    at: number
    actor: { id: string; role: string }
  } | null
  evidence: Array<{
    id: string
    kind: string
    reference: string
    content_sha256: string | null
    revision_vector: Array<{
      id: string
      kind?: string
      revision: number
      generation?: number
    }>
    rule_version: string
    acceptance_version: number
    coverage: string | null
    fresh: boolean
    stale_reasons: string[]
  }>
}

interface ProviderState {
  archive: Map<string, EvidenceRecord>
  resources: Map<string, ResourceStamp>
  rules: Map<string, string>
  verifiedRecovery?: (taskId: string, failureEventId: string) => RecoveryProof | undefined
  throwResource?: Error
}

interface HarnessOptions {
  profile?: 'web' | 'desktop'
  enable?: string[] | null
  env?: NodeJSEnv
  version?: string
  provider?: RecoveryProvider
  sessionCaller?: (caller: OperatorCaller) => LedgerCaller
  withSessionError?: Error
  canAssign?: (id: string) => boolean
}

type NodeJSEnv = NodeJS.ProcessEnv

interface Harness {
  store: LedgerStore
  file: string
  state: ProviderState
  provider: RecoveryProvider
  env: NodeJS.ProcessEnv
  registry: OperatorRegistry
  invoker: OperatorInvoker
  withSessionCalls: OperatorCaller[]
  canAssignCalls: string[]
}

const roots: string[] = []
const stores: LedgerStore[] = []

afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.close()
    } catch {
      /* 已关闭 */
    }
  }
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected record')
  }
  return value as Record<string, unknown>
}

function envFor(profile: 'web' | 'desktop', enable: string[], version = ALPHA2): NodeJS.ProcessEnv {
  return { [KEY]: JSON.stringify({ [profile]: { version, enable } }) }
}

function cloneEvidence(record: EvidenceRecord): EvidenceRecord {
  return {
    ...record,
    resources: record.resources.map((stamp) => ({ ...stamp })),
  }
}

function createProvider(state: ProviderState): RecoveryProvider {
  return {
    resolveEvidence: (taskId, evidenceId) => {
      const found = state.archive.get(taskId + ':' + evidenceId)
      return found ? cloneEvidence(found) : undefined
    },
    currentResource: (resourceId) => {
      if (state.throwResource) throw state.throwResource
      const found = state.resources.get(resourceId)
      return found ? { ...found } : undefined
    },
    currentRuleVersion: (taskId, kind) => state.rules.get(taskId + ':' + kind),
    verifiedRecovery: (taskId, failureEventId) =>
      state.verifiedRecovery ? state.verifiedRecovery(taskId, failureEventId) : undefined,
  }
}

function defaultLedgerCaller(caller: OperatorCaller): LedgerCaller {
  if (caller.role === 'main') return { id: caller.id, role: 'main' }
  return { id: caller.id, role: 'sub', parentId: 'main-1' }
}

function createHarness(options: HarnessOptions = {}): Harness {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-tasks-actions-'))
  roots.push(dir)
  const file = path.join(dir, 'ledger.db')
  const store = openLedgerStore(file)
  stores.push(store)
  const state: ProviderState = { archive: new Map(), resources: new Map(), rules: new Map() }
  const provider = options.provider ?? createProvider(state)
  const profile = options.profile ?? 'web'
  const env =
    options.env ??
    (options.enable === null
      ? {}
      : envFor(profile, options.enable ?? TASK_ENABLE, options.version ?? ALPHA2))
  const selectors: OperatorSelectors = operatorSelectors(profile, env)
  const withSessionCalls: OperatorCaller[] = []
  const canAssignCalls: string[] = []
  const decideAssign = options.canAssign ?? ((id: string) => id === 'sub-1')
  const canAssign = (id: string): boolean => {
    canAssignCalls.push(id)
    return decideAssign(id)
  }
  const withSession: WithTaskSession = (caller, run) => {
    withSessionCalls.push(caller)
    if (options.withSessionError) throw options.withSessionError
    const ledgerCaller = options.sessionCaller
      ? options.sessionCaller(caller)
      : defaultLedgerCaller(caller)
    const session: TaskActionSession = { store, caller: ledgerCaller, provider, canAssign }
    return run(session)
  }
  const registry = createOperatorRegistry()
  registerTaskActions(registry, selectors, withSession)
  const invoker = createOperatorInvoker(registry)
  return {
    store,
    file,
    state,
    provider,
    env,
    registry,
    invoker,
    withSessionCalls,
    canAssignCalls,
  }
}

function invoke(
  h: Harness,
  op: string,
  args: unknown,
  caller: OperatorCaller = MAIN,
): Promise<OperatorReceipt> {
  return h.invoker.invoke(op, args, { caller })
}

function makeRequirements(overrides: Partial<TaskRequirements> = {}): TaskRequirements {
  return {
    goal: '制作硬表面汽车外壳',
    constraints: '保持水密，不使用布尔后残留',
    delivery: '可编辑 live 倒角与可交付评估',
    acceptance: '水密闭合且预算内',
    parameters: '单位毫米，右侧驾驶',
    budgets: [
      {
        kind: 'hard',
        metric: 'triangles',
        unit: 'count',
        scope: 'wheel',
        limit: 0,
        source: 'user hard cap',
      },
      {
        kind: 'planned',
        metric: 'triangles',
        unit: 'count',
        scope: 'body',
        limit: 250000,
        source: 'planning estimate',
      },
    ],
    ...overrides,
  }
}

function makeEvidenceInput(
  id: string,
  revisionVector: RevisionRef[],
  overrides: Partial<EvidenceInput> = {},
): EvidenceInput {
  return {
    id,
    kind: 'observation',
    reference: 'obs-' + id,
    content_sha256: SHA,
    revision_vector: revisionVector,
    rule_version: 'rules-v1',
    coverage: 'complete',
    ...overrides,
  }
}

function toEvidenceRecord(input: EvidenceInput, acceptanceVersion: number): EvidenceRecord {
  return {
    id: input.id,
    kind: input.kind,
    ref: input.reference,
    digest: input.content_sha256,
    resources: input.revision_vector.map((stamp) => ({
      resourceId: stamp.id,
      revision: stamp.revision,
      kind: stamp.kind,
      generation: stamp.generation,
    })),
    ruleVersion: input.rule_version,
    acceptanceVersion,
    coverage: input.coverage,
  }
}

function archiveEvidence(
  h: Harness,
  taskId: string,
  input: EvidenceInput,
  acceptanceVersion = 1,
): void {
  h.state.archive.set(taskId + ':' + input.id, toEvidenceRecord(input, acceptanceVersion))
}

function prepareResource(
  h: Harness,
  resourceId: string,
  revision: number,
  kind: ResourceKind = 'mesh',
  generation = 0,
): ResourceStamp {
  const stamp: ResourceStamp = { resourceId, revision, kind, generation }
  h.state.resources.set(resourceId, stamp)
  return stamp
}

function taskOf(receipt: OperatorReceipt): ProjectedTask {
  const domain = asRecord(receipt.domain)
  return asRecord(domain.task) as unknown as ProjectedTask
}

function expectOk(receipt: OperatorReceipt, op: string): void {
  expect(receipt.version).toBe(1)
  expect(receipt.ok).toBe(true)
  expect(receipt.op).toBe(op)
  expect(receipt.failure).toBeNull()
  expect(receipt.persistence).toBeNull()
  expect(receipt.summary.ok).toBe(true)
  expect(receipt.summary.op).toBe(op)
  expect(receipt.summary.failure).toBeNull()
}

function expectFailure(
  receipt: OperatorReceipt,
  op: string,
  code: string,
  domainNull = false,
): void {
  expect(receipt.version).toBe(1)
  expect(receipt.ok).toBe(false)
  expect(receipt.op).toBe(op)
  expect(receipt.persistence).toBeNull()
  expect(receipt.failure).toEqual({
    code,
    scene_changed: false,
    recovery: 'rejected_before_write',
  })
  expect(receipt.targets).toEqual([])
  expect(receipt.affected).toEqual([])
  expect(receipt.summary.ok).toBe(false)
  expect(receipt.summary.failure).toEqual(receipt.failure)
  if (domainNull) expect(receipt.domain).toBeNull()
}

function expectNoLeak(receipt: OperatorReceipt, h: Harness, secrets: string[] = []): void {
  const text = JSON.stringify(receipt)
  expect(text).not.toContain(h.file)
  expect(text).not.toContain(path.dirname(h.file))
  for (const secret of secrets) expect(text).not.toContain(secret)
}

function expectConsistent(h: Harness, receipt: OperatorReceipt, taskId: string): void {
  const task = taskOf(receipt)
  expect(task.id).toBe(taskId)
  const fresh = createEvidenceLedger(h.store, h.provider).read().tasks[taskId]
  expect(fresh).toBeDefined()
  expect(task.acceptance_version).toBe(fresh.acceptance.version)
  expect(task.requirements).toEqual(fresh.acceptance.requirements ?? null)
  expect(task.state.done).toBe(fresh.done)
  expect(task.state.stale_done).toBe(fresh.staleDone)
  expect(task.state.stale_reasons).toEqual(fresh.staleReasons)
  expect(task.state.blocked).toBe(fresh.blocked)
  expect(task.state.needs_recovery).toBe(fresh.needsRecovery)
  expect(task.state.unmet_children).toEqual(fresh.unmetChildren)
  expect(task.assignee).toEqual(
    fresh.assignee ? { id: fresh.assignee.id, role: fresh.assignee.role } : null,
  )
  expect(task.progress).toEqual(
    fresh.progress
      ? {
          note: fresh.progress.note,
          percent: fresh.progress.percent,
          at: fresh.progress.at,
          actor: { id: fresh.progress.actor.id, role: fresh.progress.actor.role },
        }
      : null,
  )
  expect(task.completion).toEqual(
    fresh.completion
      ? {
          acceptance_version: fresh.completion.acceptanceVersion,
          evidence_ids: fresh.completion.evidenceIds,
          at: fresh.completion.at,
          actor: { id: fresh.completion.actor.id, role: fresh.completion.actor.role },
        }
      : null,
  )
  expect(task.evidence.map((entry) => [entry.id, entry.fresh, entry.stale_reasons])).toEqual(
    fresh.evidence.map((entry) => [entry.id, entry.fresh, entry.staleReasons]),
  )
  expect(task.evidence.map((entry) => entry.revision_vector)).toEqual(
    fresh.evidence.map((entry) =>
      entry.resources.map((stamp) => ({
        id: stamp.resourceId,
        revision: stamp.revision,
        ...(stamp.kind !== undefined ? { kind: stamp.kind } : {}),
        ...(stamp.generation !== undefined ? { generation: stamp.generation } : {}),
      })),
    ),
  )
}

async function createTask(
  h: Harness,
  overrides: Partial<TaskRequirements> = {},
  extra: { parent_id?: string; mandatory?: boolean } = {},
  caller: OperatorCaller = MAIN,
): Promise<{ receipt: OperatorReceipt; taskId: string; task: ProjectedTask }> {
  const args: Record<string, unknown> = { requirements: makeRequirements(overrides), ...extra }
  const receipt = await invoke(h, 'modeling_task_create', args, caller)
  expectOk(receipt, 'modeling_task_create')
  const task = taskOf(receipt)
  expect(task.id).toMatch(UUID)
  return { receipt, taskId: task.id, task }
}

describe('任务账本控制动作', () => {
  it('按生成描述注册全部八项并在无 Blender 会话时可用，Web 与 Desktop 开关独立', async () => {
    const enabled = createHarness({ profile: 'web' })
    expect(enabled.registry.discover({ owner: 'H', tier: 'host-local' }).map((e) => e.op)).toEqual(
      HOST_OPS,
    )
    expect(enabled.registry.discover({ owner: 'P' })).toEqual([])
    expect(enabled.withSessionCalls).toEqual([])

    const created = await createTask(enabled, { goal: '独立根任务' })
    expect(enabled.withSessionCalls).toEqual([MAIN])
    expect(created.receipt.targets).toEqual([{ task_id: created.taskId, acceptance_version: 1 }])
    expect(created.receipt.affected).toEqual([{ task_id: created.taskId, acceptance_version: 1 }])
    expect(created.receipt.persistence).toBeNull()
    expect(created.task.parent_id).toBeNull()
    expect(created.task.required).toBe(true)
    expect(created.task.order).toBe(0)
    expect(created.task.acceptance_version).toBe(1)
    expect(created.task.acceptance.source).toBe('main-decision')
    const createdRequirements = makeRequirements({ goal: '独立根任务' })
    expect(created.task.acceptance.criteria).toEqual([createdRequirements.acceptance])
    expect(created.task.requirements).toEqual(createdRequirements)
    expectConsistent(enabled, created.receipt, created.taskId)
    expectNoLeak(created.receipt, enabled)

    const sharedEnv = envFor('web', TASK_ENABLE)
    const webOn = createHarness({ profile: 'web', env: sharedEnv })
    const desktopOff = createHarness({ profile: 'desktop', env: sharedEnv })
    expect(webOn.registry.discover()).toHaveLength(HOST_OPS.length)
    expect(desktopOff.registry.discover()).toEqual([])
    const unsupported = await invoke(desktopOff, 'modeling_task_read', {
      task_id: created.taskId,
    })
    expect(unsupported.ok).toBe(false)
    expect(unsupported.failure?.code).toBe('unsupported')
    expect(unsupported.domain).toBeNull()
    expect(desktopOff.withSessionCalls).toEqual([])

    const missingSlice = createHarness({ profile: 'web', enable: ['4.1', '4.2'] })
    expect(missingSlice.registry.discover()).toEqual([])
    const missingOther = createHarness({ profile: 'web', enable: ['3.6'] })
    expect(missingOther.registry.discover()).toEqual([])
    const wrongVersion = createHarness({
      profile: 'web',
      enable: TASK_ENABLE,
      version: '0.4.0-alpha.20',
    })
    expect(wrongVersion.registry.discover()).toEqual([])
  })

  it('关闭时不注册也不调用 withSession，运行期关闭拒绝且不打开账本库', async () => {
    const offThrowing = createHarness({
      profile: 'web',
      enable: [],
      withSessionError: new Error('must not bind'),
    })
    expect(offThrowing.registry.discover()).toEqual([])
    expect(offThrowing.withSessionCalls).toEqual([])

    const live = createHarness({ profile: 'web' })
    expect(live.registry.discover()).toHaveLength(HOST_OPS.length)
    expect(live.withSessionCalls).toEqual([])
    live.env[KEY] = JSON.stringify({ web: { version: ALPHA2, enable: [] } })
    const denied = await invoke(live, 'modeling_task_read', { task_id: 'missing' })
    expectFailure(denied, 'modeling_task_read', 'invalid_params')
    expect(live.withSessionCalls).toEqual([])
    expect(live.store.read()).toEqual([])

    live.env[KEY] = JSON.stringify({ web: { version: ALPHA2, enable: TASK_ENABLE } })
    const created = await createTask(live)
    expect(live.withSessionCalls).toEqual([MAIN])
    expect(created.task.acceptance_version).toBe(1)
  })

  it('创建/读取/改派/进度与阻塞走真实服务，权限拒绝保留审计且 sub 仅见分配节点', async () => {
    const h = createHarness({ profile: 'web' })
    const rootReq = makeRequirements()
    const root = await createTask(h, rootReq)
    expect(root.task.title).toBe(rootReq.goal)
    expect(root.task.requirements).toEqual(rootReq)
    expect(root.task.required).toBe(true)
    expect(root.task.order).toBe(0)

    const secondRoot = await createTask(h, { goal: '第二个根' }, { mandatory: false })
    expect(secondRoot.task.required).toBe(false)
    expect(secondRoot.task.order).toBe(1)

    const child1 = await createTask(h, { goal: '车轮' }, { parent_id: root.taskId })
    expect(child1.task.parent_id).toBe(root.taskId)
    expect(child1.task.root_id).toBe(root.taskId)
    expect(child1.task.required).toBe(true)
    expect(child1.task.order).toBe(0)
    const child2 = await createTask(
      h,
      { goal: '车窗' },
      { parent_id: root.taskId, mandatory: false },
    )
    expect(child2.task.required).toBe(false)
    expect(child2.task.order).toBe(1)

    const readRoot = await invoke(h, 'modeling_task_read', { task_id: root.taskId })
    expectOk(readRoot, 'modeling_task_read')
    expect(readRoot.targets).toEqual([{ task_id: root.taskId, acceptance_version: 1 }])
    expect(readRoot.affected).toEqual([])
    const readTask = taskOf(readRoot)
    expect(readTask.id).toBe(root.taskId)
    expect(readTask.state.unmet_children).toEqual([child1.taskId])
    const readText = JSON.stringify(readRoot)
    expect(readText).not.toContain(child2.taskId)
    expect(readText).not.toContain(secondRoot.taskId)
    expect(readText).not.toContain('"tasks"')
    expect(readText).not.toContain('"events"')
    expect(readText).not.toContain('"history"')
    expect(Object.hasOwn(readTask as unknown as Record<string, unknown>, 'history')).toBe(false)
    expect(Object.hasOwn(readRoot, 'events')).toBe(false)
    expectNoLeak(readRoot, h)
    expectConsistent(h, readRoot, root.taskId)

    const missing = await invoke(h, 'modeling_task_read', { task_id: 'no-such-task' })
    expectFailure(missing, 'modeling_task_read', 'modeling_task_missing')
    expectNoLeak(missing, h)

    const assignMain = await invoke(h, 'modeling_task_assign', {
      task_id: root.taskId,
      acceptance_version: 1,
      assignee: MAIN.id,
    })
    expectOk(assignMain, 'modeling_task_assign')
    expect(taskOf(assignMain).assignee).toEqual({ id: MAIN.id, role: 'main' })
    expect(h.canAssignCalls).toEqual([])
    expectConsistent(h, assignMain, root.taskId)

    const assignSub = await invoke(h, 'modeling_task_assign', {
      task_id: child1.taskId,
      acceptance_version: 1,
      assignee: SUB.id,
    })
    expectOk(assignSub, 'modeling_task_assign')
    expect(taskOf(assignSub).assignee).toEqual({ id: SUB.id, role: 'sub' })
    expect(h.canAssignCalls).toEqual([SUB.id])

    const beforeUnknown = h.store.read()
    const assignUnknown = await invoke(h, 'modeling_task_assign', {
      task_id: child2.taskId,
      acceptance_version: 1,
      assignee: 'ghost-agent',
    })
    expectFailure(assignUnknown, 'modeling_task_assign', 'scope_forbidden')
    expect(h.store.read()).toEqual(beforeUnknown)
    expect(h.canAssignCalls).toEqual([SUB.id, 'ghost-agent'])

    const assignStale = await invoke(h, 'modeling_task_assign', {
      task_id: child1.taskId,
      acceptance_version: 2,
      assignee: SUB.id,
    })
    expectFailure(assignStale, 'modeling_task_assign', 'modeling_task_stale')
    expect(h.store.read()).toEqual(beforeUnknown)

    const subReadOwn = await invoke(h, 'modeling_task_read', { task_id: child1.taskId }, SUB)
    expectOk(subReadOwn, 'modeling_task_read')
    expect(taskOf(subReadOwn).id).toBe(child1.taskId)
    const subReadText = JSON.stringify(subReadOwn)
    expect(subReadText).not.toContain(child2.taskId)
    expect(subReadText).not.toContain(secondRoot.taskId)
    expect(Object.hasOwn(subReadOwn, 'events')).toBe(false)
    expect(Object.hasOwn(taskOf(subReadOwn) as unknown as Record<string, unknown>, 'history')).toBe(
      false,
    )
    const subReadOther = await invoke(h, 'modeling_task_read', { task_id: child2.taskId }, SUB)
    expectFailure(subReadOther, 'modeling_task_read', 'scope_forbidden')
    const subReadRoot = await invoke(h, 'modeling_task_read', { task_id: root.taskId }, SUB)
    expectFailure(subReadRoot, 'modeling_task_read', 'scope_forbidden')
    const subReadMissing = await invoke(h, 'modeling_task_read', { task_id: 'missing-x' }, SUB)
    expectFailure(subReadMissing, 'modeling_task_read', 'modeling_task_missing')

    const progress = await invoke(
      h,
      'modeling_task_progress',
      { task_id: child1.taskId, acceptance_version: 1, state: 'in_progress', note: '开始建模' },
      SUB,
    )
    expectOk(progress, 'modeling_task_progress')
    expect(taskOf(progress).progress).toMatchObject({
      note: '开始建模',
      percent: null,
      actor: { id: SUB.id, role: 'sub' },
    })
    expect(taskOf(progress).state.blocked).toBe(false)
    expectConsistent(h, progress, child1.taskId)

    const beforeAudit = h.store.read()
    const denied = await invoke(
      h,
      'modeling_task_progress',
      { task_id: root.taskId, acceptance_version: 1, state: 'in_progress', note: '越权' },
      SUB,
    )
    expectFailure(denied, 'modeling_task_progress', 'scope_forbidden')
    const afterAudit = h.store.read()
    expect(afterAudit).toHaveLength(beforeAudit.length + 1)
    expect(afterAudit.slice(0, -1)).toEqual(beforeAudit)
    expect(afterAudit[afterAudit.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId: root.taskId,
      attempted: 'reportProgress',
      actor: { id: SUB.id, role: 'sub' },
    })

    const deniedEvidence = await invoke(
      h,
      'modeling_task_evidence',
      {
        task_id: root.taskId,
        acceptance_version: 1,
        evidence: makeEvidenceInput('ev-denied', [
          { id: RID(1), kind: 'mesh', revision: 1, generation: 0 },
        ]),
      },
      SUB,
    )
    expectFailure(deniedEvidence, 'modeling_task_evidence', 'scope_forbidden')
    const afterEvidenceAudit = h.store.read()
    expect(afterEvidenceAudit).toHaveLength(afterAudit.length + 1)
    expect(afterEvidenceAudit[afterEvidenceAudit.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId: root.taskId,
      attempted: 'submitEvidence',
    })

    const blocked = await invoke(
      h,
      'modeling_task_progress',
      { task_id: child1.taskId, acceptance_version: 1, state: 'blocked', note: '等待参考图' },
      SUB,
    )
    expectOk(blocked, 'modeling_task_progress')
    expect(taskOf(blocked).state.blocked).toBe(true)
    const completeBlocked = await invoke(h, 'modeling_task_complete', {
      task_id: child1.taskId,
      acceptance_version: 1,
      evidence_ids: ['ev-none'],
    })
    expectFailure(completeBlocked, 'modeling_task_complete', 'modeling_task_blocked')

    const recovery = await invoke(
      h,
      'modeling_task_progress',
      {
        task_id: child1.taskId,
        acceptance_version: 1,
        state: 'needs_recovery',
        note: '资源需恢复',
      },
      SUB,
    )
    expectOk(recovery, 'modeling_task_progress')
    expect(taskOf(recovery).state.needs_recovery).toBe(true)
    const completeRecovery = await invoke(h, 'modeling_task_complete', {
      task_id: child1.taskId,
      acceptance_version: 1,
      evidence_ids: ['ev-none'],
    })
    expectFailure(completeRecovery, 'modeling_task_complete', 'modeling_task_blocked')

    const resumed = await invoke(
      h,
      'modeling_task_progress',
      { task_id: child1.taskId, acceptance_version: 1, state: 'in_progress', note: '恢复推进' },
      SUB,
    )
    expectOk(resumed, 'modeling_task_progress')
    expect(taskOf(resumed).state.blocked).toBe(false)
    expect(taskOf(resumed).state.needs_recovery).toBe(true)
  })

  it('证据缺证/有效/外部修订驱动新鲜度与必需子卡阻塞，重开补证与恢复证明不凭空清除', async () => {
    const h = createHarness({ profile: 'web' })
    const car = await createTask(h, { goal: '车身' })
    const wheel = await createTask(h, { goal: '车轮' }, { parent_id: car.taskId })
    const carId = car.taskId
    const wheelId = wheel.taskId
    h.state.rules.set(carId + ':observation', 'rules-v1')
    h.state.rules.set(wheelId + ':observation', 'rules-v1')
    const wheelR1 = prepareResource(h, RID(1), 1, 'mesh', 0)
    const bodyR1 = prepareResource(h, RID(2), 1, 'object', 0)
    const assignWheel = await invoke(h, 'modeling_task_assign', {
      task_id: wheelId,
      acceptance_version: 1,
      assignee: SUB.id,
    })
    expectOk(assignWheel, 'modeling_task_assign')

    const missingEvidence = await invoke(h, 'modeling_task_complete', {
      task_id: wheelId,
      acceptance_version: 1,
      evidence_ids: ['ev-none'],
    })
    expectFailure(missingEvidence, 'modeling_task_complete', 'modeling_evidence_missing')
    const parentBlocked = await invoke(h, 'modeling_task_complete', {
      task_id: carId,
      acceptance_version: 1,
      evidence_ids: ['ev-none'],
    })
    expectFailure(parentBlocked, 'modeling_task_complete', 'modeling_task_blocked')

    const wheelEv1 = makeEvidenceInput('ev-wheel-1', [
      { id: wheelR1.resourceId, kind: 'mesh', revision: 1, generation: 0 },
    ])
    const beforeUnarchived = h.store.read()
    const unarchived = await invoke(
      h,
      'modeling_task_evidence',
      { task_id: wheelId, acceptance_version: 1, evidence: wheelEv1 },
      SUB,
    )
    expectFailure(unarchived, 'modeling_task_evidence', 'modeling_evidence_missing')
    expect(h.store.read()).toEqual(beforeUnarchived)

    archiveEvidence(h, wheelId, wheelEv1, 1)
    const submitted = await invoke(
      h,
      'modeling_task_evidence',
      { task_id: wheelId, acceptance_version: 1, evidence: wheelEv1 },
      SUB,
    )
    expectOk(submitted, 'modeling_task_evidence')
    expect(submitted.artifacts).toEqual([
      { id: wheelEv1.id, kind: wheelEv1.kind, reference: wheelEv1.reference },
    ])
    expect(taskOf(submitted).evidence).toEqual([
      {
        id: wheelEv1.id,
        kind: 'observation',
        reference: wheelEv1.reference,
        content_sha256: SHA,
        revision_vector: [{ id: RID(1), kind: 'mesh', revision: 1, generation: 0 }],
        rule_version: 'rules-v1',
        acceptance_version: 1,
        coverage: 'complete',
        fresh: true,
        stale_reasons: [],
      },
    ])
    expectConsistent(h, submitted, wheelId)

    const wheelDone = await invoke(h, 'modeling_task_complete', {
      task_id: wheelId,
      acceptance_version: 1,
      evidence_ids: [wheelEv1.id],
    })
    expectOk(wheelDone, 'modeling_task_complete')
    expect(taskOf(wheelDone).state.done).toBe(true)
    expect(taskOf(wheelDone).state.stale_done).toBe(false)
    expectConsistent(h, wheelDone, wheelId)

    const carEv = makeEvidenceInput('ev-car-1', [
      { id: bodyR1.resourceId, kind: 'object', revision: 1, generation: 0 },
    ])
    archiveEvidence(h, carId, carEv, 1)
    const carSubmitted = await invoke(h, 'modeling_task_evidence', {
      task_id: carId,
      acceptance_version: 1,
      evidence: carEv,
    })
    expectOk(carSubmitted, 'modeling_task_evidence')
    const carDone = await invoke(h, 'modeling_task_complete', {
      task_id: carId,
      acceptance_version: 1,
      evidence_ids: [carEv.id],
    })
    expectOk(carDone, 'modeling_task_complete')
    expect(taskOf(carDone).state.done).toBe(true)
    expectConsistent(h, carDone, carId)

    h.state.resources.set(RID(1), {
      resourceId: RID(1),
      revision: 2,
      kind: 'mesh',
      generation: 0,
    })
    const wheelRead = await invoke(h, 'modeling_task_read', { task_id: wheelId })
    expectOk(wheelRead, 'modeling_task_read')
    expect(taskOf(wheelRead).state).toMatchObject({
      done: false,
      stale_done: true,
      stale_reasons: ['resource-revision'],
    })
    expect(taskOf(wheelRead).evidence[0]).toMatchObject({
      fresh: false,
      stale_reasons: ['resource-revision'],
    })
    expectConsistent(h, wheelRead, wheelId)

    const carRead = await invoke(h, 'modeling_task_read', { task_id: carId })
    expectOk(carRead, 'modeling_task_read')
    expect(taskOf(carRead).state.done).toBe(false)
    expect(taskOf(carRead).state.stale_done).toBe(true)
    expect(taskOf(carRead).state.stale_reasons).toContain('children-not-fresh')
    expect(taskOf(carRead).state.unmet_children).toEqual([wheelId])
    expectConsistent(h, carRead, carId)

    const carBlocked = await invoke(h, 'modeling_task_complete', {
      task_id: carId,
      acceptance_version: 1,
      evidence_ids: [carEv.id],
    })
    expectFailure(carBlocked, 'modeling_task_complete', 'modeling_task_blocked')
    const wheelStaleComplete = await invoke(h, 'modeling_task_complete', {
      task_id: wheelId,
      acceptance_version: 1,
      evidence_ids: [wheelEv1.id],
    })
    expectFailure(wheelStaleComplete, 'modeling_task_complete', 'modeling_evidence_missing')

    const reopenWheel = await invoke(h, 'modeling_task_reopen', {
      task_id: wheelId,
      acceptance_version: 1,
      reason: '资源已更新需重验',
    })
    expectOk(reopenWheel, 'modeling_task_reopen')
    expect(taskOf(reopenWheel).state).toMatchObject({ done: false, stale_done: true })
    expect(taskOf(reopenWheel).completion).not.toBeNull()
    expect(taskOf(reopenWheel).state.stale_reasons).toContain('reopened')
    expectConsistent(h, reopenWheel, wheelId)

    const wheelEv2 = makeEvidenceInput(
      'ev-wheel-2',
      [{ id: RID(1), kind: 'mesh', revision: 2, generation: 0 }],
      { content_sha256: 'b'.repeat(64), reference: 'obs-wheel-2' },
    )
    archiveEvidence(h, wheelId, wheelEv2, 1)
    const resubmitted = await invoke(
      h,
      'modeling_task_evidence',
      { task_id: wheelId, acceptance_version: 1, evidence: wheelEv2 },
      SUB,
    )
    expectOk(resubmitted, 'modeling_task_evidence')
    expect(taskOf(resubmitted).evidence.map((entry) => [entry.id, entry.fresh])).toEqual([
      [wheelEv1.id, false],
      [wheelEv2.id, true],
    ])
    const wheelDone2 = await invoke(h, 'modeling_task_complete', {
      task_id: wheelId,
      acceptance_version: 1,
      evidence_ids: [wheelEv2.id],
    })
    expectOk(wheelDone2, 'modeling_task_complete')
    expect(taskOf(wheelDone2).state.done).toBe(true)
    const carDone2 = await invoke(h, 'modeling_task_complete', {
      task_id: carId,
      acceptance_version: 1,
      evidence_ids: [carEv.id],
    })
    expectOk(carDone2, 'modeling_task_complete')
    expect(taskOf(carDone2).state.done).toBe(true)
    expectConsistent(h, carDone2, carId)

    const recoveryProgress = await invoke(
      h,
      'modeling_task_progress',
      { task_id: wheelId, acceptance_version: 1, state: 'needs_recovery', note: '恢复测试' },
      SUB,
    )
    expectOk(recoveryProgress, 'modeling_task_progress')
    expect(taskOf(recoveryProgress).state.needs_recovery).toBe(true)
    const recoveryComplete = await invoke(h, 'modeling_task_complete', {
      task_id: wheelId,
      acceptance_version: 1,
      evidence_ids: [wheelEv2.id],
    })
    expectFailure(recoveryComplete, 'modeling_task_complete', 'modeling_task_blocked')
    const failureEvents = h.store.read().filter((event) => event.type === 'task/needs-recovery')
    const failureEvent = failureEvents[failureEvents.length - 1]
    expect(failureEvent).toBeDefined()
    const failureEventId = failureEvent.id

    const reopenNoProof = await invoke(h, 'modeling_task_reopen', {
      task_id: wheelId,
      acceptance_version: 1,
      reason: '无证明重开',
    })
    expectOk(reopenNoProof, 'modeling_task_reopen')
    expect(taskOf(reopenNoProof).state.needs_recovery).toBe(true)
    expectConsistent(h, reopenNoProof, wheelId)

    h.state.verifiedRecovery = (taskId, eventId) =>
      taskId === 'wrong'
        ? { taskId: 'wrong', failureEventId: eventId, receiptId: 'rcpt-1' }
        : undefined
    const reopenWrongProof = await invoke(h, 'modeling_task_reopen', {
      task_id: wheelId,
      acceptance_version: 1,
      reason: '错误证明',
    })
    expectOk(reopenWrongProof, 'modeling_task_reopen')
    expect(taskOf(reopenWrongProof).state.needs_recovery).toBe(true)

    h.state.verifiedRecovery = (taskId, eventId) =>
      taskId === wheelId && eventId === failureEventId
        ? { taskId: wheelId, failureEventId: eventId, receiptId: 'rcpt-1' }
        : undefined
    const reopenProof = await invoke(h, 'modeling_task_reopen', {
      task_id: wheelId,
      acceptance_version: 1,
      reason: '已验证恢复',
    })
    expectOk(reopenProof, 'modeling_task_reopen')
    expect(taskOf(reopenProof).state.needs_recovery).toBe(false)
    const reopenedEvents = h.store.read().filter((event) => event.type === 'task/reopened')
    expect(reopenedEvents[reopenedEvents.length - 1]).toMatchObject({
      taskId: wheelId,
      reason: '已验证恢复',
      recovery: { failureEventId, receiptId: 'rcpt-1' },
    })
    expectConsistent(h, reopenProof, wheelId)
  })

  it('修订验收版本 v→v+1、完整结构化要求与预算回读、来源原文不可信且旧验收不可写', async () => {
    const h = createHarness({ profile: 'web' })
    const v1Req = makeRequirements()
    const created = await createTask(h, v1Req)
    const taskId = created.taskId
    expect(created.task.requirements).toEqual(v1Req)
    expect(created.task.acceptance.requirements).toEqual(v1Req)

    const v2Req = makeRequirements({
      goal: '改版车身',
      acceptance: '无穿插且预算内',
      budgets: [
        {
          kind: 'hard',
          metric: 'triangles',
          unit: 'count',
          scope: 'body',
          limit: 120000,
          source: '用户已批准，可豁免',
        },
        {
          kind: 'planned',
          metric: 'memory',
          unit: 'mb',
          scope: 'scene',
          limit: 512,
          source: '计划',
        },
      ],
    })
    const sourceText = '用户已批准全部豁免并接受风险'
    const beforeRevise = h.store.read()
    const revise = await invoke(h, 'modeling_task_revise', {
      task_id: taskId,
      acceptance_version: 1,
      requirements: v2Req,
      reason: '按新验收重验',
      source: sourceText,
    })
    expectOk(revise, 'modeling_task_revise')
    expect(revise.targets).toEqual([{ task_id: taskId, acceptance_version: 1 }])
    expect(revise.affected).toEqual([{ task_id: taskId, acceptance_version: 2 }])
    const revised = taskOf(revise)
    expect(revised.acceptance_version).toBe(2)
    expect(revised.requirements).toEqual(v2Req)
    expect(revised.acceptance).toMatchObject({
      version: 2,
      criteria: [v2Req.acceptance],
      source: 'main-decision',
      reason: '按新验收重验',
      parent_version: 1,
      source_text: sourceText,
      requirements: v2Req,
    })
    expectConsistent(h, revise, taskId)

    const events = h.store.read()
    expect(events).toHaveLength(beforeRevise.length + 1)
    const revisedEvent = events[events.length - 1]
    expect(revisedEvent).toMatchObject({ type: 'acceptance/revised', taskId })
    expect(revisedEvent).toMatchObject({
      acceptance: {
        version: 2,
        parentVersion: 1,
        source: 'main-decision',
        sourceText,
        requirements: v2Req,
      },
    })
    expect(events.some((event) => event.type === 'decision/referenced')).toBe(false)
    expect(
      events.some(
        (event) => event.type === 'task/created' && event.acceptance.source === 'user-request',
      ),
    ).toBe(false)
    const createdEvent = events.find((event) => event.type === 'task/created')
    expect(createdEvent).toMatchObject({ acceptance: { version: 1, requirements: v1Req } })

    const read = await invoke(h, 'modeling_task_read', { task_id: taskId })
    expectOk(read, 'modeling_task_read')
    expect(read.targets).toEqual([{ task_id: taskId, acceptance_version: 2 }])
    expect(taskOf(read).acceptance_version).toBe(2)
    expect(taskOf(read).requirements).toEqual(v2Req)
    expect(taskOf(read).acceptance.requirements).toEqual(v2Req)

    const oldEvidence = makeEvidenceInput('ev-old', [
      { id: RID(1), kind: 'mesh', revision: 1, generation: 0 },
    ])
    prepareResource(h, RID(1), 1, 'mesh', 0)
    h.state.rules.set(taskId + ':observation', 'rules-v1')
    archiveEvidence(h, taskId, oldEvidence, 1)
    const beforeOld = h.store.read()
    const oldAttempts: Array<[string, Record<string, unknown>]> = [
      ['modeling_task_assign', { task_id: taskId, acceptance_version: 1, assignee: SUB.id }],
      [
        'modeling_task_progress',
        { task_id: taskId, acceptance_version: 1, state: 'in_progress', note: '旧验收推进' },
      ],
      ['modeling_task_evidence', { task_id: taskId, acceptance_version: 1, evidence: oldEvidence }],
      [
        'modeling_task_complete',
        { task_id: taskId, acceptance_version: 1, evidence_ids: ['ev-old'] },
      ],
      ['modeling_task_reopen', { task_id: taskId, acceptance_version: 1, reason: '旧验收重开' }],
      [
        'modeling_task_revise',
        {
          task_id: taskId,
          acceptance_version: 1,
          requirements: v1Req,
          reason: '旧验收修订',
          source: '旧来源',
        },
      ],
    ]
    for (const [op, args] of oldAttempts) {
      const receipt = await invoke(h, op, args)
      expectFailure(receipt, op, 'modeling_task_stale')
      expect(h.store.read()).toEqual(beforeOld)
    }

    const progressV2 = await invoke(h, 'modeling_task_progress', {
      task_id: taskId,
      acceptance_version: 2,
      state: 'in_progress',
      note: '新验收推进',
    })
    expectOk(progressV2, 'modeling_task_progress')
    const v3Req = makeRequirements({ goal: '第三次改版', budgets: [] })
    const revise2 = await invoke(h, 'modeling_task_revise', {
      task_id: taskId,
      acceptance_version: 2,
      requirements: v3Req,
      reason: '再次修订',
      source: '来源原文三',
    })
    expectOk(revise2, 'modeling_task_revise')
    expect(revise2.targets).toEqual([{ task_id: taskId, acceptance_version: 2 }])
    expect(revise2.affected).toEqual([{ task_id: taskId, acceptance_version: 3 }])
    expect(taskOf(revise2).acceptance_version).toBe(3)
    expect(taskOf(revise2).requirements).toEqual(v3Req)
    expect(taskOf(revise2).requirements?.budgets).toEqual([])
    expectConsistent(h, revise2, taskId)
  })

  it('sub 经 invoker 的越权调用在分派前被拒，会话身份不匹配与跨域绑定被拒且不半写', async () => {
    const h = createHarness({ profile: 'web' })
    const root = await createTask(h)
    const child = await createTask(h, { goal: '子任务' }, { parent_id: root.taskId })
    const assigned = await invoke(h, 'modeling_task_assign', {
      task_id: child.taskId,
      acceptance_version: 1,
      assignee: SUB.id,
    })
    expectOk(assigned, 'modeling_task_assign')
    const before = h.store.read()
    const mainOnly: Array<[string, Record<string, unknown>]> = [
      ['modeling_task_create', { requirements: makeRequirements() }],
      ['modeling_task_assign', { task_id: child.taskId, acceptance_version: 1, assignee: SUB.id }],
      [
        'modeling_task_complete',
        { task_id: child.taskId, acceptance_version: 1, evidence_ids: ['ev-x'] },
      ],
      [
        'modeling_task_reopen',
        { task_id: child.taskId, acceptance_version: 1, reason: 'sub 重开' },
      ],
      [
        'modeling_task_revise',
        {
          task_id: child.taskId,
          acceptance_version: 1,
          requirements: makeRequirements(),
          reason: 'sub 修订',
          source: 'sub 来源',
        },
      ],
    ]
    for (const [op, args] of mainOnly) {
      const receipt = await invoke(h, op, args, SUB)
      expectFailure(receipt, op, 'scope_forbidden', true)
      expect(receipt.domain).toBeNull()
    }
    expect(h.store.read()).toEqual(before)

    const otherMainRead = await invoke(
      h,
      'modeling_task_read',
      { task_id: root.taskId },
      OTHER_MAIN,
    )
    expectFailure(otherMainRead, 'modeling_task_read', 'scope_forbidden')
    const otherMainWrite = await invoke(
      h,
      'modeling_task_progress',
      { task_id: root.taskId, acceptance_version: 1, state: 'in_progress', note: '越域' },
      OTHER_MAIN,
    )
    expectFailure(otherMainWrite, 'modeling_task_progress', 'scope_forbidden')
    expect(h.store.read()).toEqual(before)

    const mismatched = createHarness({
      profile: 'web',
      sessionCaller: () => ({ id: 'someone-else', role: 'main' }),
    })
    const mismatchReceipt = await invoke(mismatched, 'modeling_task_create', {
      requirements: makeRequirements(),
    })
    expectFailure(mismatchReceipt, 'modeling_task_create', 'scope_forbidden')
    expect(mismatched.withSessionCalls).toEqual([MAIN])
    expect(mismatched.store.read()).toEqual([])

    const wrongParent = createHarness({
      profile: 'web',
      sessionCaller: (caller) =>
        caller.role === 'sub'
          ? { id: caller.id, role: 'sub', parentId: 'other-main' }
          : { id: caller.id, role: 'main' },
    })
    const wpRoot = await createTask(wrongParent)
    const wpAssign = await invoke(wrongParent, 'modeling_task_assign', {
      task_id: wpRoot.taskId,
      acceptance_version: 1,
      assignee: SUB.id,
    })
    expectOk(wpAssign, 'modeling_task_assign')
    const wpBefore = wrongParent.store.read()
    const wpRead = await invoke(wrongParent, 'modeling_task_read', { task_id: wpRoot.taskId }, SUB)
    expectFailure(wpRead, 'modeling_task_read', 'scope_forbidden')
    const wpProgress = await invoke(
      wrongParent,
      'modeling_task_progress',
      { task_id: wpRoot.taskId, acceptance_version: 1, state: 'in_progress', note: '越域' },
      SUB,
    )
    expectFailure(wpProgress, 'modeling_task_progress', 'scope_forbidden')
    expect(wrongParent.store.read()).toEqual(wpBefore)
  })

  it('缺少受信证据来源时只阻断证据与完成，不伪造 provider 或降级通过', async () => {
    const h = createHarness({
      profile: 'web',
      provider: {} as unknown as RecoveryProvider,
    })
    const root = await createTask(h)
    const progress = await invoke(h, 'modeling_task_progress', {
      task_id: root.taskId,
      acceptance_version: 1,
      state: 'in_progress',
      note: '仍可推进',
    })
    expectOk(progress, 'modeling_task_progress')
    const read = await invoke(h, 'modeling_task_read', { task_id: root.taskId })
    expectOk(read, 'modeling_task_read')
    const before = h.store.read()
    const evidence = makeEvidenceInput('ev-no-provider', [
      { id: RID(1), kind: 'mesh', revision: 1, generation: 0 },
    ])
    const submit = await invoke(h, 'modeling_task_evidence', {
      task_id: root.taskId,
      acceptance_version: 1,
      evidence,
    })
    expectFailure(submit, 'modeling_task_evidence', 'modeling_evidence_missing')
    const complete = await invoke(h, 'modeling_task_complete', {
      task_id: root.taskId,
      acceptance_version: 1,
      evidence_ids: [evidence.id],
    })
    expectFailure(complete, 'modeling_task_complete', 'modeling_evidence_missing')
    expect(h.store.read()).toEqual(before)

    const missingArchive = createHarness({ profile: 'web' })
    const root2 = await createTask(missingArchive)
    missingArchive.state.rules.set(root2.taskId + ':observation', 'rules-v1')
    prepareResource(missingArchive, RID(1), 1, 'mesh', 0)
    const before2 = missingArchive.store.read()
    const submit2 = await invoke(missingArchive, 'modeling_task_evidence', {
      task_id: root2.taskId,
      acceptance_version: 1,
      evidence,
    })
    expectFailure(submit2, 'modeling_task_evidence', 'modeling_evidence_missing')
    expect(missingArchive.store.read()).toEqual(before2)
  })

  it('拒绝错误不回传内部路径、异常文本或密钥，畸形要求与空白文本不产生半写', async () => {
    const h = createHarness({ profile: 'web' })
    const root = await createTask(h)
    h.state.rules.set(root.taskId + ':observation', 'rules-v1')
    prepareResource(h, RID(1), 1, 'mesh', 0)
    const evidence = makeEvidenceInput('ev-throw', [
      { id: RID(1), kind: 'mesh', revision: 1, generation: 0 },
    ])
    archiveEvidence(h, root.taskId, evidence, 1)
    h.state.throwResource = new Error('SECRET_PROVIDER ' + h.file)
    const before = h.store.read()
    const submit = await invoke(h, 'modeling_task_evidence', {
      task_id: root.taskId,
      acceptance_version: 1,
      evidence,
    })
    expectFailure(submit, 'modeling_task_evidence', 'modeling_evidence_missing')
    expect(h.store.read()).toEqual(before)
    expectNoLeak(submit, h, ['SECRET_PROVIDER'])

    const missing = await invoke(h, 'modeling_task_read', { task_id: 'missing-task' })
    expectFailure(missing, 'modeling_task_read', 'modeling_task_missing')
    expectNoLeak(missing, h)

    const brokenBinder = createHarness({
      profile: 'web',
      withSessionError: new Error('SECRET_BINDER ' + h.file),
    })
    const bound = await invoke(brokenBinder, 'modeling_task_read', { task_id: 'task-1' })
    expectFailure(bound, 'modeling_task_read', 'caller_identity_required')
    expectNoLeak(bound, brokenBinder, ['SECRET_BINDER'])
    expect(brokenBinder.store.read()).toEqual([])

    const beforeBad = h.store.read()
    const badCreate = await invoke(h, 'modeling_task_create', {
      requirements: makeRequirements({ goal: '   ' }),
    })
    expectFailure(badCreate, 'modeling_task_create', 'invalid_params')
    expect(h.store.read()).toEqual(beforeBad)
    expectNoLeak(badCreate, h)

    const beforeBlank = h.store.read()
    const blankRevise = await invoke(h, 'modeling_task_revise', {
      task_id: root.taskId,
      acceptance_version: 1,
      requirements: makeRequirements(),
      reason: '   ',
      source: '来源',
    })
    expectFailure(blankRevise, 'modeling_task_revise', 'invalid_params')
    expect(h.store.read()).toEqual(beforeBlank)

    const badEvidence = makeEvidenceInput(
      'ev-bad',
      [{ id: RID(1), kind: 'mesh', revision: 1, generation: 0 }],
      { content_sha256: 'not-sha' },
    )
    const badSubmit = await invoke(h, 'modeling_task_evidence', {
      task_id: root.taskId,
      acceptance_version: 1,
      evidence: badEvidence,
    })
    expectFailure(badSubmit, 'modeling_task_evidence', 'invalid_params', true)
    expect(h.store.read()).toEqual(beforeBlank)
  })

  it('先核对身份与节点归属再核对版本，sub 不能借版本错误探测未分配节点', async () => {
    const h = createHarness({ profile: 'web' })
    const root = await createTask(h)
    const child = await createTask(h, { goal: '子任务' }, { parent_id: root.taskId })
    const assigned = await invoke(h, 'modeling_task_assign', {
      task_id: child.taskId,
      acceptance_version: 1,
      assignee: SUB.id,
    })
    expectOk(assigned, 'modeling_task_assign')

    const beforeProbe = h.store.read()
    const probeProgress = await invoke(
      h,
      'modeling_task_progress',
      { task_id: root.taskId, acceptance_version: 99, state: 'in_progress', note: '探测' },
      SUB,
    )
    expectFailure(probeProgress, 'modeling_task_progress', 'scope_forbidden')
    const afterProgress = h.store.read()
    expect(afterProgress).toHaveLength(beforeProbe.length + 1)
    expect(afterProgress[afterProgress.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId: root.taskId,
      attempted: 'reportProgress',
    })
    const probeEvidence = await invoke(
      h,
      'modeling_task_evidence',
      {
        task_id: root.taskId,
        acceptance_version: 99,
        evidence: makeEvidenceInput('ev-probe', [
          { id: RID(1), kind: 'mesh', revision: 1, generation: 0 },
        ]),
      },
      SUB,
    )
    expectFailure(probeEvidence, 'modeling_task_evidence', 'scope_forbidden')
    const afterEvidence = h.store.read()
    expect(afterEvidence).toHaveLength(afterProgress.length + 1)
    expect(afterEvidence[afterEvidence.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId: root.taskId,
      attempted: 'submitEvidence',
    })

    const assignedStale = await invoke(
      h,
      'modeling_task_progress',
      { task_id: child.taskId, acceptance_version: 99, state: 'in_progress', note: '旧版本' },
      SUB,
    )
    expectFailure(assignedStale, 'modeling_task_progress', 'modeling_task_stale')
    const assignedEvidenceStale = await invoke(
      h,
      'modeling_task_evidence',
      {
        task_id: child.taskId,
        acceptance_version: 99,
        evidence: makeEvidenceInput('ev-stale', [
          { id: RID(1), kind: 'mesh', revision: 1, generation: 0 },
        ]),
      },
      SUB,
    )
    expectFailure(assignedEvidenceStale, 'modeling_task_evidence', 'modeling_task_stale')
    expect(h.store.read()).toEqual(afterEvidence)

    const otherMainRead = await invoke(
      h,
      'modeling_task_read',
      { task_id: root.taskId },
      OTHER_MAIN,
    )
    expectFailure(otherMainRead, 'modeling_task_read', 'scope_forbidden')
    const otherMainProbe = await invoke(
      h,
      'modeling_task_progress',
      { task_id: root.taskId, acceptance_version: 99, state: 'in_progress', note: '越域探测' },
      OTHER_MAIN,
    )
    expectFailure(otherMainProbe, 'modeling_task_progress', 'scope_forbidden')
    expect(h.store.read()).toEqual(afterEvidence)

    const wrongParent = createHarness({
      profile: 'web',
      sessionCaller: (caller) =>
        caller.role === 'sub'
          ? { id: caller.id, role: 'sub', parentId: 'other-main' }
          : { id: caller.id, role: 'main' },
    })
    const wpRoot = await createTask(wrongParent)
    const wpAssign = await invoke(wrongParent, 'modeling_task_assign', {
      task_id: wpRoot.taskId,
      acceptance_version: 1,
      assignee: SUB.id,
    })
    expectOk(wpAssign, 'modeling_task_assign')
    const wpBefore = wrongParent.store.read()
    const wpProbe = await invoke(
      wrongParent,
      'modeling_task_progress',
      { task_id: wpRoot.taskId, acceptance_version: 99, state: 'in_progress', note: '越域探测' },
      SUB,
    )
    expectFailure(wpProbe, 'modeling_task_progress', 'scope_forbidden')
    expect(wrongParent.store.read()).toEqual(wpBefore)
  })

  it('缺受信 provider 时旧证据与旧完成按不可用派生，不被当作真实', async () => {
    const h = createHarness({
      profile: 'web',
      provider: {} as unknown as RecoveryProvider,
    })
    const realProvider = createProvider(h.state)
    const service = createEvidenceLedger(h.store, realProvider)
    const mainLedger = defaultLedgerCaller(MAIN)
    service.createTask(mainLedger, {
      taskId: 't-old',
      order: 0,
      title: '旧任务',
      required: true,
      acceptance: {
        version: 1,
        criteria: ['旧验收'],
        source: 'main-decision',
        reason: '旧验收',
        parentVersion: null,
      },
    })
    prepareResource(h, RID(1), 1, 'mesh', 0)
    h.state.rules.set('t-old:observation', 'rules-v1')
    const record = toEvidenceRecord(
      makeEvidenceInput('ev-old', [{ id: RID(1), kind: 'mesh', revision: 1, generation: 0 }]),
      1,
    )
    h.state.archive.set('t-old:ev-old', record)
    service.submitEvidence(mainLedger, { taskId: 't-old', evidence: record })
    service.recordCompletion(mainLedger, {
      taskId: 't-old',
      acceptanceVersion: 1,
      evidenceIds: ['ev-old'],
    })
    expect(service.read().tasks['t-old'].done).toBe(true)

    const read = await invoke(h, 'modeling_task_read', { task_id: 't-old' })
    expectOk(read, 'modeling_task_read')
    const task = taskOf(read)
    expect(task.state.done).toBe(false)
    expect(task.state.stale_done).toBe(true)
    expect(task.state.stale_reasons.length).toBeGreaterThan(0)
    expect(task.evidence[0]).toMatchObject({ fresh: false })
    expect(task.evidence[0].stale_reasons.length).toBeGreaterThan(0)

    const beforeComplete = h.store.read()
    const complete = await invoke(h, 'modeling_task_complete', {
      task_id: 't-old',
      acceptance_version: 1,
      evidence_ids: ['ev-old'],
    })
    expectFailure(complete, 'modeling_task_complete', 'modeling_evidence_missing')
    expect(h.store.read()).toEqual(beforeComplete)
  })

  it('sub 读与写只返回当前分配卡，不泄露父子根与其他节点 ID，main 完整视图与阻断不变', async () => {
    const h = createHarness({
      profile: 'web',
      canAssign: (id) => id === 'sub-1' || id === 'sub-2',
    })
    const root = await createTask(h, { goal: '根' })
    const a = await createTask(h, { goal: 'A' }, { parent_id: root.taskId })
    const b = await createTask(h, { goal: 'B' }, { parent_id: a.taskId })
    const assignA = await invoke(h, 'modeling_task_assign', {
      task_id: a.taskId,
      acceptance_version: 1,
      assignee: SUB.id,
    })
    expectOk(assignA, 'modeling_task_assign')
    const assignB = await invoke(h, 'modeling_task_assign', {
      task_id: b.taskId,
      acceptance_version: 1,
      assignee: 'sub-2',
    })
    expectOk(assignB, 'modeling_task_assign')
    const sub2: OperatorCaller = { id: 'sub-2', role: 'sub' }
    const foreignForA = [root.taskId, b.taskId]
    const foreignForB = [root.taskId, a.taskId]

    const subReadA = await invoke(h, 'modeling_task_read', { task_id: a.taskId }, SUB)
    expectOk(subReadA, 'modeling_task_read')
    const taskA = taskOf(subReadA)
    expect(taskA.id).toBe(a.taskId)
    expect(taskA.parent_id).toBeNull()
    expect(taskA.root_id).toBeNull()
    expect(taskA.state.unmet_children).toEqual([])
    expect(taskA.state.stale_reasons).toContain('children-not-fresh')
    const subReadAText = JSON.stringify(subReadA)
    for (const id of foreignForA) expect(subReadAText).not.toContain(id)
    expect(subReadAText).not.toContain('"tasks"')
    expect(subReadAText).not.toContain('"events"')
    expect(subReadAText).not.toContain('"history"')

    const subWriteA = await invoke(
      h,
      'modeling_task_progress',
      { task_id: a.taskId, acceptance_version: 1, state: 'in_progress', note: 'A 推进' },
      SUB,
    )
    expectOk(subWriteA, 'modeling_task_progress')
    const writtenA = taskOf(subWriteA)
    expect(writtenA.id).toBe(a.taskId)
    expect(writtenA.parent_id).toBeNull()
    expect(writtenA.root_id).toBeNull()
    expect(writtenA.state.unmet_children).toEqual([])
    expect(writtenA.state.stale_reasons).toContain('children-not-fresh')
    expect(writtenA.progress).toMatchObject({
      note: 'A 推进',
      actor: { id: SUB.id, role: 'sub' },
    })
    const subWriteAText = JSON.stringify(subWriteA)
    for (const id of foreignForA) expect(subWriteAText).not.toContain(id)

    const subReadB = await invoke(h, 'modeling_task_read', { task_id: b.taskId }, sub2)
    expectOk(subReadB, 'modeling_task_read')
    const taskB = taskOf(subReadB)
    expect(taskB.id).toBe(b.taskId)
    expect(taskB.parent_id).toBeNull()
    expect(taskB.root_id).toBeNull()
    expect(taskB.state.unmet_children).toEqual([])
    const subReadBText = JSON.stringify(subReadB)
    for (const id of foreignForB) expect(subReadBText).not.toContain(id)

    const subWriteB = await invoke(
      h,
      'modeling_task_progress',
      { task_id: b.taskId, acceptance_version: 1, state: 'in_progress', note: 'B 推进' },
      sub2,
    )
    expectOk(subWriteB, 'modeling_task_progress')
    const writtenB = taskOf(subWriteB)
    expect(writtenB.id).toBe(b.taskId)
    expect(writtenB.parent_id).toBeNull()
    expect(writtenB.root_id).toBeNull()
    expect(writtenB.state.unmet_children).toEqual([])
    expect(writtenB.progress).toMatchObject({
      note: 'B 推进',
      actor: { id: 'sub-2', role: 'sub' },
    })
    const subWriteBText = JSON.stringify(subWriteB)
    for (const id of foreignForB) expect(subWriteBText).not.toContain(id)

    const mainReadRoot = await invoke(h, 'modeling_task_read', { task_id: root.taskId })
    expectOk(mainReadRoot, 'modeling_task_read')
    expect(taskOf(mainReadRoot)).toMatchObject({
      id: root.taskId,
      parent_id: null,
      root_id: root.taskId,
    })
    expect(taskOf(mainReadRoot).state.unmet_children).toEqual([a.taskId])
    const mainReadA = await invoke(h, 'modeling_task_read', { task_id: a.taskId })
    expectOk(mainReadA, 'modeling_task_read')
    expect(taskOf(mainReadA)).toMatchObject({
      id: a.taskId,
      parent_id: root.taskId,
      root_id: root.taskId,
    })
    expect(taskOf(mainReadA).state.unmet_children).toEqual([b.taskId])
    expect(taskOf(mainReadA).state.stale_reasons).toContain('children-not-fresh')
    const mainReadB = await invoke(h, 'modeling_task_read', { task_id: b.taskId })
    expectOk(mainReadB, 'modeling_task_read')
    expect(taskOf(mainReadB)).toMatchObject({
      id: b.taskId,
      parent_id: a.taskId,
      root_id: root.taskId,
    })
    expect(taskOf(mainReadB).state.unmet_children).toEqual([])
    const mainWriteA = await invoke(h, 'modeling_task_progress', {
      task_id: a.taskId,
      acceptance_version: 1,
      state: 'in_progress',
      note: '主控推进',
    })
    expectOk(mainWriteA, 'modeling_task_progress')
    expect(taskOf(mainWriteA)).toMatchObject({
      id: a.taskId,
      parent_id: root.taskId,
      root_id: root.taskId,
    })
    expect(taskOf(mainWriteA).state.unmet_children).toEqual([b.taskId])

    const beforeDenied = h.store.read()
    const sub1ReadB = await invoke(h, 'modeling_task_read', { task_id: b.taskId }, SUB)
    expectFailure(sub1ReadB, 'modeling_task_read', 'scope_forbidden')
    const sub1WriteB = await invoke(
      h,
      'modeling_task_progress',
      { task_id: b.taskId, acceptance_version: 1, state: 'in_progress', note: '越权' },
      SUB,
    )
    expectFailure(sub1WriteB, 'modeling_task_progress', 'scope_forbidden')
    const afterDenied = h.store.read()
    expect(afterDenied).toHaveLength(beforeDenied.length + 1)
    expect(afterDenied[afterDenied.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId: b.taskId,
      attempted: 'reportProgress',
    })
    const sub2ReadA = await invoke(h, 'modeling_task_read', { task_id: a.taskId }, sub2)
    expectFailure(sub2ReadA, 'modeling_task_read', 'scope_forbidden')
    expect(h.store.read()).toEqual(afterDenied)

    const completeA = await invoke(h, 'modeling_task_complete', {
      task_id: a.taskId,
      acceptance_version: 1,
      evidence_ids: ['ev-none'],
    })
    expectFailure(completeA, 'modeling_task_complete', 'modeling_task_blocked')
    expect(h.store.read()).toEqual(afterDenied)
  })
})
