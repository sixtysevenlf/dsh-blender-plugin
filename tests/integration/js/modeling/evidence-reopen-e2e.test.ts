/**
 * 1.25 评估证据联合夹具：真实 createEvaluationRuntime、createTaskInvokerBridge、真实临时 SQLite
 * 账本及工具受信调用作用域；仅模拟受监督只读动作 modeling_evaluate 的后端输入。
 * 本测试是本地集成夹具，不构成正式双端产品验收或真实 Blender 证据。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeContext } from '../../../helpers/fake-context'
import { pkgPath } from '../../../helpers/pkg'
import type { HostContext } from '../../../../src/host/context.js'
import { callerFromExec, EXEC_CTX } from '../../../../src/host/exec-context.js'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import { installNativeDelegation } from '../../../../src/host/native-delegation.js'
import { mergeModelingOpBindings } from '../../../../src/modeling/operators/kernel-transport.js'
import { operatorSelectors, workflowSelectors } from '../../../../src/modeling/rollout.js'
import {
  EVALUATION_EVIDENCE_TYPE,
  EVALUATION_EVIDENCE_VERSION,
  evaluationEvidenceRef,
  type EvaluationEvidenceBinding,
  type EvaluationEvidenceBundle,
  type EvaluationEvidenceRole,
} from '../../../../src/modeling/tasks/evaluation-evidence.js'
import { createEvaluationRuntime } from '../../../../src/modeling/tasks/evaluation-runtime.js'
import { createTaskInvokerBridge } from '../../../../src/modeling/tasks/invoker-bridge.js'
import { resolveLedgerFile } from '../../../../src/modeling/tasks/ledger-path.js'
import type { ProjectionTaskNode } from '../../../../src/modeling/tasks/projection.js'
import { readTaskProjection } from '../../../../src/modeling/tasks/read-api.js'
import { deriveLedger } from '../../../../src/modeling/tasks/reducer.js'
import { openLedgerStore } from '../../../../src/modeling/tasks/store.js'
import type { EvidenceRecord } from '../../../../src/modeling/tasks/types.js'
import type { ModelingOpBinding } from '../../../../src/tools/op/index.js'
import { registerOp } from '../../../../src/tools/op/index.js'

type Profile = 'web' | 'desktop'

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const ENABLE = ['4.1', '4.2', '3.6', '3.7', '4.9', '4.10', '6.9'] as const
const ROOT_ID = 'root-e2e'
const SUB_ID = 'sub-e2e'
const SESSION = 'user-gui:e2e'
const RID_OBJ = '11111111-2222-4333-8444-555555555555'
const RID_MESH = '22222222-3333-4444-8555-666666666666'
const artifactRoot = pkgPath('temp', 'test-artifacts', 'eval-reopen')
const homes: string[] = []
const fixtures: HostFixture[] = []

interface FixtureRulePack {
  pack: { id: string; version: string }
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  const record = value as Record<string, unknown>
  return (
    '{' +
    Object.keys(record)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + canonicalJson(record[key]))
      .join(',') +
    '}'
  )
}

function sha256Text(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
}

function packToken(pack: { pack_id: string; version: string; digest: string }): string {
  return pack.pack_id + ':' + pack.version + ':' + pack.digest
}

// 与正式规则包加载相同的规范 JSON 摘要，保持评估证据的规则版本令牌来自真实 fixture。
const RULE_FIXTURE = JSON.parse(
  readFileSync(pkgPath('tests', 'fixtures', 'modeling', 'evaluation-rules-v1.json'), 'utf8'),
) as FixtureRulePack
const PACK = {
  pack_id: RULE_FIXTURE.pack.id,
  version: RULE_FIXTURE.pack.version,
  digest: sha256Text(canonicalJson(RULE_FIXTURE)),
}
// 真实 Blender 4.2 独立运行 tests/integration/blender/modeling/eval_ledger_flow.py 产出的
// rule_version（开发期 scratch 产物，本测试不运行 Blender 也不依赖其存在），用于配对复核规则令牌。
const REAL_BLENDER_RULE_TOKEN =
  'evaluation-rules:v1:fac34faadedf923ec3d4cba327cce904ae5ed1cda804cb6ac50a4be22471510a'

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

function envFor(profile: Profile): NodeJS.ProcessEnv {
  return { [KEY]: JSON.stringify({ [profile]: { version: ALPHA2, enable: [...ENABLE] } }) }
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

interface ToolView {
  name: string
  execute(args: unknown, exec?: unknown): Promise<unknown>
}

interface HostFixture {
  profile: Profile
  ctx: HostContext
  fake: ReturnType<typeof createFakeContext>
  agents: Map<string, FixtureAgent>
  addMain(id: string): FixtureAgent
  addChild(id: string, rootId: string): FixtureAgent
  startSub(childId: string, rootId: string, runId: string): void
  endSub(childId: string, runId: string): void
  installDelegation(): void
  dispose(): void
}

function createHostFixture(profile: Profile): HostFixture {
  const fake = createFakeContext()
  const agents = new Map<string, FixtureAgent>()
  const roots = new WeakMap<object, FixtureAgent>()
  const listeners = new Map<string, Set<(event: unknown) => void>>()
  const providerInfo = { name: 'spawn', continuable: true, inheritsParentContext: false }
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
  const services = {
    agents: {
      get(id: string) {
        return agents.get(id)
      },
    },
    subagents: {
      rootOf(agent: FixtureAgent) {
        return roots.get(agent) ?? agent
      },
      getProvider(name: string) {
        return name === 'spawn' ? providerInfo : undefined
      },
    },
    on,
    effect,
  }
  const scope = {
    agents: services.agents,
    subagents: services.subagents,
    on,
    effect,
  }
  Object.assign(fake.ctx, {
    profileContext: { name: profile },
    inject(_deps: string[], attach: (scope: unknown) => void) {
      attach(scope)
    },
    on,
  })
  const fixture: HostFixture = {
    profile,
    ctx: fake.ctx as unknown as HostContext,
    fake,
    agents,
    addMain(id) {
      const agent: FixtureAgent = {
        id,
        options: { subagentDepth: 0 },
        session: { id, header: { id, origin: 'main', delegationDepth: 0 } },
      }
      agents.set(id, agent)
      roots.set(agent, agent)
      return agent
    },
    addChild(id, rootId) {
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
    startSub(childId, rootId, runId) {
      emit('subagent/start', {
        id: childId,
        parentSessionId: rootId,
        runId,
        local: true,
        provider: 'spawn',
      })
    },
    endSub(childId, runId) {
      emit('subagent/end', { id: childId, runId })
    },
    installDelegation() {
      installNativeDelegation(fake.ctx as unknown as HostContext)
    },
    dispose() {
      fake.dispose()
    },
  }
  fixtures.push(fixture)
  return fixture
}

function targetRef(revision: number) {
  return { id: RID_OBJ, kind: 'object' as const, revision, generation: 0 }
}

function entriesFor(revision: number) {
  return [
    { id: RID_OBJ, kind: 'object' as const, revision, generation: 0 },
    { id: RID_MESH, kind: 'mesh' as const, revision, generation: 0 },
  ]
}

function extractors() {
  return [{ extractor_id: 'observe-evaluated', version: '4.6' }]
}

function finishBundle(
  role: EvaluationEvidenceRole,
  id: string,
  payload: Record<string, unknown>,
  bindingFor: (digest: string) => EvaluationEvidenceBinding,
  acceptanceVersion: number,
): EvaluationEvidenceBundle {
  const payload_json = canonicalJson(payload)
  const digest = sha256Text(payload_json)
  const binding = bindingFor(digest)
  const record: EvidenceRecord = {
    id,
    kind: role === 'observation' ? 'observation' : 'receipt',
    ref: evaluationEvidenceRef(role, digest),
    digest,
    resources: binding.revisions.entries.map((entry) => ({
      resourceId: entry.id,
      kind: entry.kind,
      revision: entry.revision,
      generation: entry.generation,
    })),
    ruleVersion: packToken(binding.rule_version),
    acceptanceVersion,
    coverage: binding.coverage,
  }
  return {
    type: EVALUATION_EVIDENCE_TYPE,
    version: EVALUATION_EVIDENCE_VERSION,
    role,
    digest,
    payload_json,
    record,
    binding,
  }
}

function makeObservationBundle(
  id: string,
  acceptanceVersion: number,
  revision: number,
  content: string,
  entries = entriesFor(revision),
): EvaluationEvidenceBundle {
  const payload = {
    observation_id: id,
    target: entries[0],
    view: 'evaluated',
    revisions: { entries },
    digest: content,
    extractor: extractors()[0],
    coverage: { status: 'complete', covered: ['geometry'], gaps: [] },
    data: { counts: { vertices: 8, faces: 6, boundary_edges: 0 }, empty: false },
  }
  return finishBundle(
    'observation',
    id,
    payload,
    () => ({
      rule_version: PACK,
      revisions: { entries },
      extractor_versions: extractors(),
      coverage: 'complete',
      geometry_sha256: null,
      verdict_digest: null,
    }),
    acceptanceVersion,
  )
}

function makeVerdictBundle(
  id: string,
  acceptanceVersion: number,
  revision: number,
  entries = entriesFor(revision),
): EvaluationEvidenceBundle {
  const payload = {
    state: 'pass',
    rule_version: PACK,
    extractor_versions: extractors(),
    revisions: { entries },
    coverage: { status: 'complete', covered: ['geometry'], gaps: [] },
    results: [],
    findings: [],
    evidence: [],
    required_rules: ['topology.manifold'],
    required_coverage: ['geometry'],
  }
  return finishBundle(
    'verdict',
    id,
    payload,
    (digest) => ({
      rule_version: PACK,
      revisions: { entries },
      extractor_versions: extractors(),
      coverage: 'complete',
      geometry_sha256: null,
      verdict_digest: digest,
    }),
    acceptanceVersion,
  )
}

interface BackendState {
  response?: (value: ReturnType<typeof buildEvaluationReceipt>) => unknown
  revision: number
  calls: Array<{ args: Record<string, unknown>; exec: unknown }>
}

function buildEvaluationReceipt(
  taskId: string,
  acceptanceVersion: number,
  revision: number,
  entries = entriesFor(revision),
  salt = '',
) {
  const taskTag = createHash('sha256').update(taskId).digest('hex').slice(0, 8)
  const prefix = 'eval-' + taskTag + '-a' + acceptanceVersion + '-r' + revision + salt
  const content = sha256Text(
    JSON.stringify(['evaluated-geometry', revision, taskTag, acceptanceVersion]),
  )
  const geometry = makeObservationBundle(
    prefix + '-observation',
    acceptanceVersion,
    revision,
    content,
    entries,
  )
  const verdict = makeVerdictBundle(prefix + '-verdict', acceptanceVersion, revision, entries)
  const target = entries[0]
  return {
    version: 1,
    op: 'modeling_evaluate',
    ok: true,
    targets: [target],
    affected: [],
    persistence: null,
    failure: null,
    observations: [
      {
        target,
        view: 'evaluated',
        coverage: 'complete',
        revisions: Object.fromEntries(entries.map((ref) => [ref.id, ref.revision])),
        digest: content,
        data: {},
      },
    ],
    artifacts: [],
    domain: {
      ok: true,
      complete: true,
      committed: false,
      assessment: {
        task_id: taskId,
        acceptance_version: acceptanceVersion,
        geometry,
        verdict,
        delivery: 'released',
      },
    },
  }
}

/**
 * 仅模拟受监督读动作的后端输入：按当前真实修订返回评估回执，或对旧目标修订返回闭合失败。
 * 其余身份、作用域、账本和证据校验均走真实实现。
 */
