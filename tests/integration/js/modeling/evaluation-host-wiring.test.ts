/**
 * 1.23 评估作用域读写夹具：用真实临时 SQLite 账本与本地 RPC 夹具验证任务调用桥和只读传输
 * 共用受信作用域。该测试不构成正式产品使用证据，也不是真实双端或真实 Blender 验收。
 */
import { createHash, generateKeyPairSync } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { ToolRegistry } from '@deepseek-ai/dsh-tools'
import { createKernelTransportBinding } from '../../../../src/modeling/operators/kernel-transport.js'
import { createEvaluationRuntime } from '../../../../src/modeling/tasks/evaluation-runtime.js'
import { createHostUserSource } from '../../../../src/modeling/tasks/host-user-source.js'
import type { OperatorReceipt } from '../../../../src/modeling/operators/types.js'
import { createDecisionTransport } from '../../../../src/modeling/tasks/decision-transport.js'
import {
  DecisionSigningKey,
  verifyDecisionGrant,
} from '../../../../src/modeling/tasks/decision-grants.js'
import { createHumanDecisionService } from '../../../../src/modeling/tasks/human-decisions.js'
import { createTaskLedgerService } from '../../../../src/modeling/tasks/service.js'
import { openLedgerStore } from '../../../../src/modeling/tasks/store.js'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeContext } from '../../../helpers/fake-context'
import { pkgPath } from '../../../helpers/pkg'
import type { HostContext } from '../../../../src/host/context.js'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import { operatorSelectors, workflowSelectors } from '../../../../src/modeling/rollout.js'
import {
  EVALUATION_EVIDENCE_TYPE,
  EVALUATION_EVIDENCE_VERSION,
  evaluationEvidenceRef,
  type EvaluationEvidenceBinding,
  type EvaluationEvidenceBundle,
  type EvaluationEvidenceRole,
  type EvaluationEvidenceScope,
  type EvaluationRevisionSource,
} from '../../../../src/modeling/tasks/evaluation-evidence.js'
import {
  createEvaluationProviderResolver,
  type EvaluationProviderResolver,
} from '../../../../src/modeling/tasks/evaluation-provider-resolver.js'
import type { RevisionProvider } from '../../../../src/modeling/tasks/freshness.js'
import { createTaskInvokerBridge } from '../../../../src/modeling/tasks/invoker-bridge.js'
import { resolveLedgerFile } from '../../../../src/modeling/tasks/ledger-path.js'
import type {
  EvidenceRecord,
  ResourceKind,
  ResourceStamp,
} from '../../../../src/modeling/tasks/types.js'
import {
  MODELING_READ_RPC_CHANNEL,
  type ModelingReadOpenValue,
  type ModelingReadResult,
  type ModelingReadSnapshot,
  type ModelingReadUpdateValue,
} from '../../../../src/modeling/web/host-read-transport-contract.js'
import { registerModelingReadTransport } from '../../../../src/modeling/web/host-read-transport.js'
import { registerOp } from '../../../../src/tools/op/index.js'

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const ENABLE = ['4.1', '4.2', '3.6', '3.7', '3.8', '3.9'] as const
const RID_OBJ = '00000000-0000-4000-8000-000000000001'
const RID_MESH = '00000000-0000-4000-8000-000000000002'
const PACK = { pack_id: 'evaluation-rules', version: 'v1', digest: 'b'.repeat(64) }
const PACK2 = { pack_id: 'evaluation-rules', version: 'v2', digest: 'e'.repeat(64) }
const SCOPE1: EvaluationEvidenceScope = {
  profile: 'web',
  sessionId: 'root-1',
  rootId: 'root-1',
}
const SCOPE2: EvaluationEvidenceScope = {
  profile: 'web',
  sessionId: 'root-2',
  rootId: 'root-2',
}
// Leave room for SQLite's journal suffix on deeply nested Windows worktrees.
const artifactRoot = pkgPath('temp', 'test-artifacts', 'eval-host')
const homes: string[] = []
const fixtures: HostFixture[] = []
const registrations: Array<{ dispose(): void }> = []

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
  injects: string[][]
  channel: string
  handler: Handler | null
  addMain(id: string): FixtureAgent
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

function envFor(profile: 'web' | 'desktop'): NodeJS.ProcessEnv {
  return { [KEY]: JSON.stringify({ [profile]: { version: ALPHA2, enable: [...ENABLE] } }) }
}

function ownerPeer(id = 'browser-peer-1', signal = new AbortController().signal) {
  return { id, principal: { kind: 'owner' }, signal, interactions: 'answer', ctx: {} }
}

function createHostFixture(profile: 'web' | 'desktop'): HostFixture {
  const fake = createFakeContext()
  const agents = new Map<string, FixtureAgent>()
  const rootMap = new WeakMap<object, FixtureAgent>()
  const listeners = new Map<string, Set<(...args: any[]) => unknown>>()
  const disposers: Array<() => unknown> = []
  const injects: string[][] = []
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

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected object')
  }
  return value as Record<string, unknown>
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

function expectReadFailure(result: ModelingReadResult<unknown>, code: string): void {
  expect(result.ok).toBe(false)
  if (result.ok) throw new Error('expected read failure ' + code)
  expect(result.error.code).toBe(code)
  expect(result.error.message.length).toBeGreaterThan(0)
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

function setupTool(
  fixture: HostFixture,
  home: string,
  env: NodeJS.ProcessEnv,
  resolver: EvaluationProviderResolver,
): ToolView {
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
    resolver,
  )
  expect(bridge).toBeDefined()
  registerOp(fixture.ctx, gateway, bridge)
  const tool = fixture.fake.tools.find(
    (entry) => entry.name === 'blender_op',
  ) as unknown as ToolView
  expect(tool).toBeDefined()
  return tool
}

