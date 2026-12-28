/**
 * 1.25 评估证据联合夹具：真实 createEvaluationRuntime、createTaskInvokerBridge、真实临时 SQLite
 * 账本及工具受信调用作用域；仅模拟受监督只读动作 modeling_evaluate 的后端输入。
 * 本测试是本地集成夹具，不构成正式双端产品验收或真实 Blender 证据。
 */
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeContext } from '../../../helpers/fake-context'
import { pkgPath } from '../../../helpers/pkg'
import type { HostContext } from '../../../../src/host/context.js'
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
const artifactRoot = pkgPath('temp', 'test-artifacts', 'modeling-evidence-reopen-e2e')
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
): EvaluationEvidenceBundle {
  const entries = entriesFor(revision)
  const payload = {
    observation_id: id,
    target: targetRef(revision),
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
): EvaluationEvidenceBundle {
  const entries = entriesFor(revision)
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
  revision: number
  calls: Array<{ args: Record<string, unknown>; exec: unknown }>
}

function buildEvaluationReceipt(taskId: string, acceptanceVersion: number, revision: number) {
  const taskTag = createHash('sha256').update(taskId).digest('hex').slice(0, 8)
  const prefix = 'eval-' + taskTag + '-a' + acceptanceVersion + '-r' + revision
  const content = sha256Text(
    JSON.stringify(['evaluated-geometry', revision, taskTag, acceptanceVersion]),
  )
  const geometry = makeObservationBundle(
    prefix + '-observation',
    acceptanceVersion,
    revision,
    content,
  )
  const verdict = makeVerdictBundle(prefix + '-verdict', acceptanceVersion, revision)
  const target = targetRef(revision)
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
        revisions: { [RID_OBJ]: revision, [RID_MESH]: revision },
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
      return buildEvaluationReceipt(taskId, acceptanceVersion, state.revision)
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