function createReadBackend(state: BackendState): ModelingOpBinding {
  return {
    ops: ['modeling_evaluate'],
    render: () => [],
    async invoke(args, exec) {
      if (args.op !== 'modeling_evaluate') {
        return {
          version: 1,
          ok: false,
          op: String(args.op ?? ''),
          failure: { code: 'unsupported', scene_changed: false, recovery: 'rejected_before_write' },
        }
      }
      const modeling = asRecord(args.modeling)
      const target = asRecord(modeling.target)
      const taskId = String(modeling.task_id)
      const acceptanceVersion = Number(modeling.acceptance_version)
      state.calls.push({ args, exec })
      if (target.revision !== state.revision) {
        return {
          version: 1,
          op: 'modeling_evaluate',
          ok: false,
          targets: [],
          affected: [],
          failure: {
            code: 'modeling_revision_conflict',
            scene_changed: false,
            recovery: 'rejected_before_write',
          },
          domain: null,
        }
      }
      const result = buildEvaluationReceipt(taskId, acceptanceVersion, state.revision)
      return state.response ? state.response(result) : result
    },
  }
}

interface Stack {
  env: NodeJS.ProcessEnv
  backendState: BackendState
  runtime: ReturnType<typeof createEvaluationRuntime>
  merged: ModelingOpBinding
  tool: ToolView
}