function registerRead(
  fixture: HostFixture,
  home: string,
  env: NodeJS.ProcessEnv,
  options: { provider?: RevisionProvider; evidenceResolver?: EvaluationProviderResolver },
): void {
  const registration = registerModelingReadTransport(fixture.ctx, {
    profile: fixture.profile,
    home,
    selectors: workflowSelectors(fixture.profile, env),
    ...(options.provider === undefined ? {} : { provider: options.provider }),
    ...(options.evidenceResolver === undefined
      ? {}
      : { evidenceResolver: options.evidenceResolver }),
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
  acceptanceVersion = 1,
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

function makeObservationBundle(id: string, revision = 1): EvaluationEvidenceBundle {
  const entries = entriesFor(revision)
  const payload = {
    observation_id: 'obs-' + revision,
    target: { id: RID_OBJ, kind: 'object', revision, generation: 0 },
    view: 'evaluated',
    revisions: { entries },
    digest: 'd'.repeat(64),
    extractor: extractors()[0],
    coverage: { status: 'complete', covered: ['geometry'], gaps: [] },
    data: { counts: { vertices: 8, faces: 6, boundary_edges: 0 }, empty: false },
  }
  return finishBundle('observation', id, payload, () => ({
    rule_version: PACK,
    revisions: { entries },
    extractor_versions: extractors(),
    coverage: 'complete',
    geometry_sha256: null,
    verdict_digest: null,
  }))
}

function makeVerdictBundle(id: string, revision = 1): EvaluationEvidenceBundle {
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
  return finishBundle('verdict', id, payload, (digest) => ({
    rule_version: PACK,
    revisions: { entries },
    extractor_versions: extractors(),
    coverage: 'complete',
    geometry_sha256: null,
    verdict_digest: digest,
  }))
}

function evidenceInput(record: EvidenceRecord): Record<string, unknown> {
  return {
    id: record.id,
    kind: record.kind,
    reference: record.ref,
    content_sha256: record.digest,
    revision_vector: record.resources.map((stamp) => ({
      id: stamp.resourceId,
      kind: stamp.kind,
      revision: stamp.revision,
      generation: stamp.generation,
    })),
    rule_version: record.ruleVersion,
    coverage: record.coverage,
  }
}

interface SourceFixture {
  source: EvaluationRevisionSource
  resources: Map<string, ResourceStamp>
  rules: Map<string, string>
  setRevision(revision: number): void
  setRule(taskId: string, kind: string, token: string): void
}

function createSource(revision = 1): SourceFixture {
  const resources = new Map<string, ResourceStamp>([
    [
      RID_OBJ,
      {
        resourceId: RID_OBJ,
        revision,
        kind: 'object' as ResourceKind,
        generation: 0,
      },
    ],
    [
      RID_MESH,
      {
        resourceId: RID_MESH,
        revision,
        kind: 'mesh' as ResourceKind,
        generation: 0,
      },
    ],
  ])
  const rules = new Map<string, string>()
  const source: EvaluationRevisionSource = {
    currentResource: (resourceId) => {
      const found = resources.get(resourceId)
      return found ? { ...found } : undefined
    },
    currentRuleVersion: (taskId, kind) => rules.get(taskId + ':' + kind),
  }
  return {
    source,
    resources,
    rules,
    setRevision(next: number) {
      resources.set(RID_OBJ, {
        resourceId: RID_OBJ,
        revision: next,
        kind: 'object',
        generation: 0,
      })
      resources.set(RID_MESH, {
        resourceId: RID_MESH,
        revision: next,
        kind: 'mesh',
        generation: 0,
      })
    },
    setRule(taskId, kind, token) {
      rules.set(taskId + ':' + kind, token)
    },
  }
}

type CallScopedResolver = EvaluationProviderResolver & {
  resolveForCall(
    scope: EvaluationEvidenceScope,
    exec: unknown,
  ): Promise<RevisionProvider | undefined>
}

function withResolveForCall(
  base: EvaluationProviderResolver,
  resolveForCall: (
    scope: EvaluationEvidenceScope,
    exec: unknown,
  ) => Promise<RevisionProvider | undefined>,
): CallScopedResolver {
  return { ...base, resolveForCall }
}

function scopeKey(scope: { profile: string; sessionId: string; rootId: string }): string {
  return JSON.stringify([scope.profile, scope.sessionId, scope.rootId])
}

function taskNode(snapshot: ModelingReadSnapshot, taskId: string): Record<string, unknown> {
  const found = snapshot.tree.find((node) => node.id === taskId)
  if (!found) throw new Error('task missing from read snapshot: ' + taskId)
  return found as unknown as Record<string, unknown>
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
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe('evaluation scope host wiring (local fixture, not formal product evidence)', () => {
  it('shares one trusted scope across record, submit, completion and reads, expires on source updates and rejects cross-root/cross-profile access', async () => {
    const home = tempHome()
    const env = envFor('web')
    const fixture = createHostFixture('web')
    const root1 = fixture.addMain('root-1')
    const root2 = fixture.addMain('root-2')
    const source1 = createSource(1)
    const source2 = createSource(1)
    const sources = new Map<string, EvaluationRevisionSource>([
      [scopeKey(SCOPE1), source1.source],
      [scopeKey(SCOPE2), source2.source],
    ])
    const resolver = createEvaluationProviderResolver((scope) => sources.get(scopeKey(scope)))

    expect(resolver.providerFor(SCOPE1)).toBeUndefined()
    registerRead(fixture, home, env, { evidenceResolver: resolver })
    const tool = setupTool(fixture, home, env, resolver)

    const task1 = await createRootTask(tool, root1, '评估链路')
    const task2 = await createRootTask(tool, root2, '另一根任务')
    const ledger1 = resolveLedgerFile(home, 'web', 'root-1')
    const ledger2 = resolveLedgerFile(home, 'web', 'root-2')
    expect(ledger1).not.toBe(ledger2)
    expect(readFileSync(ledger1).length).toBeGreaterThan(0)
    expect(readFileSync(ledger2).length).toBeGreaterThan(0)
    expect(resolver.providerFor(SCOPE1)).toBeUndefined()
    expect(resolver.providerFor(SCOPE2)).toBeUndefined()

    source1.setRule(task1, 'observation', packToken(PACK))
    source1.setRule(task1, 'receipt', packToken(PACK))
    const obs = makeObservationBundle('ev-obs-1', 1)
    const verdict = makeVerdictBundle('ev-verdict-1', 1)
    const recorded = resolver.recordExecution(SCOPE1, task1, obs)
    expect(recorded).toMatchObject({ taskId: task1, scope: SCOPE1, role: 'observation' })
    expect(resolver.recordExecution(SCOPE1, task1, verdict).role).toBe('verdict')

    expect(resolver.providerFor(SCOPE2)).toBeUndefined()
    expect(
      resolver.providerFor({ profile: 'desktop', sessionId: 'root-1', rootId: 'root-1' }),
    ).toBeUndefined()
    expect(
      resolver.providerFor({ profile: 'web', sessionId: 'root-2', rootId: 'root-1' }),
    ).toBeUndefined()

    for (const record of [obs.record, verdict.record]) {
      const submitted = await callTask(
        tool,
        'modeling_task_evidence',
        { task_id: task1, acceptance_version: 1, evidence: evidenceInput(record) },
        root1,
      )
      expectOk(submitted, 'modeling_task_evidence')
    }
    const completed = await callTask(
      tool,
      'modeling_task_complete',
      {
        task_id: task1,
        acceptance_version: 1,
        evidence_ids: ['ev-obs-1', 'ev-verdict-1'],
      },
      root1,
    )
    const completionDomain = expectOk(completed, 'modeling_task_complete')
    expect(asRecord(asRecord(completionDomain.task).state).done).toBe(true)
    const bytesAfterComplete = readFileSync(ledger1)

    const opened = expectReadOk(
      await fixture.call('open', { sessionId: 'root-1' }, ownerPeer()),
    ) as ModelingReadOpenValue
    const openedNode = taskNode(opened.snapshot, task1)
    expect(openedNode).toMatchObject({ status: 'done', done: true, staleDone: false })
    const openedEvidence = openedNode.evidence as Array<Record<string, unknown>>
    expect(openedEvidence.map((item) => item.id)).toEqual(['ev-obs-1', 'ev-verdict-1'])
    expect(openedEvidence.every((item) => item.fresh === true)).toBe(true)
    expect(readFileSync(ledger1).equals(bytesAfterComplete)).toBe(true)

    const bytesRoot2 = readFileSync(ledger2)
    const crossSubmit = await callTask(
      tool,
      'modeling_task_evidence',
      { task_id: task2, acceptance_version: 1, evidence: evidenceInput(obs.record) },
      root2,
    )
    expectFailure(crossSubmit, 'modeling_task_evidence', 'modeling_evidence_missing')
    const crossComplete = await callTask(
      tool,
      'modeling_task_complete',
      {
        task_id: task2,
        acceptance_version: 1,
        evidence_ids: ['ev-obs-1', 'ev-verdict-1'],
      },
      root2,
    )
    expectFailure(crossComplete, 'modeling_task_complete', 'modeling_evidence_missing')
    expect(readFileSync(ledger2).equals(bytesRoot2)).toBe(true)
    const opened2 = expectReadOk(
      await fixture.call('open', { sessionId: 'root-2' }, ownerPeer()),
    ) as ModelingReadOpenValue
    const root2Node = taskNode(opened2.snapshot, task2)
    expect(root2Node).toMatchObject({ done: false })
    expect(root2Node.evidence).toEqual([])

    const desktop = createHostFixture('desktop')
    desktop.addMain('root-1')
    registerRead(desktop, home, envFor('desktop'), { evidenceResolver: resolver })
    expect(
      resolver.providerFor({ profile: 'desktop', sessionId: 'root-1', rootId: 'root-1' }),
    ).toBeUndefined()
    expectReadFailure(
      await desktop.call('open', { sessionId: 'root-1' }, ownerPeer()),
      'session_unavailable',
    )

    source1.setRevision(2)
    expect(resolver.providerFor(SCOPE1)?.currentResource(RID_OBJ)?.revision).toBe(2)
    const changed = expectReadOk(
      await fixture.call(
        'changes',
        { token: opened.token, cursor: opened.snapshot.cursor, waitMs: 0 },
        ownerPeer(),
      ),
    ) as ModelingReadUpdateValue
    expect(changed.changed).toBe(true)
    expect(changed.snapshot.cursor.seq).toBe(opened.snapshot.cursor.seq)
    expect(changed.snapshot.cursor.revision).not.toBe(opened.snapshot.cursor.revision)
    const staleNode = taskNode(changed.snapshot, task1)
    expect(staleNode).toMatchObject({ status: 'stale_done', done: false, staleDone: true })
    const staleEvidence = staleNode.evidence as Array<Record<string, unknown>>
    expect(staleEvidence.every((item) => item.fresh === false)).toBe(true)
    for (const item of staleEvidence) {
      expect(item.staleReasons).toContain('resource-revision')
    }
    const bytesBeforeReject = readFileSync(ledger1)
    const staleComplete = await callTask(
      tool,
      'modeling_task_complete',
      {
        task_id: task1,
        acceptance_version: 1,
        evidence_ids: ['ev-obs-1', 'ev-verdict-1'],
      },
      root1,
    )
    expectFailure(staleComplete, 'modeling_task_complete', 'modeling_evidence_missing')
    expect(readFileSync(ledger1).equals(bytesBeforeReject)).toBe(true)

    source1.setRevision(1)
    source1.setRule(task1, 'observation', packToken(PACK2))
    source1.setRule(task1, 'receipt', packToken(PACK2))
    const ruleChanged = expectReadOk(
      await fixture.call(
        'changes',
        { token: opened.token, cursor: changed.snapshot.cursor, waitMs: 0 },
        ownerPeer(),
      ),
    ) as ModelingReadUpdateValue
    expect(ruleChanged.changed).toBe(true)
    const ruleNode = taskNode(ruleChanged.snapshot, task1)
    expect(ruleNode).toMatchObject({ status: 'stale_done', staleDone: true, done: false })
    const ruleEvidence = ruleNode.evidence as Array<Record<string, unknown>>
    expect(ruleEvidence.every((item) => item.fresh === false)).toBe(true)
    expect(
      ruleEvidence.every((item) => (item.staleReasons as string[]).includes('rule-version')),
    ).toBe(true)
    const ruleComplete = await callTask(
      tool,
      'modeling_task_complete',
      {
        task_id: task1,
        acceptance_version: 1,
        evidence_ids: ['ev-obs-1', 'ev-verdict-1'],
      },
      root1,
    )
    expectFailure(ruleComplete, 'modeling_task_complete', 'modeling_evidence_missing')

    const held = resolver.providerFor(SCOPE1)
    expect(held).toBeDefined()
    sources.delete(scopeKey(SCOPE1))
    expect(resolver.providerFor(SCOPE1)).toBeUndefined()
    expect(held?.resolveEvidence(task1, 'ev-obs-1')).toBeUndefined()
    expect(held?.currentResource(RID_OBJ)).toBeUndefined()
    expect(held?.currentRuleVersion(task1, 'observation')).toBeUndefined()
    const gone = expectReadOk(
      await fixture.call('snapshot', { token: opened.token }, ownerPeer()),
    ) as ModelingReadUpdateValue
    const goneNode = taskNode(gone.snapshot, task1)
    expect(goneNode).toMatchObject({ status: 'stale_done', staleDone: true, done: false })
    const goneEvidence = goneNode.evidence as Array<Record<string, unknown>>
    expect(goneEvidence.every((item) => item.fresh === false)).toBe(true)
    const goneComplete = await callTask(
      tool,
      'modeling_task_complete',
      {
        task_id: task1,
        acceptance_version: 1,
        evidence_ids: ['ev-obs-1', 'ev-verdict-1'],
      },
      root1,
    )
    expectFailure(goneComplete, 'modeling_task_complete', 'modeling_evidence_missing')

    sources.set(scopeKey(SCOPE1), source1.source)
    resolver.clear()
    expect(resolver.providerFor(SCOPE1)).toBeUndefined()
    expect(held?.resolveEvidence(task1, 'ev-obs-1')).toBeUndefined()
  })

  it('rejects options that mix provider and evidenceResolver or carry a malformed resolver', () => {
    const home = tempHome()
    const env = envFor('web')
    const fixture = createHostFixture('web')
    const provider: RevisionProvider = {
      resolveEvidence: () => undefined,
      currentResource: () => undefined,
      currentRuleVersion: () => undefined,
    }
    const resolver = createEvaluationProviderResolver(() => createSource(1).source)
    const mixed = registerModelingReadTransport(fixture.ctx, {
      profile: 'web',
      home,
      selectors: workflowSelectors('web', env),
      provider,
      evidenceResolver: resolver,
    })
    expect(mixed).toBeUndefined()
    expect(fixture.channel).toBe('')
    expect(fixture.handler).toBeNull()
    const malformed = registerModelingReadTransport(fixture.ctx, {
      profile: 'web',
      home,
      selectors: workflowSelectors('web', env),
      evidenceResolver: {} as EvaluationProviderResolver,
    })
    expect(malformed).toBeUndefined()
    expect(fixture.channel).toBe('')
    expect(fixture.handler).toBeNull()
    expect(fixture.injects).toEqual([])
  })

  it('does not backfill a trusted archive from SQLite when a new resolver reads the completed ledger', async () => {
    const home = tempHome()
    const env = envFor('web')
    const fixture1 = createHostFixture('web')
    const root1 = fixture1.addMain('root-1')
    const source = createSource(1)
    const resolver1 = createEvaluationProviderResolver((scope) =>
      scopeKey(scope) === scopeKey(SCOPE1) ? source.source : undefined,
    )
    registerRead(fixture1, home, env, { evidenceResolver: resolver1 })
    const tool1 = setupTool(fixture1, home, env, resolver1)
    const task1 = await createRootTask(tool1, root1, '历史任务')
    source.setRule(task1, 'observation', packToken(PACK))
    source.setRule(task1, 'receipt', packToken(PACK))
    const obs = makeObservationBundle('ev-obs-1', 1)
    const verdict = makeVerdictBundle('ev-verdict-1', 1)
    resolver1.recordExecution(SCOPE1, task1, obs)
    resolver1.recordExecution(SCOPE1, task1, verdict)
    for (const record of [obs.record, verdict.record]) {
      expectOk(
        await callTask(
          tool1,
          'modeling_task_evidence',
          { task_id: task1, acceptance_version: 1, evidence: evidenceInput(record) },
          root1,
        ),
        'modeling_task_evidence',
      )
    }
    expectOk(
      await callTask(
        tool1,
        'modeling_task_complete',
        {
          task_id: task1,
          acceptance_version: 1,
          evidence_ids: ['ev-obs-1', 'ev-verdict-1'],
        },
        root1,
      ),
      'modeling_task_complete',
    )
    const ledger = resolveLedgerFile(home, 'web', 'root-1')
    const bytes = readFileSync(ledger)

    const fixture2 = createHostFixture('web')
    const root2 = fixture2.addMain('root-1')
    const resolver2 = createEvaluationProviderResolver((scope) =>
      scopeKey(scope) === scopeKey(SCOPE1) ? source.source : undefined,
    )
    expect(resolver2.providerFor(SCOPE1)).toBeUndefined()
    registerRead(fixture2, home, env, { evidenceResolver: resolver2 })
    const tool2 = setupTool(fixture2, home, env, resolver2)

    const opened = expectReadOk(
      await fixture2.call('open', { sessionId: 'root-1' }, ownerPeer()),
    ) as ModelingReadOpenValue
    const historical = taskNode(opened.snapshot, task1)
    expect(historical).toMatchObject({ status: 'stale_done', staleDone: true, done: false })
    const historicalEvidence = historical.evidence as Array<Record<string, unknown>>
    expect(historicalEvidence.every((item) => item.fresh === false)).toBe(true)
    expect(
      historicalEvidence.every((item) =>
        (item.staleReasons as string[]).includes('evidence-missing'),
      ),
    ).toBe(true)

    const rejected = await callTask(
      tool2,
      'modeling_task_complete',
      {
        task_id: task1,
        acceptance_version: 1,
        evidence_ids: ['ev-obs-1', 'ev-verdict-1'],
      },
      root2,
    )
    expectFailure(rejected, 'modeling_task_complete', 'modeling_evidence_missing')
    expect(readFileSync(ledger).equals(bytes)).toBe(true)

    resolver2.recordExecution(SCOPE1, task1, obs)
    resolver2.recordExecution(SCOPE1, task1, verdict)
    expect(resolver2.providerFor(SCOPE1)).toBeDefined()
    const reread = expectReadOk(
      await fixture2.call('snapshot', { token: opened.token }, ownerPeer()),
    ) as ModelingReadUpdateValue
    const rereadNode = taskNode(reread.snapshot, task1)
    expect(rereadNode).toMatchObject({ status: 'done', done: true, staleDone: false })
    expect(
      (rereadNode.evidence as Array<Record<string, unknown>>).every((item) => item.fresh === true),
    ).toBe(true)
  })

  it('resolves each task call with the real exec from the verified root and keeps views on providerFor', async () => {
    const home = tempHome()
    const env = envFor('web')
    const fixture = createHostFixture('web')
    const root = fixture.addMain('root-1')
    const source = createSource(1)
    const base = createEvaluationProviderResolver((scope) =>
      scopeKey(scope) === scopeKey(SCOPE1) ? source.source : undefined,
    )
    const resolveCalls: Array<{ scope: EvaluationEvidenceScope; exec: unknown }> = []
    let providerForCalls = 0
    const resolver = withResolveForCall(
      {
        ...base,
        providerFor(scope) {
          providerForCalls += 1
          return base.providerFor(scope)
        },
      },
      async (scope, exec) => {
        resolveCalls.push({ scope, exec })
        return base.providerFor(scope)
      },
    )
    registerRead(fixture, home, env, { evidenceResolver: resolver })
    const tool = setupTool(fixture, home, env, resolver)
    const taskId = await createRootTask(tool, root, '调用级核对')
    source.setRule(taskId, 'observation', packToken(PACK))
    source.setRule(taskId, 'receipt', packToken(PACK))
    const obs = makeObservationBundle('ev-obs-1', 1)
    const verdict = makeVerdictBundle('ev-verdict-1', 1)
    resolver.recordExecution(SCOPE1, taskId, obs)
    resolver.recordExecution(SCOPE1, taskId, verdict)

    const createdResolveCalls = resolveCalls.length
    expect(createdResolveCalls).toBeGreaterThanOrEqual(1)
    for (const call of resolveCalls) {
      expect(call.scope).toEqual(SCOPE1)
      expect((call.exec as { agent?: unknown }).agent).toBe(root)
    }
    const providerForBeforeTool = providerForCalls
    expectOk(
      await callTask(
        tool,
        'modeling_task_evidence',
        { task_id: taskId, acceptance_version: 1, evidence: evidenceInput(obs.record) },
        root,
      ),
      'modeling_task_evidence',
    )
    expect(resolveCalls).toHaveLength(createdResolveCalls + 1)
    const submitCall = resolveCalls[resolveCalls.length - 1]!
    expect(submitCall.scope).toEqual(SCOPE1)
    expect((submitCall.exec as { agent?: unknown }).agent).toBe(root)
    expect(providerForCalls).toBe(providerForBeforeTool)
    expectOk(
      await callTask(
        tool,
        'modeling_task_evidence',
        { task_id: taskId, acceptance_version: 1, evidence: evidenceInput(verdict.record) },
        root,
      ),
      'modeling_task_evidence',
    )
    expectOk(
      await callTask(
        tool,
        'modeling_task_complete',
        { task_id: taskId, acceptance_version: 1, evidence_ids: ['ev-obs-1', 'ev-verdict-1'] },
        root,
      ),
      'modeling_task_complete',
    )
    expect(resolveCalls).toHaveLength(createdResolveCalls + 3)
    expect(providerForCalls).toBe(providerForBeforeTool)

    const resolveCallsBeforeRead = resolveCalls.length
    const opened = expectReadOk(
      await fixture.call('open', { sessionId: 'root-1' }, ownerPeer()),
    ) as ModelingReadOpenValue
    expect(resolveCalls).toHaveLength(resolveCallsBeforeRead)
    expect(providerForCalls).toBeGreaterThan(providerForBeforeTool)
    const node = taskNode(opened.snapshot, taskId)
    expect(node).toMatchObject({ status: 'done', done: true, staleDone: false })
    expect(
      (node.evidence as Array<Record<string, unknown>>).every((item) => item.fresh === true),
    ).toBe(true)
  })

  it('fails closed per call when resolveForCall returns undefined, throws or is malformed without falling back', async () => {
    const home = tempHome()
    const env = envFor('web')
    const fixture = createHostFixture('web')
    const root = fixture.addMain('root-1')
    const source = createSource(1)
    const base = createEvaluationProviderResolver((scope) =>
      scopeKey(scope) === scopeKey(SCOPE1) ? source.source : undefined,
    )
    let mode: 'valid' | 'undefined' | 'throw' | 'malformed' = 'undefined'
    const resolver = withResolveForCall(base, async (scope) => {
      if (mode === 'undefined') return undefined
      if (mode === 'throw') throw new Error('BLENDER_VERIFIER_SECRET')
      if (mode === 'malformed') {
        return { resolveEvidence: () => undefined } as unknown as RevisionProvider
      }
      return base.providerFor(scope)
    })
    const tool = setupTool(fixture, home, env, resolver)
    const taskId = await createRootTask(tool, root, '调用级失败关闭')
    const ledger = resolveLedgerFile(home, 'web', 'root-1')
    source.setRule(taskId, 'observation', packToken(PACK))
    source.setRule(taskId, 'receipt', packToken(PACK))
    const obs = makeObservationBundle('ev-obs-1', 1)
    const verdict = makeVerdictBundle('ev-verdict-1', 1)
    base.recordExecution(SCOPE1, taskId, obs)
    base.recordExecution(SCOPE1, taskId, verdict)
    expect(base.providerFor(SCOPE1)?.resolveEvidence(taskId, 'ev-obs-1')).toEqual(obs.record)
    const bytes = readFileSync(ledger)

    const stubbedSubmit = await callTask(
      tool,
      'modeling_task_evidence',
      { task_id: taskId, acceptance_version: 1, evidence: evidenceInput(obs.record) },
      root,
    )
    expectFailure(stubbedSubmit, 'modeling_task_evidence', 'modeling_evidence_missing')
    expect(readFileSync(ledger).equals(bytes)).toBe(true)

    mode = 'throw'
    const thrownSubmit = await callTask(
      tool,
      'modeling_task_evidence',
      { task_id: taskId, acceptance_version: 1, evidence: evidenceInput(obs.record) },
      root,
    )
    expectFailure(thrownSubmit, 'modeling_task_evidence', 'modeling_evidence_missing')
    expect(JSON.stringify(thrownSubmit)).not.toContain('BLENDER_VERIFIER_SECRET')
    expect(readFileSync(ledger).equals(bytes)).toBe(true)

    mode = 'malformed'
    const malformedSubmit = await callTask(
      tool,
      'modeling_task_evidence',
      { task_id: taskId, acceptance_version: 1, evidence: evidenceInput(obs.record) },
      root,
    )
    expectFailure(malformedSubmit, 'modeling_task_evidence', 'modeling_evidence_missing')
    expect(readFileSync(ledger).equals(bytes)).toBe(true)

    mode = 'valid'
    expectOk(
      await callTask(
        tool,
        'modeling_task_evidence',
        { task_id: taskId, acceptance_version: 1, evidence: evidenceInput(obs.record) },
        root,
      ),
      'modeling_task_evidence',
    )
    expectOk(
      await callTask(
        tool,
        'modeling_task_evidence',
        { task_id: taskId, acceptance_version: 1, evidence: evidenceInput(verdict.record) },
        root,
      ),
      'modeling_task_evidence',
    )
    const bytesAfterSubmit = readFileSync(ledger)
    mode = 'undefined'
    const stubbedComplete = await callTask(
      tool,
      'modeling_task_complete',
      { task_id: taskId, acceptance_version: 1, evidence_ids: ['ev-obs-1', 'ev-verdict-1'] },
      root,
    )
    expectFailure(stubbedComplete, 'modeling_task_complete', 'modeling_evidence_missing')
    expect(readFileSync(ledger).equals(bytesAfterSubmit)).toBe(true)
    mode = 'valid'
    expectOk(
      await callTask(
        tool,
        'modeling_task_complete',
        { task_id: taskId, acceptance_version: 1, evidence_ids: ['ev-obs-1', 'ev-verdict-1'] },
        root,
      ),
      'modeling_task_complete',
    )
  })

  it('awaits resolveForCall between identity checks and rejects a call aborted during verification', async () => {
    const home = tempHome()
    const env = envFor('web')
    const fixture = createHostFixture('web')
    const root = fixture.addMain('root-1')
    const source = createSource(1)
    const base = createEvaluationProviderResolver((scope) =>
      scopeKey(scope) === scopeKey(SCOPE1) ? source.source : undefined,
    )
    let gateMode = false
    let enteredResolve: (() => void) | undefined
    let release: ((value: RevisionProvider | undefined) => void) | undefined
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve
    })
    const gate = new Promise<RevisionProvider | undefined>((resolve) => {
      release = resolve
    })
    const calls: Array<{ scope: EvaluationEvidenceScope; exec: unknown }> = []
    const resolver = withResolveForCall(base, async (scope, exec) => {
      calls.push({ scope, exec })
      if (!gateMode) return base.providerFor(scope)
      enteredResolve?.()
      return await gate
    })
    const tool = setupTool(fixture, home, env, resolver)
    const taskId = await createRootTask(tool, root, '二次复核')
    source.setRule(taskId, 'observation', packToken(PACK))
    const obs = makeObservationBundle('ev-obs-1', 1)
    base.recordExecution(SCOPE1, taskId, obs)
    const ledger = resolveLedgerFile(home, 'web', 'root-1')
    const bytes = readFileSync(ledger)

    const beforeForged = calls.length
    const forged = asRecord(
      await tool.execute(
        { op: 'modeling_task_read', modeling: { task_id: taskId } },
        { agent: { ...root }, signal: new AbortController().signal, callId: 'call-forged' },
      ),
    )
    expectFailure(forged, 'modeling_task_read', 'caller_identity_required')
    expect(calls).toHaveLength(beforeForged)

    gateMode = true
    const controller = new AbortController()
    const gatedExec = { agent: root, signal: controller.signal, callId: 'call-gated' }
    const pending = tool.execute(
      {
        op: 'modeling_task_evidence',
        modeling: {
          task_id: taskId,
          acceptance_version: 1,
          evidence: evidenceInput(obs.record),
        },
      },
      gatedExec,
    )
    const outcome = await Promise.race([
      entered.then(() => 'entered' as const),
      pending.then(() => 'settled' as const),
    ])
    expect(outcome).toBe('entered')
    expect(calls).toHaveLength(beforeForged + 1)
    expect(calls[calls.length - 1]!.scope).toEqual(SCOPE1)
    expect(calls[calls.length - 1]!.exec).toBe(gatedExec)
    controller.abort()
    release?.(base.providerFor(SCOPE1))
    const receipt = asRecord(await pending)
    expectFailure(receipt, 'modeling_task_evidence', 'invalid_params')
    expect(readFileSync(ledger).equals(bytes)).toBe(true)
    expect(base.providerFor(SCOPE1)?.resolveEvidence(taskId, 'ev-obs-1')).toEqual(obs.record)
  })
})

function riskFixture() {
  const code = 'evaluated_deliverable_empty'
  const finding_id = 'unusable-evaluated-geometry:' + code
  const rule_id = 'explicit-counterexample-dominates'
  const finding = {
    finding_id,
    rule_id,
    code,
    message: 'empty',
    locator: { kind: 'mesh', data: {} },
  }
  const observation = makeObservationBundle('obs-1')
  const sample = JSON.parse(observation.payload_json)
  sample.data = { counts: { vertices: 0, faces: 0, boundary_edges: 0 }, empty: true }
  const geometry = finishBundle('observation', 'obs-1', sample, () => observation.binding)
  const { binding } = makeVerdictBundle('verdict-1')
  const verdict = finishBundle(
    'verdict',
    'verdict-1',
    {
      state: 'fail',
      rule_version: PACK,
      extractor_versions: extractors(),
      revisions: binding.revisions,
      coverage: sample.coverage,
      required_rules: [rule_id],
      required_coverage: ['geometry'],
      findings: [finding],
      results: [{ rule_id, outcome: 'fail', coverage: sample.coverage, findings: [finding] }],
    },
    (digest) => ({ ...binding, verdict_digest: digest }),
  )
  return { code, finding_id, geometry, sample, verdict }
}

it.each(['web', 'desktop'] as const)(
  'renders blocked high risk alongside the original failing verdict through the real %s ToolRegistry',
  async (profile) => {
    const { code, finding_id, geometry, sample, verdict } = riskFixture()
    const task_id = 'risk-task'
    const op = 'modeling_evaluate'
    const session = { id: 'user-gui:fixture', status: 'ready', instanceId: 'fixture' }
    const finding = { code, finding_id, risk: 'high_risk', accepted: false, blocked: true }
    const decision = {
      target: profile,
      status: 'unavailable',
      highRiskExemption: 'blocked',
      findings: [finding],
    }
    const gateway = {
      client: {
        async requestJson(req: { path: string }) {
          if (req.path === '/lease') return { ok: true, value: { ok: true, sessions: [session] } }
          if (req.path !== '/plan') throw Error('unexpected route')
          const result = {
            ok: true,
            committed: false,
            complete: true,
            affected: [],
            targets: [sample.target],
            artifacts: [],
            observations: [
              {
                target: sample.target,
                view: 'evaluated',
                coverage: 'complete',
                digest: sample.digest,
                revisions: { [RID_OBJ]: 1, [RID_MESH]: 1 },
                data: sample.data,
              },
            ],
            assessment: {
              task_id,
              acceptance_version: 1,
              geometry,
              verdict,
              delivery: 'blocked',
              decision: { findings: [finding] },
            },
          }
          return { ok: true, value: { ok: true, op, result } }
        },
      },
    } as unknown as GatewayBinding
    const env = {
      [KEY]: JSON.stringify({
        [profile]: { version: ALPHA2, enable: [...ENABLE, '4.9', '4.10', '6.9'] },
      }),
    }
    const workflow = workflowSelectors(profile, env)
    const service = createHumanDecisionService({ source: createHostUserSource(profile) })
    const decisions = createDecisionTransport(profile, tempHome(), service)
    const kernel = createKernelTransportBinding({
      binding: gateway,
      selectors: operatorSelectors(profile, env),
      workflow,
      decisions,
    })
    if (!kernel) throw Error('kernel binding unavailable')
    const runtime = createEvaluationRuntime(profile, workflow, kernel, decisions)
    const root = new Context()
    const agent = {
      id: 'root-1',
      ctx: root,
      session: { id: 'root-1', header: { origin: 'main', id: 'root-1' }, append() {} },
    }
    ;(root as unknown as { provide(name: string, value: unknown): void }).provide('systemPrompt', {
      tools() {},
      section() {},
    })
    ;(root as HostContext).profileContext = { name: profile }
    const tools = root.plugin(ToolRegistry as never, { mode: 'native' } as never)
    await tools
    let original: unknown
    let rendered: unknown
    const registration = root.plugin(
      {
        name: 'risk-projection',
        inject: ['tools'],
        apply(ctx: HostContext) {
          registerOp(ctx, gateway, {
            ...runtime.kernel,
            async invoke(args, exec) {
              original = await runtime.kernel.invoke(args, exec)
              return original
            },
            render(value) {
              rendered = value
              return runtime.kernel.render(value)
            },
          })
        },
      } as never,
      {} as never,
    )
    try {
      await registration
      const result = await root.tools.execute({
        name: 'blender_op',
        callId: 'render-risk' as never,
        agent: agent as never,
        arguments: {
          op,
          session_id: session.id,
          modeling: { target: sample.target, task_id, acceptance_version: 1 },
        },
        signal: new AbortController().signal,
      })
      expect(result.isError).toBe(false)
      expect(asRecord(asRecord(original).domain).decision).toEqual(decision)
      expect(asRecord(asRecord(rendered).domain).decision).not.toBe(
        asRecord(asRecord(original).domain).decision,
      )
      expect(asRecord(asRecord(rendered).domain).decision).toEqual(decision)
      expect(decisions.disclosure(original)).toBe(
        JSON.stringify({ decision: asRecord(asRecord(original).domain).decision }),
      )
      const visible = result.content.flatMap((part) =>
        part.type === 'text' ? [JSON.parse(part.text)] : [],
      )
      expect(visible).toContainEqual(
        expect.objectContaining({
          evaluation: expect.objectContaining({ verdict: 'fail', delivery: 'blocked' }),
        }),
      )
      const changed = structuredClone(asRecord(rendered))
      const changedDecision = asRecord(asRecord(changed.domain).decision)
      changedDecision.findings = [{ ...finding, accepted: true, blocked: false }]
      expect(decisions.disclosure(changed)).toBeUndefined()
      changedDecision.findings = [{ ...finding, user_id: 'private' }]
      expect(decisions.disclosure(changed)).toBeUndefined()
      expect(visible).toContainEqual({ decision })
      expect(JSON.stringify(visible)).not.toMatch(
        /public_keys|payload_json|origin_event|user_id|decision_id|sidecar/,
      )
    } finally {
      await registration.dispose()
      await tools.dispose()
      runtime.resolver.clear()
      decisions.dispose()
    }
  },
)

it('binds isolated Host grants to verified observations and records only the reference', async () => {
  const home = tempHome()
  const session = SCOPE1.rootId
  const taskId = 'risk-task'
  const file = resolveLedgerFile(home, 'web', session)
  mkdirSync(path.dirname(file), { recursive: true })
  const store = openLedgerStore(file)
  const now = Math.floor(Date.now() / 1000)
  const { code, finding_id, geometry, sample, verdict } = riskFixture()
  const input = { target: sample.target, task_id: taskId, acceptance_version: 1 }
  const event = {
    kind: 'human-decision',
    decision_id: 'fixture-id',
    origin_event: 'isolated-only',
    outcome: 'accepted',
    user_id: 'fixture-user',
    session_id: session,
    task_id: taskId,
    finding_id,
    geometry_sha256: sample.digest,
    rule_version: 'high-risk-v1',
    scope: 'delivery:' + taskId,
    expires_at: now + 300,
  }
  const service = createHumanDecisionService({
    source: {
      target: 'web',
      testOnly: true,
      capability: () => ({
        target: 'web',
        status: 'available',
        reason: 'fixture',
        highRiskExemption: 'allowed',
      }),
      install(handler) {
        handler(event)
        return () => {}
      },
    },
    signingKey: DecisionSigningKey.fromPrivateKey({
      kid: 'fixture',
      privateKey: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey,
    }),
  })
  const transport = createDecisionTransport('web', home, service)
  try {
    createTaskLedgerService(store).createTask(
      { id: session, role: 'main' },
      {
        taskId,
        parentTaskId: null,
        order: 0,
        title: 'Test',
        required: true,
        acceptance: {
          version: 1,
          criteria: ['check'],
          source: 'user-request',
          reason: 'isolated',
          parentVersion: null,
        },
      },
    )
    let calls = 0
    const result = await transport.evaluate(session, input, async (wire) => {
      calls++
      const attempt = wire.attempts[0]
      if (calls === 1) expect(wire.attempts).toHaveLength(0)
      if (calls === 2) {
        expect(attempt.request.input_sha256).toBe(sha256Text(JSON.stringify(input)))
        expect(
          verifyDecisionGrant({
            token: attempt.sidecar.grant,
            trustedKeys: attempt.sidecar.public_keys,
            request: attempt.request,
            reference: attempt.reference,
            now: Math.floor(Date.now() / 1000),
          }).ok,
        ).toBe(true)
        expect(JSON.stringify(wire)).not.toContain('PRIVATE KEY')
      }
      return {
        version: 1,
        op: 'modeling_evaluate',
        ok: true,
        failure: null,
        affected: [],
        targets: [sample.target],
        observations: [
          {
            target: sample.target,
            digest: sample.digest,
            view: 'evaluated',
            coverage: 'complete',
            revisions: { [RID_OBJ]: 1, [RID_MESH]: 1 },
          },
        ],
        domain: {
          ok: true,
          complete: true,
          committed: false,
          assessment: {
            task_id: taskId,
            acceptance_version: 1,
            geometry,
            verdict,
            delivery: 'blocked',
            decision: {
              findings: [
                { finding_id, code, risk: 'high_risk', blocked: !attempt, accepted: !!attempt },
              ],
            },
          },
        },
      } as unknown as OperatorReceipt
    })
    expect(calls).toBe(2)
    expect(store.read().filter((row) => row.type === 'decision/referenced')).toHaveLength(1)
    expect(transport.decisions(SCOPE1)?.verifiedReferences).toHaveLength(1)
    expect(transport.decisions(SCOPE2)?.verifiedReferences).toHaveLength(0)
    expect(result.domain?.decision).toMatchObject({
      target: 'web',
      findings: [{ finding_id, code, risk: 'high_risk', accepted: true }],
    })
    expect(JSON.stringify(result.domain?.decision)).not.toContain('fixture-user')
    expect(JSON.stringify(result)).not.toContain('public_keys')
  } finally {
    transport.dispose()
    store.close()
  }
})
