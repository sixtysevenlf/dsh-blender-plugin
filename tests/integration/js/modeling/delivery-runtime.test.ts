/**
 * 1.31 真实质量档案 → 交付门 → 只读投影联合夹具：真实 createEvaluationRuntime、
 * createTaskInvokerBridge、registerModelingReadTransport、临时 SQLite 账本与真实用户决定服务；
 * 仅模拟受监督只读动作 modeling_evaluate 的后端输入。本测试是本地集成夹具，不是正式双端或真实 Blender 证据。
 */
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeContext } from '../../../helpers/fake-context'
import { pkgPath } from '../../../helpers/pkg'
import type { HostContext } from '../../../../src/host/context.js'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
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
import {
  createHumanDecisionService,
  type HostTarget,
  type HumanDecisionService,
  type TrustedUserEventSource,
} from '../../../../src/modeling/tasks/human-decisions.js'
import { createTaskInvokerBridge } from '../../../../src/modeling/tasks/invoker-bridge.js'
import { resolveLedgerFile } from '../../../../src/modeling/tasks/ledger-path.js'
import type { ProjectionTaskNode } from '../../../../src/modeling/tasks/projection.js'
import { readTaskProjection } from '../../../../src/modeling/tasks/read-api.js'
import type { EvidenceRecord } from '../../../../src/modeling/tasks/types.js'
import {
  MODELING_READ_RPC_CHANNEL,
  type ModelingReadOpenValue,
  type ModelingReadResult,
  type ModelingReadSnapshot,
  type ModelingReadUpdateValue,
} from '../../../../src/modeling/web/host-read-transport-contract.js'
import { registerModelingReadTransport } from '../../../../src/modeling/web/host-read-transport.js'
import { registerOp } from '../../../../src/tools/op/index.js'
import type { ModelingOpBinding } from '../../../../src/tools/op/index.js'

type Profile = 'web' | 'desktop'
type SpecName = 'pass' | 'degraded' | 'failBlocked' | 'failReleased'

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const ENABLE = ['4.1', '4.2', '3.6', '3.7', '3.8', '3.9', '4.9', '4.10', '6.9'] as const
const ROOT_ID = 'root-delivery'
const SESSION = 'user-gui:delivery'
const RID_OBJ = '11111111-2222-4333-8444-555555555555'
const RID_MESH = '22222222-3333-4444-8555-666666666666'
const NOW = 1_800_000_000
const HIGH_RISK_VERSION = 'high-risk-v1'
const artifactRoot = pkgPath('temp', 'test-artifacts', 'eval-delivery')
const homes: string[] = []
const fixtures: HostFixture[] = []
const registrations: Array<{ dispose(): void }> = []
const services: HumanDecisionService[] = []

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

const RULE_FIXTURE = JSON.parse(
  readFileSync(pkgPath('tests', 'fixtures', 'modeling', 'evaluation-rules-v1.json'), 'utf8'),
) as { pack: { id: string; version: string } }
const PACK = {
  pack_id: RULE_FIXTURE.pack.id,
  version: RULE_FIXTURE.pack.version,
  digest: sha256Text(canonicalJson(RULE_FIXTURE)),
}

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
  profile: Profile
  ctx: HostContext
  fake: ReturnType<typeof createFakeContext>
  agents: Map<string, FixtureAgent>
  channel: string
  handler: Handler | null
  addMain(id: string): FixtureAgent
  emitTool(name: string, args: Record<string, unknown>, agent: FixtureAgent): Promise<void>
  call(
    endpoint: string,
    payload: unknown,
    peer?: unknown,
    signal?: AbortSignal,
  ): Promise<ModelingReadResult<unknown>>
  dispose(): void
}

function ownerPeer(id = 'browser-peer-1') {
  return {
    id,
    principal: { kind: 'owner' },
    signal: new AbortController().signal,
    interactions: 'answer',
    ctx: {},
  }
}