function createStack(fixture: HostFixture, home: string): Stack {
  const env = envFor(fixture.profile)
  const workflow = workflowSelectors(fixture.profile, env)
  const selectors = operatorSelectors(fixture.profile, env)
  const backendState: BackendState = { revision: 1, calls: [] }
  const runtime = createEvaluationRuntime(
    fixture.profile,
    workflow,
    createReadBackend(backendState),
  )
  const bridge = createTaskInvokerBridge(fixture.ctx, home, selectors, runtime.resolver)
  expect(bridge).toBeDefined()
  const merged = mergeModelingOpBindings(bridge, runtime.kernel)
  expect(merged).toBeDefined()
  if (!merged) throw new Error('merged modeling binding missing')
  const gateway = {
    ensureReady: async () => ({
      ok: false,
      failure: { code: 'gateway_unreachable', root_cause: 'fixture has no gateway', fix: 'none' },
    }),
    endpoint: () => ({ port: 0 }),
  } as unknown as GatewayBinding
  // 任务账本走真实 blender_op 受信调用包装；评估读动作经合并后的 kernel 绑定直接进入真实 runtime。
  registerOp(fixture.ctx, gateway, bridge)
  const tool = fixture.fake.tools.find(
    (entry) => entry.name === 'blender_op',
  ) as unknown as ToolView
  expect(tool).toBeDefined()
  return { env, backendState, runtime, merged, tool }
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

async function callTask(
  tool: ToolView,
  op: string,
  modeling: Record<string, unknown>,
  agent: FixtureAgent,
): Promise<Record<string, unknown>> {
  const raw = await tool.execute(
    { op, modeling },
    { agent, signal: new AbortController().signal, callId: 'call-' + op },
  )
  return asRecord(raw)
}

function expectOk(receipt: Record<string, unknown>, op: string): Record<string, unknown> {
  expect(receipt.version).toBe(1)
  expect(receipt.ok).toBe(true)
  expect(receipt.op).toBe(op)
  expect(receipt.failure).toBeNull()
  return asRecord(receipt.domain)
}

function expectFailure(receipt: Record<string, unknown>, op: string, code: string): void {
  expect(receipt.version).toBe(1)
  expect(receipt.ok).toBe(false)
  expect(receipt.op).toBe(op)
  expect(receipt.failure).toEqual({
    code,
    scene_changed: false,
    recovery: 'rejected_before_write',
  })
}

function taskOf(receipt: Record<string, unknown>): Record<string, unknown> {
  return asRecord(asRecord(asRecord(receipt.domain)).task)
}

async function createRootTask(tool: ToolView, agent: FixtureAgent, goal: string): Promise<string> {
  const receipt = await callTask(
    tool,
    'modeling_task_create',
    { requirements: requirements(goal) },
    agent,
  )
  return String(taskOf(receipt).id)
}

async function createChildTask(
  tool: ToolView,
  agent: FixtureAgent,
  parentId: string,
  goal: string,
): Promise<string> {
  const receipt = await callTask(
    tool,
    'modeling_task_create',
    { requirements: requirements(goal), parent_id: parentId },
    agent,
  )
  expectOk(receipt, 'modeling_task_create')
  return String(taskOf(receipt).id)
}

async function readTask(
  tool: ToolView,
  taskId: string,
  agent: FixtureAgent,
): Promise<Record<string, unknown>> {
  const receipt = await callTask(tool, 'modeling_task_read', { task_id: taskId }, agent)
  expectOk(receipt, 'modeling_task_read')
  return taskOf(receipt)
}

function stateOf(task: Record<string, unknown>): Record<string, unknown> {
  return asRecord(task.state)
}

function evidenceOf(task: Record<string, unknown>): Array<Record<string, unknown>> {
  return task.evidence as Array<Record<string, unknown>>
}

async function evaluateTask(
  stack: Stack,
  taskId: string,
  agent: FixtureAgent,
  options: { version?: number; targetRevision?: number } = {},
): Promise<Record<string, unknown>> {
  const acceptanceVersion = options.version ?? 1
  const revision = options.targetRevision ?? stack.backendState.revision
  const raw = await stack.merged.invoke(
    {
      op: 'modeling_evaluate',
      session_id: SESSION,
      modeling: {
        target: targetRef(revision),
        task_id: taskId,
        acceptance_version: acceptanceVersion,
      },
    },
    { agent, signal: new AbortController().signal, callId: 'evaluate-' + taskId },
  )
  return asRecord(raw)
}

function expectEvaluation(receipt: Record<string, unknown>): {
  evidence: Record<string, unknown>
  verdictEvidence: Record<string, unknown>
} {
  expect(receipt.version).toBe(1)
  expect(receipt.ok).toBe(true)
  expect(receipt.op).toBe('modeling_evaluate')
  expect(receipt.failure).toBeNull()
  const domain = asRecord(receipt.domain)
  expect(domain.assessment).toBeUndefined()
  expect(JSON.stringify(receipt)).not.toContain('payload_json')
  const evaluation = asRecord(domain.evaluation)
  expect(evaluation).toMatchObject({
    delivery: 'released',
    verdict: 'pass',
    coverage: 'complete',
  })
  return {
    evidence: asRecord(evaluation.evidence),
    verdictEvidence: asRecord(evaluation.verdict_evidence),
  }
}

async function submitEvaluation(
  tool: ToolView,
  taskId: string,
  acceptanceVersion: number,
  evaluation: ReturnType<typeof expectEvaluation>,
  agent: FixtureAgent,
): Promise<{ observationId: string; verdictId: string }> {
  expect(evaluation.evidence.kind).toBe('observation')
  expect(evaluation.verdictEvidence.kind).toBe('receipt')
  for (const evidence of [evaluation.evidence, evaluation.verdictEvidence]) {
    const receipt = await callTask(
      tool,
      'modeling_task_evidence',
      { task_id: taskId, acceptance_version: acceptanceVersion, evidence },
      agent,
    )
    expectOk(receipt, 'modeling_task_evidence')
  }
  return {
    observationId: String(evaluation.evidence.id),
    verdictId: String(evaluation.verdictEvidence.id),
  }
}

function findProjectionNode(
  nodes: readonly ProjectionTaskNode[],
  taskId: string,
): ProjectionTaskNode | undefined {
  for (const node of nodes) {
    if (node.id === taskId) return node
    const found = findProjectionNode(node.children, taskId)
    if (found) return found
  }
  return undefined
}

function ledgerBytes(home: string, profile: Profile, rootId: string): Buffer {
  return readFileSync(resolveLedgerFile(home, profile, rootId))
}

const origin = '23232323-2323-4323-8323-232323232323'
const meshFault = { source: entriesFor(1)[1], failure_id: '34343434-3434-4343-8343-343434343434' }
const repairedMesh = { ...meshFault, receipt_id: '56565656-5656-4565-8565-565656565656' }

function recoveryStack(home: string) {
  const fixture = createHostFixture('web')
  const root = fixture.addMain(ROOT_ID)
  const stack = createStack(fixture, home)
  const { backendState, tool } = stack
  const target = targetRef(1)
  const evaluate = (task_id: string, session_id = SESSION) => {
    const exec = { agent: root, signal: new AbortController().signal, callId: 'supervised' }
    return EXEC_CTX.run({ caller: callerFromExec(exec), signal: exec.signal }, async () =>
      asRecord(
        await stack.merged.invoke(
          {
            op: 'modeling_evaluate',
            session_id,
            modeling: { target, task_id, acceptance_version: 1 },
          },
          exec,
        ),
      ),
    )
  }
  const fail = (pending: unknown[] = [meshFault]) => {
    const failure = { code: 'unsupported', scene_changed: false, recovery: 'needs_recovery' }
    backendState.response = () => ({
      version: 1,
      op: 'modeling_evaluate',
      ok: false,
      failure: { ...failure, scene_changed: 'unknown' },
      domain: {
        ok: false,
        committed: false,
        complete: false,
        failure,
        targets: [target],
        recovery_state: { scene_id: origin, session_id: SESSION, target, pending, resolved: [] },
      },
    })
  }
  const repair = (session_id = SESSION, scene_id = origin) => {
    backendState.response = (value) => ({
      ...value,
      domain: {
        ...value.domain,
        recovery_state: { scene_id, session_id, target, pending: [], resolved: [repairedMesh] },
      },
    })
  }
  const events = () => {
    const store = openLedgerStore(resolveLedgerFile(home, 'web', ROOT_ID))
    try {
      return store.read()
    } finally {
      store.close()
    }
  }
  const reopen = async (task_id: string) =>
    stateOf(
      taskOf(
        await callTask(
          tool,
          'modeling_task_reopen',
          { task_id, acceptance_version: 1, reason: '重新验收' },
          root,
        ),
      ),
    )
  const read = async (task: string) => stateOf(await readTask(tool, task, root))
  return { root, tool, evaluate, read, reopen, fail, repair, events, runtime: stack.runtime }
}

async function acceptedRecoveryTask() {
  const home = tempHome()
  const h = recoveryStack(home)
  const task = await createRootTask(h.tool, h.root, '车轮')
  const ids = await submitEvaluation(
    h.tool,
    task,
    1,
    expectEvaluation(await h.evaluate(task)),
    h.root,
  )
  expectOk(
    await callTask(
      h.tool,
      'modeling_task_complete',
      { task_id: task, acceptance_version: 1, evidence_ids: [ids.observationId, ids.verdictId] },
      h.root,
    ),
    'modeling_task_complete',
  )
  return { h, home, task }
}

it('keeps a detached archive readable without making stale records current or reusing a replaced provider', async () => {
  const { home, h, task } = await acceptedRecoveryTask()
  const scope = { profile: 'web' as const, sessionId: ROOT_ID, rootId: ROOT_ID }
  const { resolver } = h.runtime
  const old = resolver.providerFor(scope)!
  const submitted = h.events().find((e) => e.type === 'evidence/submitted')!
  const id = submitted.evidence.id
  expect(old.resolveEvidence(task, id)).toEqual(submitted.evidence)
  resolver.invalidateScene()
  const archived = old.resolveEvidence(task, id)
  expect(archived).toEqual(submitted.evidence)
  expect(old.currentResource(RID_OBJ)).toBeUndefined()
  expect(old.currentRuleVersion(task, 'observation')).toBeUndefined()
  archived!.resources[0].revision = 500
  expect(old.resolveEvidence(task, id)).toEqual(submitted.evidence)
  expect((await h.evaluate('second-task')).ok).toBe(true)
  const current = resolver.providerFor(scope)!
  expect(current.resolveEvidence(task, id)).toEqual(submitted.evidence)
  expect(current.resolveEvidence('second-task', id)).toBeUndefined()
  expect(current.currentRuleVersion(task, 'observation')).toBeUndefined()
  expect(old.resolveEvidence(task, id)).toBeUndefined()
  const projected = readTaskProjection({ home, scope, provider: current })
  expect(projected.ok && projected.snapshot.tree[0].status).toBe('stale_done')
  expect(
    resolver.providerFor({ ...scope, rootId: 'unrelated', sessionId: 'unrelated' }),
  ).toBeUndefined()
  resolver.invalidateScene()
  expect(old.resolveEvidence(task, id)).toBeUndefined()
  expect(current.resolveEvidence(task, id)).toEqual(submitted.evidence)
  resolver.clear()
  expect(current.resolveEvidence(task, id)).toBeUndefined()
  expect(resolver.providerFor(scope)).toBeUndefined()
})

it('requires independent proof of the earlier manual incident even after kernel recovery', async () => {
  const { h, task } = await acceptedRecoveryTask()
  expectOk(
    await callTask(
      h.tool,
      'modeling_task_progress',
      { task_id: task, acceptance_version: 1, state: 'needs_recovery', note: '独立事故' },
      h.root,
    ),
    'modeling_task_progress',
  )
  h.fail()
  await h.read(task)
  expect(h.events().filter((e) => e.type === 'task/needs-recovery')).toHaveLength(2)
  h.repair()
  expect((await h.reopen(task)).needs_recovery).toBe(true)
  expect(h.events().at(-1)).not.toHaveProperty('recovery')
  // An old database may contain the previously emitted, incomplete main receipt and an acceptance.
  const history = h.events()
  const latest = history.findLast((e) => e.type === 'task/needs-recovery')!
  const reopen = history.pop()!
  const accepted = history.find((e) => e.type === 'task/accepted')!
  const restored = deriveLedger([
    ...history,
    {
      ...reopen,
      type: 'task/reopened',
      taskId: task,
      reason: 'legacy',
      recovery: { failureEventId: latest.id, receiptId: repairedMesh.receipt_id },
    },
    { ...accepted, id: 'legacy-accepted', seq: history.length + 1 },
  ])
  expect(restored.tasks[task].needsRecovery).toBe(true)
})

it.each([false, true])(
  'persists the supervised failure before the next ledger call, cold runtime %s',
  async (cold) => {
    const { h, home, task } = await acceptedRecoveryTask()
    const active = cold ? recoveryStack(home) : h
    active.fail()
    expect((await active.evaluate(task)).ok).toBe(false)
    expect(active.events().filter((e) => e.type === 'task/needs-recovery')).toHaveLength(1)
    active.runtime.resolver.clear()
    const restarted = recoveryStack(home)
    expect((await restarted.evaluate(task)).ok).toBe(true)
    expect(await restarted.read(task)).toMatchObject({
      needs_recovery: true,
      done: false,
      stale_done: true,
    })
    expect((await restarted.reopen(task)).needs_recovery).toBe(true)
  },
)

it('validates scene lineage on authorized Blender session replacement', async () => {
  const { h, home, task } = await acceptedRecoveryTask()
  h.fail()
  expect((await h.read(task)).needs_recovery).toBe(true)
  const second = recoveryStack(home)
  second.repair('scene-B')
  expect((await second.evaluate(task, 'scene-B')).ok).toBe(true)
  expect((await second.reopen(task)).needs_recovery).toBe(false)
  expect(second.events().at(-1)).toMatchObject({ recovery: { receiptId: repairedMesh.receipt_id } })
})

it('rejects a matching incident from another scene even on the original session', async () => {
  const { h, task } = await acceptedRecoveryTask()
  h.fail()
  expect((await h.read(task)).needs_recovery).toBe(true)
  h.repair(SESSION, '98989898-9898-4898-8898-989898989898')
  expect((await h.reopen(task)).needs_recovery).toBe(true)
})

it('keeps the known incidents when a new dependency is also tainted', async () => {
  const { h, task } = await acceptedRecoveryTask()
  const modifier = {
    id: '67676767-6767-4767-8767-676767676767',
    kind: 'modifier',
    revision: 1,
    generation: 0,
  }
  h.fail([
    meshFault,
    { source: targetRef(1), failure_id: '89898989-8989-4989-8989-898989898989' },
    { source: modifier, failure_id: '12121212-1212-4121-8121-121212121212' },
  ])
  expect((await h.read(task)).needs_recovery).toBe(true)
  const flags = h.events().filter((e) => e.type === 'task/needs-recovery')
  expect(flags.length).toBeGreaterThanOrEqual(2)
  const scope = { profile: 'web' as const, sessionId: ROOT_ID, rootId: ROOT_ID }
  expect(h.runtime.resolver.providerFor(scope)?.recoveryState?.(modifier.id)?.status).toBe(
    'needs_recovery',
  )
  h.repair()
  expect((await h.reopen(task)).needs_recovery).toBe(true)
})

it('ignores the superseded object after a clean reopen', async () => {
  const { h, task } = await acceptedRecoveryTask()
  expect((await h.reopen(task)).needs_recovery).toBe(false)
  h.fail()
  expect((await h.read(task)).needs_recovery).toBe(false)
  expect(h.events().filter((e) => e.type === 'task/needs-recovery')).toHaveLength(0)
})

it('records supervised dependency failures once and only reopens against the matching kernel proof', async () => {
  const home = tempHome()
  const fixture = createHostFixture('web')
  const root = fixture.addMain(ROOT_ID)
  const stack = createStack(fixture, home)
  const { tool, backendState, runtime } = stack
  const task = await createRootTask(tool, root, '车轮')
  const evidence = expectEvaluation(await evaluateTask(stack, task, root))
  const ids = await submitEvaluation(tool, task, 1, evidence, root)
  const target = { task_id: task, acceptance_version: 1 }
  const complete = { ...target, evidence_ids: [ids.observationId, ids.verdictId] }
  expectOk(await callTask(tool, 'modeling_task_complete', complete, root), 'modeling_task_complete')
  const incident = { source: entriesFor(1)[1], failure_id: '12121212-1212-4121-8121-121212121212' }
  const other = { ...incident, failure_id: '34343434-3434-4343-8343-343434343434' }
  const binding = { session_id: SESSION, target: targetRef(1) }
  const failure = { code: 'unsupported', scene_changed: false, recovery: 'needs_recovery' }
  const fail = (pending: (typeof incident)[]) => ({
    version: 1,
    op: 'modeling_evaluate',
    ok: false,
    failure: { ...failure, scene_changed: 'unknown' },
    domain: {
      ok: false,
      committed: false,
      complete: false,
      failure,
      targets: [binding.target],
      recovery_state: { ...binding, pending, resolved: [] },
    },
  })
  const read = async () => stateOf(await readTask(tool, task, root))
  const reopen = async () =>
    stateOf(
      taskOf(await callTask(tool, 'modeling_task_reopen', { ...target, reason: '复核' }, root)),
    )
  const events = () => {
    const store = openLedgerStore(resolveLedgerFile(home, 'web', ROOT_ID))
    try {
      return store.read()
    } finally {
      store.close()
    }
  }
  const scope = { profile: 'web' as const, sessionId: ROOT_ID, rootId: ROOT_ID }
  backendState.response = () =>
    fail([{ ...incident, source: { ...incident.source, generation: 4 } }])
  expect(await read()).toMatchObject({ needs_recovery: false, done: false })
  expect(events().some((e) => e.type === 'task/needs-recovery')).toBe(false)
  backendState.response = () => fail([incident])
  const failed = await evaluateTask(stack, task, root)
  expect(failed.ok).toBe(false)
  expect(asRecord(failed.domain).recovery_state).toBeUndefined()
  const projected = readTaskProjection({
    home,
    scope,
    provider: runtime.resolver.providerFor(scope),
  })
  expect(projected.ok && projected.snapshot.tree[0].status).toBe('needs_recovery')
  expect(await read()).toMatchObject({ needs_recovery: true, done: false, stale_done: true })
  expect((await read()).needs_recovery).toBe(true)
  const failures = () => events().filter((e) => e.type === 'task/needs-recovery')
  expect(failures()).toHaveLength(1)
  expect(runtime.resolver.providerFor(scope)?.recoveryState?.(RID_MESH)?.status).toBe(
    'needs_recovery',
  )
  expect(runtime.resolver.providerFor({ ...scope, profile: 'desktop' })).toBeUndefined()
  // Both incidents must be recorded while the original evidence is still active.
  backendState.response = () => fail([incident, other])
  expect((await read()).needs_recovery).toBe(true)
  expect(failures()).toHaveLength(2)
  backendState.response = undefined
  expect((await reopen()).needs_recovery).toBe(true)
  const proof = { ...incident, receipt_id: '56565656-5656-4565-8565-565656565656' }
  const repaired =
    (resolved: (typeof proof)[], session = SESSION) =>
    (value: ReturnType<typeof buildEvaluationReceipt>) => ({
      ...value,
      domain: {
        ...value.domain,
        recovery_state: { ...binding, session_id: session, pending: [], resolved },
      },
    })
  backendState.response = repaired([proof], 'another-session')
  expect((await reopen()).needs_recovery).toBe(true)
  backendState.response = () => fail([incident, other])
  expect((await read()).needs_recovery).toBe(true)
  expect(failures()).toHaveLength(2)
  backendState.response = repaired([proof])
  expect((await reopen()).needs_recovery).toBe(true)
  const second = { ...other, receipt_id: '78787878-7878-4787-8787-787878787878' }
  backendState.response = repaired([second])
  expect((await reopen()).needs_recovery).toBe(true)
  backendState.response = repaired([proof, second])
  expect(await reopen()).toMatchObject({ needs_recovery: false, done: false, stale_done: true })
  expect(events().at(-1)).toMatchObject({
    type: 'task/reopened',
    recovery: {
      failureEventId: failures()[1].id,
      receiptId: second.receipt_id,
      prior: [{ failureEventId: failures()[0].id, receiptId: proof.receipt_id }],
    },
  })
  const held = runtime.resolver.providerFor(scope)
  const firstId = failures()[0].id
  expect(held?.verifiedRecovery?.(task, firstId)?.receiptId).toBe(proof.receipt_id)
  expect(held?.verifiedRecovery?.('other', firstId)).toBeUndefined()
  expect((await callTask(tool, 'modeling_task_complete', complete, root)).ok).toBe(false)
  expect(held?.verifiedRecovery?.(task, firstId)).toBeUndefined()
  backendState.response = undefined
  backendState.revision = 2
  binding.target = targetRef(2)
  await submitEvaluation(
    tool,
    task,
    1,
    expectEvaluation(await evaluateTask(stack, task, root)),
    root,
  )
  backendState.response = () =>
    fail([{ source: entriesFor(2)[1], failure_id: '90909090-9090-4090-8090-909090909090' }])
  expect((await read()).needs_recovery).toBe(true)
  backendState.response = repaired([proof, second])
  expect((await reopen()).needs_recovery).toBe(true)
  runtime.resolver.clear()
  expect((await read()).needs_recovery).toBe(true)
})

// Same two real Node processes for the portable fixture and the captured Blender domains.
function processDomains(): Record<string, unknown> {
  if (process.env.MODELING_RECOVERY_WIRE === '1') {
    const result = spawnSync(
      process.execPath,
      ['scripts/modeling-bpy-fixture.mjs', 'tests/integration/blender/modeling/failure_taint.py'],
      {
        cwd: pkgPath(),
        encoding: 'utf8',
        windowsHide: true,
        timeout: 45000,
        maxBuffer: 8 * 1024 * 1024,
      },
    )
    expect(result.status, result.error?.message ?? result.stderr).toBe(0)
    expect(result.stdout).toContain('PASS failure_taint.py (Blender 4.2.23)')
    const marker = 'RECOVERY_WIRE '
    const lines = result.stdout.split(/\r?\n/).filter((line) => line.startsWith(marker))
    expect(lines).toHaveLength(1)
    const domains = asRecord(JSON.parse(lines[0].slice(marker.length)))
    expect(Object.keys(domains)).toHaveLength(17)
    return domains
  }
  const refs = (name: string, revision = 1) => {
    const entries = entriesFor(1)
    entries[0].id =
      name === 'A'
        ? RID_OBJ
        : name === 'B'
          ? '12121212-2222-4333-8444-555555555555'
          : '13131313-2222-4333-8444-555555555555'
    if (name === 'C') entries[1].id = '23232323-3333-4444-8555-666666666666'
    entries[1].revision = revision
    return entries
  }
  const wire: Record<string, unknown> = {}
  const clean = (tag: string, name: string, task = 'wheel', version = 1, mesh = 1) => {
    const r = buildEvaluationReceipt(task, version, 1, refs(name, mesh), '-' + tag)
    const domain = {
      ...r.domain,
      targets: r.targets,
      observations: r.observations,
      failure: null,
      affected: [],
      artifacts: [],
    }
    wire[tag] = domain
    return domain
  }
  for (const key of 'ABC') clean('clean' + key, key)
  clean('spare', 'B', 'spare')
  clean('otherVersion', 'A', 'wheel', 2)
  clean('advanced', 'A', 'wheel', 1, 2)
  const issue = (
    tag: string,
    name: string,
    source: ReturnType<typeof refs>[number],
    failure_id: string,
    repair: string,
    receipt_id: string,
  ) => {
    const target = refs(name)[0]
    const incident = { source, failure_id }
    const scope = { scene_id: origin, target }
    const failure = { code: 'unsupported', scene_changed: false, recovery: 'needs_recovery' }
    wire[tag] = {
      ok: false,
      committed: false,
      complete: false,
      targets: [target],
      failure,
      recovery_state: { ...scope, session_id: 'scene-A', pending: [incident], resolved: [] },
    }
    wire[repair] = {
      ...clean(repair, name),
      recovery_state: {
        ...scope,
        session_id: 'scene-B',
        pending: [],
        resolved: [{ ...incident, receipt_id }],
      },
    }
  }
  for (const key of 'AB')
    issue(
      'shared' + key,
      key,
      refs(key)[1],
      meshFault.failure_id,
      'fixed' + key,
      repairedMesh.receipt_id,
    )
  issue(
    'advancedFail',
    'A',
    refs('A', 2)[1],
    meshFault.failure_id,
    'advancedFixed',
    repairedMesh.receipt_id,
  )
  issue(
    'splitA',
    'A',
    refs('A')[0],
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'repairA',
    'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  )
  issue(
    'splitC',
    'C',
    refs('C')[0],
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    'repairC',
    'cccc1111-cccc-4ccc-8ccc-cccccccccccc',
  )
  wire.fixedSpare = {
    ...clean('fixedSpare', 'B', 'spare'),
    recovery_state: asRecord(wire.fixedB).recovery_state,
  }
  return wire
}

const ledgerProcess = String.raw`
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const load = (m) => import(pathToFileURL(path.resolve('lib', m + '.js')))
const { createEvaluationRuntime } = await load('modeling/tasks/evaluation-runtime')
const { createTaskInvokerBridge } = await load('modeling/tasks/invoker-bridge')
const { openLedgerStore } = await load('modeling/tasks/store')
const { createTaskLedgerService } = await load('modeling/tasks/service')
const { resolveLedgerFile } = await load('modeling/tasks/ledger-path')
const { deriveLedger } = await load('modeling/tasks/reducer')
const { classifyOutcome } = await load('modeling/operators/receipt')
const { EXEC_CTX, callerFromExec } = await load('host/exec-context')
const { workflowSelectors, operatorSelectors } = await load('modeling/rollout')
const wire = JSON.parse(readFileSync(0, 'utf8')),
  op = 'modeling_evaluate',
  id = 'root'
const agent = { id, session: { id, header: { id } } },
  exec = { agent, signal: new AbortController().signal }
const env = {
  DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({
    web: { version: '0.4.0-alpha.2', enable: ['4.1', '4.2', '3.6', '3.7', '4.9', '4.10', '6.9'] },
  }),
}

const run = (fn) => EXEC_CTX.run({ caller: callerFromExec(exec), signal: exec.signal }, fn)
function connect(name) {
  const home = path.join(process.argv[1], name),
    file = resolveLedgerFile(home, 'web', id),
    records = new Map()
  let session = 'scene-A',
    allowed = true
  const ctx = {
    profileContext: { name: 'web' },
    inject: (_, register) =>
      register({
        agents: { get: (key) => (allowed && key === id ? agent : undefined) },
        subagents: { rootOf: (a) => a },
      }),
  }
  const use = (...tags) => {
    for (const tag of tags) {
      const d = structuredClone(wire[tag])
      session = d.recovery_state?.session_id ?? 'scene-A'
      records.set(d.targets[0].id, d)
    }
  }
  const transport = {
    ops: [op],
    invoke: async (args) => {
      const target = args.modeling.target,
        domain = records.get(target.id)
      assert.equal(args.session_id, session)
      assert.deepEqual(domain.targets, [target])
      if (name === 'revoked' && !domain.ok)
        queueMicrotask(() =>
          queueMicrotask(() => {
            allowed = false
          }),
        )
      return classifyOutcome({
        op,
        tier: 'blender-session',
        effect: 'read',
        request: { read: { targets: [target], view: 'evaluated' } },
        context: {},
        domain,
      })
    },
  }
  const runtime = createEvaluationRuntime('web', workflowSelectors('web', env), transport)
  const bridge = createTaskInvokerBridge(ctx, home, operatorSelectors('web', env), runtime.resolver)
  const ev = (key, task_id = 'wheel', acceptance_version = 1) =>
    run(() =>
      runtime.kernel.invoke(
        {
          op,
          session_id: session,
          modeling: { task_id, acceptance_version, target: wire['clean' + key].targets[0] },
        },
        exec,
      ),
    )
  const act = (action, extra = {}, task_id = 'wheel') =>
    run(() =>
      bridge.invoke(
        {
          op: 'modeling_task_' + action,
          modeling: action === 'read' ? { task_id } : { task_id, acceptance_version: 1, ...extra },
        },
        exec,
      ),
    )
  async function submit(keys, task = 'wheel') {
    const ids = []
    for (const key of keys) {
      const result = await ev(key, task)
      assert.ok(result.ok)
      const evidence = result.domain.evaluation.evidence
      const saved = await act('evidence', { evidence }, task)
      if (!saved.ok) return false
      ids.push(evidence.id)
    }
    return (await act('complete', { evidence_ids: ids }, task)).ok
  }
  async function init(keys) {
    mkdirSync(path.dirname(file), { recursive: true })
    const store = openLedgerStore(file)
    try {
      const service = createTaskLedgerService(store)
      for (const taskId of ['wheel', 'spare'])
        service.createTask(
          { id, role: 'main' },
          {
            taskId,
            title: taskId,
            parentTaskId: taskId === 'wheel' ? null : 'wheel',
            required: false,
            order: 0,
            acceptance: {
              version: 1,
              parentVersion: null,
              source: 'user-request',
              reason: 'fixture',
              criteria: ['mesh'],
            },
          },
        )
    } finally {
      store.close()
    }
    use(...[...keys].map((k) => 'clean' + k))
    assert.ok(await submit(keys))
  }
  function legacy() {
    // Recreate the previous on-disk per-target IDs for a single authentic incident.
    const store = openLedgerStore(file)
    try {
      for (const key of 'AB') {
        const state = wire['shared' + key].recovery_state,
          incident = state.pending[0],
          s = incident.source
        const tuple = [
          'web',
          id,
          ['scene', state.scene_id],
          'wheel',
          state.target.id,
          s.id,
          s.kind,
          s.generation,
          s.revision,
          incident.failure_id,
        ]
        const event = 'kernel.' + createHash('sha256').update(JSON.stringify(tuple)).digest('hex')
        store.append({
          seq: store.read().length,
          id: event,
          at: Date.now(),
          actor: { id, role: 'main' },
          taskId: 'wheel',
          type: 'task/needs-recovery',
          reason: 'previous target row',
        })
      }
    } finally {
      store.close()
    }
  }
  function state(task = 'wheel') {
    const store = openLedgerStore(file)
    try {
      const all = store.read(),
        t = deriveLedger(all).tasks[task],
        hits = t.history.filter((e) => e.type === 'task/needs-recovery')
      return {
        pending: t.needsRecovery,
        hits: hits.length,
        reasons: hits.map((e) => e.reason),
        ids: hits.map((e) => e.id),
      }
    } finally {
      store.close()
    }
  }
  return {
    use,
    ev,
    act,
    submit,
    init,
    state,
    records,
    legacy,
    reopen: async (task = 'wheel') => {
      const r = await act('reopen', { reason: 'review' }, task)
      assert.ok(r.ok)
      return r.domain.task.state.needs_recovery
    },
  }
}
const report = { pid: process.pid }
for (const [name, keys] of Object.entries({
  race: 'AC',
  sequence: 'AC',
  reused: 'AC',
  hot: 'A',
  cold: 'A',
  version: 'A',
  shared: 'AB',
  separate: 'A',
  manual: 'A',
  legacy: 'AB',
  revoked: 'A',
})) {
  let h = connect(name)
  if (process.argv[2] === 'publish') {
    await h.init(keys)
    if (name === 'legacy') h.legacy()
    if (name === 'manual')
      assert.ok((await h.act('progress', { state: 'needs_recovery', note: 'manual' })).ok)
    if (name === 'separate') {
      h.use('spare')
      assert.ok(await h.submit('B', 'spare'))
    }
    if (keys === 'AC') {
      h.use('splitA', 'splitC')
      const pair =
        name === 'race' ? await Promise.all([h.ev('A'), h.ev('C')]) : [await h.ev('A'), await h.ev('C')]
      for (const r of pair) assert.equal(r.failure.recovery, 'needs_recovery')
    } else if (name === 'hot' || name === 'cold') {
      h.use('advanced')
      assert.ok((await h.ev('A')).ok)
      if (name === 'cold') h = connect(name)
      h.use('advancedFail')
      assert.equal((await h.ev('A')).failure.recovery, 'needs_recovery')
    } else {
      if (name === 'version') {
        h.use('otherVersion')
        assert.ok((await h.ev('A', 'wheel', 2)).ok)
      }
      h.use('sharedA', 'sharedB')
      if (name === 'shared' || name === 'separate' || name === 'legacy')
        assert.ok((await h.act('read')).ok)
      else assert.equal((await h.ev('A')).failure.recovery, 'needs_recovery')
    }
    report[name] = h.state()
    if (name === 'separate') report.spare = h.state('spare')
  } else {
    if (name === 'revoked') {
      report[name] = h.state().pending
      continue
    }
    if (name === 'hot' || name === 'cold' || name === 'version') {
      h.use('cleanA')
      assert.ok((await h.ev('A')).ok)
      report[name] = h.state().pending
      continue
    }
    const check = name === 'race' ? 'C' : keys
    h.use(...[...check].map((k) => (keys === 'AC' ? 'repair' : 'fixed') + k))
    if (name === 'reused')
      h.records.get(wire.cleanC.targets[0].id).recovery_state.resolved[0].receipt_id =
        wire.repairA.recovery_state.resolved[0].receipt_id
    for (const key of check) assert.ok((await h.ev(key)).ok)
    const pending = await h.reopen()
    const done = await h.submit(check)
    report[name] = { pending, done }
    if (name === 'separate') {
      assert.equal(h.state('spare').pending, true)
      h.use('fixedSpare')
      assert.ok((await h.ev('B', 'spare')).ok)
      report.spare = { pending: await h.reopen('spare'), done: await h.submit('B', 'spare') }
    }
  }
}
console.log(JSON.stringify(report))
`

it('persists concurrent independent failures, shares only the same incident, and survives a real Node restart', () => {
  const home = tempHome(),
    domains = processDomains()
  const run = (stage: string) => {
    const p = spawnSync(
      process.execPath,
      ['--input-type=module', '--eval', ledgerProcess, home, stage],
      {
        cwd: pkgPath(),
        input: JSON.stringify(domains),
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30000,
      },
    )
    expect(p.status, p.error?.message ?? p.stderr).toBe(0)
    return asRecord(JSON.parse(p.stdout))
  }
  const published = run('publish'),
    checked = run('restart')
  expect(published.pid).not.toEqual(checked.pid)
  if (process.env.MODELING_RECOVERY_WIRE === '1')
    console.info('Blender 4.2.23 supervised ledger', {
      domains: Object.keys(domains).length,
      processes: [published.pid, checked.pid],
      race: checked.race,
      shared: checked.shared,
      legacy: checked.legacy,
      revoked: published.revoked,
    })
  expect(published.revoked).toMatchObject({ pending: false, hits: 0 })
  expect(checked.revoked).toBe(false)
  for (const name of ['race', 'sequence', 'reused', 'manual', 'legacy'])
    expect.soft(published[name], name).toMatchObject({ pending: true, hits: 2 })
  for (const name of ['hot', 'cold', 'version', 'shared', 'separate', 'spare'])
    expect.soft(published[name], name).toMatchObject({ pending: true, hits: 1 })
  for (const name of ['cleanA', 'cleanB'])
    expect
      .soft(JSON.stringify(published.shared))
      .toContain(String(asRecord((asRecord(domains[name]).targets as unknown[])[0]).id))
  expect.soft(asRecord(published.separate).ids).not.toEqual(asRecord(published.spare).ids)
  for (const name of ['race', 'reused', 'manual'])
    expect.soft(checked[name], name).toEqual({ pending: true, done: false })
  for (const name of ['hot', 'cold', 'version']) expect.soft(checked[name], name).toBe(true)
  for (const name of ['sequence', 'shared', 'separate', 'spare', 'legacy'])
    expect.soft(checked[name], name).toEqual({ pending: false, done: true })
}, 60000)

afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.dispose()
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe('evaluation evidence reopen end-to-end fixture (not formal dual-end product acceptance)', () => {
  it.each(['web', 'desktop'] as const)(
    'completes child, rolls up parent, refuses stale and revoked calls, reopens, re-evaluates a new version and retains history (%s)',
    async (profile) => {
      const home = tempHome()
      const fixture = createHostFixture(profile)
      fixture.installDelegation()
      const root = fixture.addMain(ROOT_ID)
      const sub = fixture.addChild(SUB_ID, ROOT_ID)
      fixture.startSub(SUB_ID, ROOT_ID, 'run-1')
      const stack = createStack(fixture, home)
      const { tool } = stack
      const ledger = resolveLedgerFile(home, profile, ROOT_ID)
      expect(packToken(PACK)).toBe(REAL_BLENDER_RULE_TOKEN)

      const parentId = await createRootTask(tool, root, '父任务：车体总装')
      const childId = await createChildTask(tool, root, parentId, '子任务：车壳建模')
      expectOk(
        await callTask(
          tool,
          'modeling_task_assign',
          { task_id: childId, acceptance_version: 1, assignee: SUB_ID },
          root,
        ),
        'modeling_task_assign',
      )

      // 子卡：受信 sub 调用真实评估读动作并提交证据，主会话完成子卡。
      const childEval1 = expectEvaluation(await evaluateTask(stack, childId, sub, { version: 1 }))
      const childIds1 = await submitEvaluation(tool, childId, 1, childEval1, sub)
      const childBeforeComplete = await readTask(tool, childId, root)
      expect(stateOf(childBeforeComplete)).toMatchObject({ done: false, stale_done: false })
      expect(evidenceOf(childBeforeComplete).map((item) => item.id)).toEqual([
        childIds1.observationId,
        childIds1.verdictId,
      ])
      expect(evidenceOf(childBeforeComplete).every((item) => item.fresh === true)).toBe(true)

      const parentEval1 = expectEvaluation(
        await evaluateTask(stack, parentId, root, { version: 1 }),
      )
      const parentIds1 = await submitEvaluation(tool, parentId, 1, parentEval1, root)
      const parentBeforeChild = await readTask(tool, parentId, root)
      expect(stateOf(parentBeforeChild)).toMatchObject({ done: false, stale_done: false })
      const bytesBeforeBlocked = ledgerBytes(home, profile, ROOT_ID)
      const blockedParent = await callTask(
        tool,
        'modeling_task_complete',
        {
          task_id: parentId,
          acceptance_version: 1,
          evidence_ids: [parentIds1.observationId, parentIds1.verdictId],
        },
        root,
      )
      expectFailure(blockedParent, 'modeling_task_complete', 'modeling_task_blocked')
      expect(ledgerBytes(home, profile, ROOT_ID).equals(bytesBeforeBlocked)).toBe(true)

      expectOk(
        await callTask(
          tool,
          'modeling_task_complete',
          {
            task_id: childId,
            acceptance_version: 1,
            evidence_ids: [childIds1.observationId, childIds1.verdictId],
          },
          root,
        ),
        'modeling_task_complete',
      )
      expectOk(
        await callTask(
          tool,
          'modeling_task_complete',
          {
            task_id: parentId,
            acceptance_version: 1,
            evidence_ids: [parentIds1.observationId, parentIds1.verdictId],
          },
          root,
        ),
        'modeling_task_complete',
      )
      const childDone1 = await readTask(tool, childId, root)
      const parentDone1 = await readTask(tool, parentId, root)
      expect(stateOf(childDone1)).toMatchObject({ done: true, stale_done: false })
      expect(stateOf(parentDone1)).toMatchObject({ done: true, stale_done: false })
      expect(stateOf(parentDone1).unmet_children).toEqual([])

      // 权限撤回：结束真实委派后，旧 sub 身份不能评估、推进或再提交；重新委派后才恢复。
      fixture.endSub(SUB_ID, 'run-1')
      const bytesRevoked = ledgerBytes(home, profile, ROOT_ID)
      const revokedEval = await evaluateTask(stack, childId, sub, { version: 1 })
      expectFailure(revokedEval, 'modeling_evaluate', 'caller_identity_required')
      const revokedProgress = await callTask(
        tool,
        'modeling_task_progress',
        { task_id: childId, acceptance_version: 1, state: 'in_progress', note: '越权推进' },
        sub,
      )
      expectFailure(revokedProgress, 'modeling_task_progress', 'scope_forbidden')
      const revokedEvidence = await callTask(
        tool,
        'modeling_task_evidence',
        { task_id: childId, acceptance_version: 1, evidence: childEval1.evidence },
        sub,
      )
      expectFailure(revokedEvidence, 'modeling_task_evidence', 'scope_forbidden')
      expect(ledgerBytes(home, profile, ROOT_ID).equals(bytesRevoked)).toBe(true)
      fixture.startSub(SUB_ID, ROOT_ID, 'run-2')

      // 真实修订推进：旧证据与旧目标修订被拒绝；重新观察后再次完成。
      stack.backendState.revision = 2
      const childStale = await readTask(tool, childId, root)
      const parentStale = await readTask(tool, parentId, root)
      expect(stateOf(childStale)).toMatchObject({ done: false, stale_done: true })
      expect(stateOf(parentStale)).toMatchObject({ done: false, stale_done: true })
      expect(evidenceOf(childStale).every((item) => item.fresh === false)).toBe(true)
      expect(evidenceOf(parentStale).every((item) => item.fresh === false)).toBe(true)
      const bytesStale = ledgerBytes(home, profile, ROOT_ID)
      const staleChildComplete = await callTask(
        tool,
        'modeling_task_complete',
        {
          task_id: childId,
          acceptance_version: 1,
          evidence_ids: [childIds1.observationId, childIds1.verdictId],
        },
        root,
      )
      expectFailure(staleChildComplete, 'modeling_task_complete', 'modeling_evidence_missing')
      const staleParentComplete = await callTask(
        tool,
        'modeling_task_complete',
        {
          task_id: parentId,
          acceptance_version: 1,
          evidence_ids: [parentIds1.observationId, parentIds1.verdictId],
        },
        root,
      )
      expectFailure(staleParentComplete, 'modeling_task_complete', 'modeling_task_blocked')
      const staleEval = await evaluateTask(stack, childId, sub, {
        version: 1,
        targetRevision: 1,
      })
      expect(staleEval.ok).toBe(false)
      expect(asRecord(staleEval.failure).code).toBe('modeling_revision_conflict')
      expect(ledgerBytes(home, profile, ROOT_ID).equals(bytesStale)).toBe(true)

      const callsBeforeRecheck = stack.backendState.calls.length
      const childEval2 = expectEvaluation(await evaluateTask(stack, childId, sub, { version: 1 }))
      const childIds2 = await submitEvaluation(tool, childId, 1, childEval2, sub)
      expect(childIds2.observationId).not.toBe(childIds1.observationId)
      expect(stack.backendState.calls.length).toBeGreaterThan(callsBeforeRecheck)
      const lastRecheck = stack.backendState.calls[stack.backendState.calls.length - 1]!
      expect(asRecord((lastRecheck.exec as { agent?: unknown })?.agent).id).toBe(SUB_ID)

      const parentEval2 = expectEvaluation(
        await evaluateTask(stack, parentId, root, { version: 1 }),
      )
      const parentIds2 = await submitEvaluation(tool, parentId, 1, parentEval2, root)
      expectOk(
        await callTask(
          tool,
          'modeling_task_complete',
          {
            task_id: childId,
            acceptance_version: 1,
            evidence_ids: [childIds2.observationId, childIds2.verdictId],
          },
          root,
        ),
        'modeling_task_complete',
      )
      expectOk(
        await callTask(
          tool,
          'modeling_task_complete',
          {
            task_id: parentId,
            acceptance_version: 1,
            evidence_ids: [parentIds2.observationId, parentIds2.verdictId],
          },
          root,
        ),
        'modeling_task_complete',
      )
      const childDone2 = await readTask(tool, childId, root)
      const parentDone2 = await readTask(tool, parentId, root)
      expect(stateOf(childDone2)).toMatchObject({ done: true, stale_done: false })
      expect(stateOf(parentDone2)).toMatchObject({ done: true, stale_done: false })

      // 主重开：旧证据与父汇总立即失效，旧证不能再次完成。
      const reopenReason = '需要主会话复核'
      expectOk(
        await callTask(
          tool,
          'modeling_task_reopen',
          { task_id: childId, acceptance_version: 1, reason: reopenReason },
          root,
        ),
        'modeling_task_reopen',
      )
      const childReopened = await readTask(tool, childId, root)
      const parentAfterReopen = await readTask(tool, parentId, root)
      expect(stateOf(childReopened)).toMatchObject({ done: false, stale_done: true })
      expect(stateOf(childReopened).stale_reasons).toContain('reopened')
      expect(stateOf(parentAfterReopen)).toMatchObject({ done: false, stale_done: true })
      expect(stateOf(parentAfterReopen).stale_reasons).toContain('children-not-fresh')
      const bytesReopened = ledgerBytes(home, profile, ROOT_ID)
      const reopenedParentComplete = await callTask(
        tool,
        'modeling_task_complete',
        {
          task_id: parentId,
          acceptance_version: 1,
          evidence_ids: [parentIds2.observationId, parentIds2.verdictId],
        },
        root,
      )
      expectFailure(reopenedParentComplete, 'modeling_task_complete', 'modeling_task_blocked')
      const reopenedChildComplete = await callTask(
        tool,
        'modeling_task_complete',
        {
          task_id: childId,
          acceptance_version: 1,
          evidence_ids: [childIds2.observationId, childIds2.verdictId],
        },
        root,
      )
      expectFailure(reopenedChildComplete, 'modeling_task_complete', 'modeling_evidence_missing')
      expect(ledgerBytes(home, profile, ROOT_ID).equals(bytesReopened)).toBe(true)

      // 新版本评估：主会话修订验收版本后，旧证过期；重新评估、提交并完成，父汇总恢复。
      const revised = await callTask(
        tool,
        'modeling_task_revise',
        {
          task_id: childId,
          acceptance_version: 1,
          requirements: requirements('子任务：车壳建模 v2'),
          reason: '验收版本升级',
          source: '用户补充要求',
        },
        root,
      )
      expect(taskOf(revised).acceptance_version).toBe(2)
      const bytesBeforeV2 = ledgerBytes(home, profile, ROOT_ID)
      const oldEvidenceV2Complete = await callTask(
        tool,
        'modeling_task_complete',
        {
          task_id: childId,
          acceptance_version: 2,
          evidence_ids: [childIds2.observationId, childIds2.verdictId],
        },
        root,
      )
      expectFailure(oldEvidenceV2Complete, 'modeling_task_complete', 'modeling_evidence_missing')
      expect(ledgerBytes(home, profile, ROOT_ID).equals(bytesBeforeV2)).toBe(true)

      const childEvalV2 = expectEvaluation(await evaluateTask(stack, childId, sub, { version: 2 }))
      const childIdsV2 = await submitEvaluation(tool, childId, 2, childEvalV2, sub)
      expect(childIdsV2.observationId).not.toBe(childIds2.observationId)
      expectOk(
        await callTask(
          tool,
          'modeling_task_complete',
          {
            task_id: childId,
            acceptance_version: 2,
            evidence_ids: [childIdsV2.observationId, childIdsV2.verdictId],
          },
          root,
        ),
        'modeling_task_complete',
      )
      const childFinal = await readTask(tool, childId, root)
      const parentFinal = await readTask(tool, parentId, root)
      expect(childFinal.acceptance_version).toBe(2)
      expect(stateOf(childFinal)).toMatchObject({ done: true, stale_done: false })
      expect(asRecord(childFinal.completion)).toMatchObject({
        acceptance_version: 2,
        evidence_ids: [childIdsV2.observationId, childIdsV2.verdictId],
      })
      expect(stateOf(parentFinal)).toMatchObject({ done: true, stale_done: false })

      // 历史保留：真实 SQLite 事件与只读投影都保留旧证据、重开与版本历史。
      const events = (() => {
        const store = openLedgerStore(ledger)
        try {
          return store.read()
        } finally {
          store.close()
        }
      })()
      expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index))
      const types = events.map((event) => event.type)
      expect(types.filter((type) => type === 'task/created')).toHaveLength(2)
      expect(types).toContain('task/assigned')
      expect(types).toContain('task/reopened')
      expect(types).toContain('acceptance/revised')
      expect(types.filter((type) => type === 'task/accepted')).toHaveLength(5)
      const submittedIds: string[] = []
      for (const event of events) {
        if (event.type === 'evidence/submitted') submittedIds.push(event.evidence.id)
      }
      for (const id of [
        childIds1.observationId,
        childIds1.verdictId,
        parentIds1.observationId,
        parentIds1.verdictId,
        childIds2.observationId,
        childIds2.verdictId,
        parentIds2.observationId,
        parentIds2.verdictId,
        childIdsV2.observationId,
        childIdsV2.verdictId,
      ]) {
        expect(submittedIds).toContain(id)
      }

      const projection = readTaskProjection({
        home,
        scope: { profile, sessionId: ROOT_ID, rootId: ROOT_ID },
      })
      expect(projection.ok).toBe(true)
      if (!projection.ok) throw new Error('projection failed: ' + projection.code)
      const projectedParent = findProjectionNode(projection.snapshot.tree, parentId)
      const projectedChild = findProjectionNode(projection.snapshot.tree, childId)
      expect(projectedParent).toBeDefined()
      expect(projectedChild).toBeDefined()
      expect(projectedChild!.acceptance.historyVersions).toEqual([1, 2])
      expect(projectedChild!.reopened?.reason).toBe(reopenReason)
      expect(projectedChild!.completion).toMatchObject({ acceptanceVersion: 2 })
      expect(projectedParent!.children.map((child) => child.id)).toEqual([childId])
      expect(projectedChild!.evidence.map((item) => item.id)).toEqual(
        expect.arrayContaining([
          childIds1.observationId,
          childIds1.verdictId,
          childIds2.observationId,
          childIds2.verdictId,
          childIdsV2.observationId,
          childIdsV2.verdictId,
        ]),
      )
      expect(projection.snapshot.events.map((event) => event.type)).toEqual(
        expect.arrayContaining(['task/reopened', 'acceptance/revised']),
      )
    },
  )
})