function createHostFixture(profile: Profile): HostFixture {
  const fake = createFakeContext()
  const agents = new Map<string, FixtureAgent>()
  const rootMap = new WeakMap<object, FixtureAgent>()
  const listeners = new Map<string, Set<(...args: any[]) => unknown>>()
  const disposers: Array<() => unknown> = []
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
  const get = () => undefined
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
    inject(_names: string[], callback: (s: unknown) => void) {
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
    async emitTool(name, args, agent) {
      for (const listener of listeners.get('tools/post-execute') ?? [])
        await listener(
          { name, arguments: args, agent },
          { isError: false, value: { ok: true } },
          async () => ({ kind: 'accept' }),
        )
    },
    async call(endpoint, payload, peer = ownerPeer(), signal) {
      if (!handler) throw new Error('handler was not registered')
      return (await handler(endpoint, payload, signal, peer)) as ModelingReadResult<unknown>
    },
    dispose() {
      while (disposers.length) {
        try {
          disposers.pop()?.()
        } catch {
          // disposal must not mask assertions
        }
      }
      fake.dispose()
    },
  }
  fixtures.push(fixture)
  return fixture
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

function expectReadOk<T>(result: ModelingReadResult<T>): T {
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error('unexpected read failure ' + result.error.code)
  return result.value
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

function geometryDigest(taskId: string, acceptanceVersion: number, revision: number): string {
  return sha256Text(JSON.stringify(['geometry', taskId, acceptanceVersion, revision]))
}

function geometryBundle(
  id: string,
  acceptanceVersion: number,
  revision: number,
  content: string,
): EvaluationEvidenceBundle {
  const entries = entriesFor(revision)
  const payload = {
    observation_id: id,
    target: { id: RID_OBJ, kind: 'object', revision, generation: 0 },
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

function completeCoverage() {
  return {
    status: 'complete' as const,
    covered: ['evaluated-topology', 'evaluated-shading'],
    gaps: [],
  }
}

function specFor(name: SpecName) {
  if (name === 'degraded') {
    const covered = ['evaluated-topology']
    const partial = {
      status: 'partial' as const,
      covered,
      gaps: [
        { domain: 'budget', reason: 'budget-requirement-missing', detail: '' },
        { domain: 'self-intersection', reason: 'not-implemented', detail: '' },
      ],
    }
    const complete = { status: 'complete' as const, covered, gaps: [] }
    return {
      delivery: 'blocked' as const,
      payload: {
        state: 'degraded',
        coverage: partial,
        results: [
          { rule_id: 'evaluated-view-required', outcome: 'pass', coverage: complete, findings: [] },
          { rule_id: 'budget-rule', outcome: 'degraded', coverage: partial, findings: [] },
        ],
        findings: [],
        required_rules: ['evaluated-view-required', 'budget-rule'],
        required_coverage: ['evaluated-topology'],
      },
    }
  }
  const coverage = completeCoverage()
  if (name === 'failBlocked' || name === 'failReleased') {
    const finding = {
      finding_id: 'finding-1',
      rule_id: 'evaluated-view-required',
      code: 'non-finite-coordinates',
      message: '求值顶点包含非有限坐标',
      locator: { kind: 'vertex', data: { index: 3, axis: 'x' } },
    }
    return {
      delivery: name === 'failReleased' ? ('released' as const) : ('blocked' as const),
      payload: {
        state: 'fail',
        coverage,
        results: [
          { rule_id: 'evaluated-view-required', outcome: 'fail', coverage, findings: [finding] },
          { rule_id: 'coverage-required', outcome: 'pass', coverage, findings: [] },
        ],
        findings: [finding],
        required_rules: ['evaluated-view-required', 'coverage-required'],
        required_coverage: ['evaluated-topology', 'evaluated-shading'],
      },
    }
  }
  return {
    delivery: 'released' as const,
    payload: {
      state: 'pass',
      coverage,
      results: [
        { rule_id: 'evaluated-view-required', outcome: 'pass', coverage, findings: [] },
        { rule_id: 'coverage-required', outcome: 'pass', coverage, findings: [] },
      ],
      findings: [],
      required_rules: ['evaluated-view-required', 'coverage-required'],
      required_coverage: ['evaluated-topology', 'evaluated-shading'],
    },
  }
}

function verdictBundle(
  id: string,
  acceptanceVersion: number,
  revision: number,
  payload: Record<string, unknown>,
  coverageStatus: 'complete' | 'partial' | 'unavailable',
): EvaluationEvidenceBundle {
  const entries = entriesFor(revision)
  return finishBundle(
    'verdict',
    id,
    {
      ...payload,
      rule_version: PACK,
      extractor_versions: extractors(),
      revisions: { entries },
      evidence: [],
    },
    (digest) => ({
      rule_version: PACK,
      revisions: { entries },
      extractor_versions: extractors(),
      coverage: coverageStatus,
      geometry_sha256: null,
      verdict_digest: digest,
    }),
    acceptanceVersion,
  )
}

function targetRef(revision: number) {
  return { id: RID_OBJ, kind: 'object' as const, revision, generation: 0 }
}

interface BackendState {
  revision: number
  spec: SpecName
  calls: Array<{ args: Record<string, unknown>; exec: unknown }>
}

function buildReceipt(state: BackendState, taskId: string, acceptanceVersion: number) {
  const taskTag = sha256Text(taskId).slice(0, 8)
  const prefix = 'eval-' + taskTag + '-a' + acceptanceVersion + '-r' + state.revision
  const content = geometryDigest(taskId, acceptanceVersion, state.revision)
  const geometry = geometryBundle(prefix + '-geometry', acceptanceVersion, state.revision, content)
  const spec = specFor(state.spec)
  const coverageStatus = (
    spec.payload.coverage as { status: 'complete' | 'partial' | 'unavailable' }
  ).status
  const verdict = verdictBundle(
    prefix + '-verdict',
    acceptanceVersion,
    state.revision,
    spec.payload as Record<string, unknown>,
    coverageStatus,
  )
  const target = targetRef(state.revision)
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
        revisions: { [RID_OBJ]: state.revision, [RID_MESH]: state.revision },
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
        delivery: spec.delivery,
      },
    },
  }
}

function createBackend(state: BackendState): ModelingOpBinding {
  return {
    ops: ['modeling_evaluate'],
    render: () => [],
    async invoke(args, exec) {
      state.calls.push({ args, exec })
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
      return buildReceipt(state, taskId, acceptanceVersion)
    },
  }
}

interface Stack {
  env: NodeJS.ProcessEnv
  state: BackendState
  runtime: ReturnType<typeof createEvaluationRuntime>
  merged: ModelingOpBinding
  tool: ToolView
}

function createStack(
  fixture: HostFixture,
  home: string,
  spec: SpecName = 'pass',
  runtimeOptions: Record<string, unknown> = {},
): Stack {
  const env = envFor(fixture.profile)
  const workflow = workflowSelectors(fixture.profile, env)
  const selectors = operatorSelectors(fixture.profile, env)
  const state: BackendState = { revision: 1, spec, calls: [] }
  const runtime = createEvaluationRuntime(
    fixture.profile,
    workflow,
    createBackend(state),
    runtimeOptions,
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
  registerOp(fixture.ctx, gateway, bridge)
  const tool = fixture.fake.tools.find(
    (entry) => entry.name === 'blender_op',
  ) as unknown as ToolView
  expect(tool).toBeDefined()
  return { env, state, runtime, merged, tool }
}

function registerRead(fixture: HostFixture, home: string, stack: Stack): void {
  const registration = registerModelingReadTransport(fixture.ctx, {
    profile: fixture.profile,
    home,
    selectors: workflowSelectors(fixture.profile, stack.env),
    evidenceResolver: stack.runtime.resolver,
  })
  expect(registration).toBeDefined()
  if (registration) registrations.push(registration)
  expect(fixture.channel).toBe(MODELING_READ_RPC_CHANNEL)
  expect(fixture.handler).toBeTypeOf('function')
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

async function createRootTask(tool: ToolView, agent: FixtureAgent, goal: string): Promise<string> {
  const receipt = await callTask(
    tool,
    'modeling_task_create',
    { requirements: requirements(goal) },
    agent,
  )
  const domain = expectOk(receipt, 'modeling_task_create')
  return String(asRecord(domain.task).id)
}

async function evaluateTask(
  stack: Stack,
  taskId: string,
  agent: FixtureAgent,
  version = 1,
): Promise<Record<string, unknown>> {
  const raw = await stack.merged.invoke(
    {
      op: 'modeling_evaluate',
      session_id: SESSION,
      modeling: {
        target: targetRef(stack.state.revision),
        task_id: taskId,
        acceptance_version: version,
      },
    },
    { agent, signal: new AbortController().signal, callId: 'evaluate-' + taskId },
  )
  return asRecord(raw)
}

async function submitEvaluation(
  tool: ToolView,
  taskId: string,
  evaluation: Record<string, unknown>,
  agent: FixtureAgent,
): Promise<{ observationId: string; verdictId: string | null }> {
  const evidence = asRecord(evaluation.evidence)
  const submitted = await callTask(
    tool,
    'modeling_task_evidence',
    { task_id: taskId, acceptance_version: 1, evidence },
    agent,
  )
  expectOk(submitted, 'modeling_task_evidence')
  const verdictEvidence =
    evaluation.verdict_evidence === null ? null : asRecord(evaluation.verdict_evidence)
  if (verdictEvidence !== null) {
    const verdictReceipt = await callTask(
      tool,
      'modeling_task_evidence',
      { task_id: taskId, acceptance_version: 1, evidence: verdictEvidence },
      agent,
    )
    expectOk(verdictReceipt, 'modeling_task_evidence')
  }
  return {
    observationId: String(evidence.id),
    verdictId: verdictEvidence ? String(verdictEvidence.id) : null,
  }
}

function nodeOf(snapshot: ModelingReadSnapshot, taskId: string): Record<string, unknown> {
  const found = snapshot.tree.find((node) => node.id === taskId)
  if (!found) throw new Error('task missing from read snapshot: ' + taskId)
  return found as unknown as Record<string, unknown>
}

function projectNode(
  snapshot: { tree: readonly ProjectionTaskNode[] },
  taskId: string,
): ProjectionTaskNode {
  const found = snapshot.tree.find((node) => node.id === taskId)
  if (!found) throw new Error('task missing from projection: ' + taskId)
  return found
}

function evidenceFresh(node: Record<string, unknown>): boolean {
  return (node.evidence as Array<Record<string, unknown>>).every((item) => item.fresh === true)
}

interface IsolatedTestSource extends TrustedUserEventSource {
  readonly testOnly: true
  emit(event: unknown): void
}

function makeSource(target: HostTarget = 'web'): IsolatedTestSource {
  const handlers = new Set<(event: unknown) => void>()
  return {
    target,
    testOnly: true,
    capability: () => ({
      status: 'available',
      target,
      reason: 'isolated-test-source',
      highRiskExemption: 'allowed',
    }),
    install(handler) {
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
    emit(event) {
      for (const handler of [...handlers]) handler(event)
    },
  }
}

function decisionEvent(taskId: string, geometry: string, overrides: Record<string, unknown> = {}) {
  return {
    kind: 'human-decision',
    decision_id: 'decision-finding-1',
    origin_event: 'user-event-finding-1',
    outcome: 'accepted',
    user_id: 'user-1',
    session_id: ROOT_ID,
    task_id: taskId,
    finding_id: 'finding-1',
    geometry_sha256: geometry,
    rule_version: HIGH_RISK_VERSION,
    scope: 'delivery:' + taskId,
    expires_at: NOW + 3600,
    ...overrides,
  }
}

function decisionBinding(
  taskId: string,
  geometry: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    user_id: 'user-1',
    session_id: ROOT_ID,
    task_id: taskId,
    finding_id: 'finding-1',
    geometry_sha256: geometry,
    rule_version: HIGH_RISK_VERSION,
    scope: 'delivery:' + taskId,
    ...overrides,
  }
}

function scopeFor(profile: Profile, rootId = ROOT_ID) {
  return { profile, sessionId: rootId, rootId }
}

afterEach(() => {
  for (const registration of registrations.splice(0)) {
    try {
      registration.dispose()
    } catch {
      // ignore cleanup failures
    }
  }
  for (const fixture of fixtures.splice(0)) fixture.dispose()
  for (const service of services.splice(0)) service.dispose()
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe('evaluation delivery runtime wiring (local fixture, not formal product evidence)', () => {
  it('completes a verified evaluation and exposes the real delivery gate through task reads and read transport', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    const root = fixture.addMain(ROOT_ID)
    const stack = createStack(fixture, home, 'pass')
    registerRead(fixture, home, stack)
    const taskId = await createRootTask(stack.tool, root, '完整交付')
    const evaluationReceipt = await evaluateTask(stack, taskId, root)
    const domain = expectOk(evaluationReceipt, 'modeling_evaluate')
    const evaluation = asRecord(domain.evaluation)
    expect(evaluation).toMatchObject({
      delivery: 'released',
      verdict: 'pass',
      coverage: 'complete',
    })
    expect(evaluation.verdict_evidence).not.toBeNull()
    const ids = await submitEvaluation(stack.tool, taskId, evaluation, root)
    expect(ids.verdictId).not.toBeNull()
    const completed = await callTask(
      stack.tool,
      'modeling_task_complete',
      { task_id: taskId, acceptance_version: 1, evidence_ids: [ids.observationId, ids.verdictId] },
      root,
    )
    expectOk(completed, 'modeling_task_complete')

    const opened = expectReadOk(
      await fixture.call('open', { sessionId: ROOT_ID }, ownerPeer()),
    ) as ModelingReadOpenValue
    const node = nodeOf(opened.snapshot, taskId)
    expect(node).toMatchObject({ status: 'done', done: true })
    expect(evidenceFresh(node)).toBe(true)
    expect(asRecord(node.delivery)).toMatchObject({
      status: 'released',
      clean: true,
      verdictState: 'pass',
    })
    expect(asRecord(opened.snapshot.deliveryGate)).toMatchObject({
      status: 'released',
      clean: true,
      blockedCount: 0,
    })

    const plain = readTaskProjection({
      home,
      scope: { profile: 'web', sessionId: ROOT_ID, rootId: ROOT_ID },
    })
    expect(plain.ok).toBe(true)
    if (!plain.ok) return
    const plainNode = projectNode(plain.snapshot, taskId)
    expect(plainNode.delivery.status).toBe('blocked')
    expect(plainNode.delivery.reasons).toContain('delivery-context-missing')
    expect(plain.snapshot.deliveryGate.clean).toBe(false)

    const scope = scopeFor('web')
    const provider = stack.runtime.resolver.providerFor(scope)
    const delivery = stack.runtime.resolver.deliveryFor?.(scope)
    expect(provider).toBeDefined()
    expect(provider?.currentResource(RID_OBJ)?.revision).toBe(1)
    expect(delivery?.evaluationsByTask?.[taskId]).toHaveLength(1)
    const wired = readTaskProjection({
      home,
      scope: { profile: 'web', sessionId: ROOT_ID, rootId: ROOT_ID },
      provider,
      delivery,
    })
    expect(wired.ok).toBe(true)
    if (!wired.ok) return
    expect(projectNode(wired.snapshot, taskId).delivery).toMatchObject({
      status: 'released',
      clean: true,
      verdictState: 'pass',
    })
    expect(wired.snapshot.deliveryGate.clean).toBe(true)
    expect(readFileSync(resolveLedgerFile(home, 'web', ROOT_ID)).length).toBeGreaterThan(0)
  })

  it('keeps a real degraded assessment blocked with traceable gaps and separates observation from final quality', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    const root = fixture.addMain(ROOT_ID)
    const stack = createStack(fixture, home, 'degraded')
    registerRead(fixture, home, stack)
    const taskId = await createRootTask(stack.tool, root, '降级评估')
    const domain = expectOk(await evaluateTask(stack, taskId, root), 'modeling_evaluate')
    const evaluation = asRecord(domain.evaluation)
    expect(evaluation).toMatchObject({ delivery: 'blocked', verdict: 'degraded' })
    expect(evaluation.verdict_evidence).toBeNull()
    const ids = await submitEvaluation(stack.tool, taskId, evaluation, root)
    expect(ids.verdictId).toBeNull()
    expectOk(
      await callTask(
        stack.tool,
        'modeling_task_complete',
        { task_id: taskId, acceptance_version: 1, evidence_ids: [ids.observationId] },
        root,
      ),
      'modeling_task_complete',
    )

    const opened = expectReadOk(
      await fixture.call('open', { sessionId: ROOT_ID }, ownerPeer()),
    ) as ModelingReadOpenValue
    const node = nodeOf(opened.snapshot, taskId)
    expect(node).toMatchObject({ status: 'done', done: true })
    expect(evidenceFresh(node)).toBe(true)
    const delivery = asRecord(node.delivery)
    expect(delivery).toMatchObject({
      status: 'blocked',
      clean: false,
      verdictState: 'degraded',
    })
    expect(delivery.reasons).toEqual(
      expect.arrayContaining(['coverage-incomplete', 'coverage-degraded']),
    )
    expect(delivery.coverageGaps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ domain: 'budget', reason: 'budget-requirement-missing' }),
      ]),
    )
    expect((delivery.rules as Array<Record<string, unknown>>).map((rule) => rule.ruleId)).toEqual(
      expect.arrayContaining(['evaluated-view-required', 'budget-rule']),
    )
    expect(delivery.coverage).toMatchObject({ status: 'partial', covered: ['evaluated-topology'] })
    expect(asRecord(opened.snapshot.deliveryGate)).toMatchObject({
      status: 'blocked',
      clean: false,
    })
  })

  it('accepts a high-risk finding only with a verified user decision and keeps the original finding disclosed', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    const root = fixture.addMain(ROOT_ID)
    const source = makeSource('web')
    const service = createHumanDecisionService({ source, now: () => NOW })
    services.push(service)
    let trust: unknown = undefined
    const stack = createStack(fixture, home, 'failReleased', {
      requirementsForTask: (taskId: string) => ({
        requiresEvaluatedGeometry: true,
        requiresWatertightOrPrintable: false,
        requiresNonemptyDeliverable: true,
        scope: 'delivery:' + taskId,
      }),
      decisions: () => trust,
    })
    registerRead(fixture, home, stack)
    const taskId = await createRootTask(stack.tool, root, '高风险接受')
    const geometry = geometryDigest(taskId, 1, stack.state.revision)
    source.emit(decisionEvent(taskId, geometry))
    const verified = service.verifyReference({
      decision_id: 'decision-finding-1',
      observation: decisionBinding(taskId, geometry),
      now: NOW,
    })
    expect(verified.ok).toBe(true)
    if (!verified.ok) return
    trust = {
      source: { status: 'available', target: 'web', reason: 'verified-host-source' },
      now: NOW,
      verifiedReferences: [verified.verified],
    }
    const domain = expectOk(await evaluateTask(stack, taskId, root), 'modeling_evaluate')
    const evaluation = asRecord(domain.evaluation)
    expect(evaluation).toMatchObject({
      delivery: 'released',
      verdict: 'fail',
      coverage: 'complete',
    })
    expect(evaluation.verdict_evidence).not.toBeNull()
    const ids = await submitEvaluation(stack.tool, taskId, evaluation, root)
    expect(ids.verdictId).not.toBeNull()
    expectOk(
      await callTask(
        stack.tool,
        'modeling_task_complete',
        {
          task_id: taskId,
          acceptance_version: 1,
          evidence_ids: [ids.observationId, ids.verdictId],
        },
        root,
      ),
      'modeling_task_complete',
    )
    const opened = expectReadOk(
      await fixture.call('open', { sessionId: ROOT_ID }, ownerPeer()),
    ) as ModelingReadOpenValue
    const node = nodeOf(opened.snapshot, taskId)
    const delivery = asRecord(node.delivery)
    expect(delivery).toMatchObject({
      status: 'released',
      clean: false,
      verdictState: 'fail',
    })
    expect(delivery.reasons).toContain('high-risk-accepted')
    const findings = delivery.findings as Array<Record<string, unknown>>
    expect(findings[0]).toMatchObject({
      findingId: 'finding-1',
      code: 'non-finite-coordinates',
      risk: 'high_risk',
      accepted: true,
      blocked: false,
    })
    expect(asRecord(findings[0]!.acceptance)).toMatchObject({
      decisionId: 'decision-finding-1',
      userId: 'user-1',
      geometrySha256: geometry,
      verifiedBy: 'verified-reference',
    })
    expect(String(findings[0]!.riskDisclosure)).toContain('high-risk accepted by verified decision')
  })

  it('blocks high-risk findings when decisions are missing, forged, expired or bound to another geometry', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    const root = fixture.addMain(ROOT_ID)
    const source = makeSource('web')
    const service = createHumanDecisionService({ source, now: () => NOW })
    services.push(service)
    let trust: unknown
    const stack = createStack(fixture, home, 'failReleased', {
      requirementsForTask: (taskId: string) => ({
        requiresEvaluatedGeometry: true,
        requiresWatertightOrPrintable: false,
        requiresNonemptyDeliverable: true,
        scope: 'delivery:' + taskId,
      }),
      decisions: () => trust,
    })
    registerRead(fixture, home, stack)
    const taskId = await createRootTask(stack.tool, root, '高风险拒绝')
    const geometry = geometryDigest(taskId, 1, stack.state.revision)
    const domain = expectOk(await evaluateTask(stack, taskId, root), 'modeling_evaluate')
    const evaluation = asRecord(domain.evaluation)
    const ids = await submitEvaluation(stack.tool, taskId, evaluation, root)
    expectOk(
      await callTask(
        stack.tool,
        'modeling_task_complete',
        {
          task_id: taskId,
          acceptance_version: 1,
          evidence_ids: [ids.observationId, ids.verdictId],
        },
        root,
      ),
      'modeling_task_complete',
    )
    const readDelivery = async () => {
      const opened = expectReadOk(
        await fixture.call('open', { sessionId: ROOT_ID }, ownerPeer()),
      ) as ModelingReadOpenValue
      return asRecord(nodeOf(opened.snapshot, taskId).delivery)
    }

    trust = undefined
    const unavailable = await readDelivery()
    expect(unavailable).toMatchObject({ status: 'blocked', clean: false, verdictState: 'fail' })
    expect(unavailable.reasons).toContain('decision-source-unavailable')
    expect(unavailable.reasons).toContain('high-risk-unaccepted')

    trust = {
      source: { status: 'available', target: 'web', reason: 'verified-host-source' },
      now: NOW,
      verifiedReferences: [{ reference: decisionEvent(taskId, geometry) }],
    }
    const forged = await readDelivery()
    expect(forged.status).toBe('blocked')
    expect(forged.reasons).toContain('decision-untrusted')
    expect(forged.reasons).toContain('high-risk-unaccepted')

    source.emit(decisionEvent(taskId, geometry))
    const verified = service.verifyReference({
      decision_id: 'decision-finding-1',
      observation: decisionBinding(taskId, geometry),
      now: NOW,
    })
    expect(verified.ok).toBe(true)
    if (!verified.ok) return
    trust = {
      source: { status: 'available', target: 'web', reason: 'verified-host-source' },
      now: NOW + 7200,
      verifiedReferences: [verified.verified],
    }
    const expired = await readDelivery()
    expect(expired.status).toBe('blocked')
    expect(expired.reasons).toContain('decision-expired')

    source.emit(decisionEvent(taskId, 'c'.repeat(64), { decision_id: 'decision-other-geometry' }))
    const other = service.verifyReference({
      decision_id: 'decision-other-geometry',
      observation: decisionBinding(taskId, 'c'.repeat(64)),
      now: NOW,
    })
    expect(other.ok).toBe(true)
    if (!other.ok) return
    trust = {
      source: { status: 'available', target: 'web', reason: 'verified-host-source' },
      now: NOW,
      verifiedReferences: [other.verified],
    }
    const mismatched = await readDelivery()
    expect(mismatched.status).toBe('blocked')
    expect(mismatched.reasons).toContain('decision-binding-mismatch')
    expect(mismatched.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ findingId: 'finding-1', accepted: false, blocked: true }),
      ]),
    )
  })

  it.each([
    ['blender_py', {}],
    ['blender_session', { action: 'detach' }],
    ['blender_op', { op: 'blockout_base' }],
  ] as const)(
    'invalidates visible delivery on %s without borrowing a new exec',
    async (tool, args) => {
      const fixture = createHostFixture('web')
      const root = fixture.addMain(ROOT_ID)
      const home = tempHome()
      const actual = createStack(fixture, home, 'pass')
      registerRead(fixture, home, actual)
      const task = await createRootTask(actual.tool, root, '外部改形失效')
      const domain = expectOk(await evaluateTask(actual, task, root), 'modeling_evaluate')
      const ids = await submitEvaluation(actual.tool, task, asRecord(domain.evaluation), root)
      const scope = scopeFor('web')
      const view = actual.runtime.resolver.providerFor(scope)
      expect(view?.currentResource(RID_OBJ)?.revision).toBe(1)
      const calls = actual.state.calls.length
      await fixture.emitTool(tool, args, root)
      expect(actual.state.calls).toHaveLength(calls)
      expect(view?.currentResource(RID_OBJ)).toBeUndefined()
      expect(actual.runtime.resolver.deliveryFor(scope)?.currentResources).toEqual({})
      expect(view?.resolveEvidence(task, ids.observationId)?.id).toBe(ids.observationId)
    },
  )
  it('never revives previously invalidated task evidence by evaluating a different task', async () => {
    const fixture = createHostFixture('desktop')
    const root = fixture.addMain(ROOT_ID)
    const home = tempHome()
    const stack = createStack(fixture, home, 'pass')
    const first = await createRootTask(stack.tool, root, '第一项')
    const second = await createRootTask(stack.tool, root, '第二项')
    const old = asRecord(
      expectOk(await evaluateTask(stack, first, root), 'modeling_evaluate').evaluation,
    )
    const ids = await submitEvaluation(stack.tool, first, old, root)
    await stack.runtime.kernel.invoke(
      { op: 'modeling_observe', session_id: SESSION, modeling: {} },
      { agent: root },
    )
    const scope = scopeFor('desktop')
    expect(
      stack.runtime.resolver.providerFor(scope)?.currentRuleVersion(first, 'observation'),
    ).toBeUndefined()
    expectOk(await evaluateTask(stack, second, root), 'modeling_evaluate')
    const provider = stack.runtime.resolver.providerFor(scope)
    expect(provider?.currentRuleVersion(first, 'observation')).toBeUndefined()
    expect(provider?.resolveEvidence(first, ids.observationId)?.id).toBe(ids.observationId)
  })

  it('marks view evidence stale or unverified without borrowing an exec and rejects source swap, revocation and cross-root reads', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    const root = fixture.addMain(ROOT_ID)
    const stack = createStack(fixture, home, 'pass')
    registerRead(fixture, home, stack)
    const taskId = await createRootTask(stack.tool, root, '只读新鲜度')
    const domain = expectOk(await evaluateTask(stack, taskId, root), 'modeling_evaluate')
    const evaluation = asRecord(domain.evaluation)
    const ids = await submitEvaluation(stack.tool, taskId, evaluation, root)
    expectOk(
      await callTask(
        stack.tool,
        'modeling_task_complete',
        {
          task_id: taskId,
          acceptance_version: 1,
          evidence_ids: [ids.observationId, ids.verdictId],
        },
        root,
      ),
      'modeling_task_complete',
    )
    const scope = scopeFor('web')
    const held = stack.runtime.resolver.providerFor(scope)
    expect(held).toBeDefined()
    expect(held?.resolveEvidence(taskId, ids.observationId)?.id).toBe(ids.observationId)
    const opened = expectReadOk(
      await fixture.call('open', { sessionId: ROOT_ID }, ownerPeer()),
    ) as ModelingReadOpenValue
    expect(asRecord(nodeOf(opened.snapshot, taskId).delivery)).toMatchObject({
      status: 'released',
      clean: true,
    })

    await stack.runtime.kernel.invoke(
      { op: 'modeling_observe', session_id: SESSION, modeling: {} },
      { agent: root, signal: new AbortController().signal, callId: 'epoch-change' },
    )
    expect(held?.currentResource(RID_OBJ)).toBeUndefined()
    expect(stack.runtime.resolver.providerFor(scope)?.currentResource(RID_OBJ)).toBeUndefined()
    const stale = expectReadOk(
      await fixture.call('snapshot', { token: opened.token }, ownerPeer()),
    ) as ModelingReadUpdateValue
    const staleNode = nodeOf(stale.snapshot, taskId)
    expect(evidenceFresh(staleNode)).toBe(false)
    expect(
      (staleNode.evidence as Array<Record<string, unknown>>).every((item) =>
        (item.staleReasons as string[]).includes('resource-unavailable'),
      ),
    ).toBe(true)
    const staleDelivery = asRecord(staleNode.delivery)
    expect(staleDelivery).toMatchObject({ status: 'blocked', clean: false })
    expect(staleDelivery.reasons).toEqual(
      expect.arrayContaining(['evidence-stale', 'resource-unavailable', 'rule-version']),
    )

    stack.runtime.resolver.clear()
    expect(stack.runtime.resolver.providerFor(scope)).toBeUndefined()
    expect(stack.runtime.resolver.deliveryFor?.(scope)).toBeUndefined()
    expect(held?.resolveEvidence(taskId, ids.observationId)).toBeUndefined()
    const revoked = expectReadOk(
      await fixture.call('snapshot', { token: opened.token }, ownerPeer()),
    ) as ModelingReadUpdateValue
    const revokedNode = nodeOf(revoked.snapshot, taskId)
    expect(evidenceFresh(revokedNode)).toBe(false)
    expect(
      (revokedNode.evidence as Array<Record<string, unknown>>).every((item) =>
        (item.staleReasons as string[]).includes('evidence-missing'),
      ),
    ).toBe(true)
    const revokedDelivery = asRecord(revokedNode.delivery)
    expect(revokedDelivery.status).toBe('blocked')
    expect(revokedDelivery.clean).toBe(false)
    expect(revokedDelivery.reasons).toEqual(
      expect.arrayContaining(['delivery-context-missing', 'delivery-evidence-missing']),
    )

    expect(stack.runtime.resolver.providerFor(scopeFor('web', 'other-root'))).toBeUndefined()
    expect(stack.runtime.resolver.providerFor(scopeFor('desktop'))).toBeUndefined()
    expect(
      stack.runtime.resolver.providerFor({ profile: 'web', sessionId: 'other', rootId: ROOT_ID }),
    ).toBeUndefined()
    expect(stack.runtime.resolver.deliveryFor?.(scopeFor('web', 'other-root'))).toBeUndefined()

    const fixture2 = createHostFixture('web')
    fixture2.addMain(ROOT_ID)
    const stack2 = createStack(fixture2, home, 'pass')
    registerRead(fixture2, home, stack2)
    const swapped = expectReadOk(
      await fixture2.call('open', { sessionId: ROOT_ID }, ownerPeer()),
    ) as ModelingReadOpenValue
    const swappedNode = nodeOf(swapped.snapshot, taskId)
    expect(swappedNode).toMatchObject({ status: 'stale_done', staleDone: true, done: false })
    expect(evidenceFresh(swappedNode)).toBe(false)
    expect(asRecord(swappedNode.delivery)).toMatchObject({ status: 'blocked', clean: false })
    expect(asRecord(swapped.snapshot.deliveryGate)).toMatchObject({
      status: 'blocked',
      clean: false,
    })
  })

  it('keeps visible findings while stale and refuses stale completion after reopen', async () => {
    const home = tempHome()
    const fixture = createHostFixture('web')
    const root = fixture.addMain(ROOT_ID)
    const stack = createStack(fixture, home, 'failBlocked')
    registerRead(fixture, home, stack)
    const taskId = await createRootTask(stack.tool, root, '重开与旧问题可见')
    const domain = expectOk(await evaluateTask(stack, taskId, root), 'modeling_evaluate')
    const evaluation = asRecord(domain.evaluation)
    const ids = await submitEvaluation(stack.tool, taskId, evaluation, root)
    expect(ids.verdictId).toBeNull()
    expectOk(
      await callTask(
        stack.tool,
        'modeling_task_complete',
        { task_id: taskId, acceptance_version: 1, evidence_ids: [ids.observationId] },
        root,
      ),
      'modeling_task_complete',
    )
    const opened = expectReadOk(
      await fixture.call('open', { sessionId: ROOT_ID }, ownerPeer()),
    ) as ModelingReadOpenValue
    const before = asRecord(nodeOf(opened.snapshot, taskId).delivery)
    expect(before.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ findingId: 'finding-1', risk: 'high_risk' }),
      ]),
    )
    expect(before.status).toBe('blocked')

    await stack.runtime.kernel.invoke(
      { op: 'modeling_observe', session_id: SESSION, modeling: {} },
      { agent: root, signal: new AbortController().signal, callId: 'epoch-change-findings' },
    )
    const stale = expectReadOk(
      await fixture.call('snapshot', { token: opened.token }, ownerPeer()),
    ) as ModelingReadUpdateValue
    const staleNode = nodeOf(stale.snapshot, taskId)
    expect(evidenceFresh(staleNode)).toBe(false)
    expect(
      (staleNode.evidence as Array<Record<string, unknown>>).every((item) =>
        (item.staleReasons as string[]).includes('rule-version'),
      ),
    ).toBe(true)
    const staleDelivery = asRecord(staleNode.delivery)
    expect(staleDelivery.status).toBe('blocked')
    expect(staleDelivery.reasons).toEqual(
      expect.arrayContaining(['resource-unavailable', 'evaluation-delivery-blocked']),
    )
    expect(staleDelivery.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ findingId: 'finding-1', accepted: false }),
      ]),
    )

    const home2 = tempHome()
    const fixture2 = createHostFixture('web')
    const root2 = fixture2.addMain(ROOT_ID)
    const stack2 = createStack(fixture2, home2, 'pass')
    registerRead(fixture2, home2, stack2)
    const reopenTask = await createRootTask(stack2.tool, root2, '重开拒绝旧通过')
    const passDomain = expectOk(await evaluateTask(stack2, reopenTask, root2), 'modeling_evaluate')
    const passEvaluation = asRecord(passDomain.evaluation)
    const passIds = await submitEvaluation(stack2.tool, reopenTask, passEvaluation, root2)
    expectOk(
      await callTask(
        stack2.tool,
        'modeling_task_complete',
        {
          task_id: reopenTask,
          acceptance_version: 1,
          evidence_ids: [passIds.observationId, passIds.verdictId],
        },
        root2,
      ),
      'modeling_task_complete',
    )
    const passOpen = expectReadOk(
      await fixture2.call('open', { sessionId: ROOT_ID }, ownerPeer()),
    ) as ModelingReadOpenValue
    expect(asRecord(nodeOf(passOpen.snapshot, reopenTask).delivery)).toMatchObject({
      status: 'released',
      clean: true,
    })
    expectOk(
      await callTask(
        stack2.tool,
        'modeling_task_reopen',
        { task_id: reopenTask, acceptance_version: 1, reason: 'regress' },
        root2,
      ),
      'modeling_task_reopen',
    )
    const reopened = expectReadOk(
      await fixture2.call('snapshot', { token: passOpen.token }, ownerPeer()),
    ) as ModelingReadUpdateValue
    const reopenedNode = nodeOf(reopened.snapshot, reopenTask)
    expect(reopenedNode).toMatchObject({ done: false, staleDone: true })
    expect(
      (reopenedNode.evidence as Array<Record<string, unknown>>).every((item) =>
        (item.staleReasons as string[]).includes('reopened'),
      ),
    ).toBe(true)
    const reopenedDelivery = asRecord(reopenedNode.delivery)
    expect(reopenedDelivery.status).toBe('blocked')
    expect(reopenedDelivery.clean).toBe(false)
    expect(reopenedDelivery.reasons).toEqual(expect.arrayContaining(['evidence-stale', 'reopened']))
    const rejected = await callTask(
      stack2.tool,
      'modeling_task_complete',
      {
        task_id: reopenTask,
        acceptance_version: 1,
        evidence_ids: [passIds.observationId, passIds.verdictId],
      },
      root2,
    )
    expectFailure(rejected, 'modeling_task_complete', 'modeling_evidence_missing')
  })
})
