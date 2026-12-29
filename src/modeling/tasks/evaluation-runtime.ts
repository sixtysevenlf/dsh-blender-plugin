import { isDeepStrictEqual } from 'node:util'
import { callerFromExec } from '../../host/exec-context.js'
import type { ModelingOpBinding } from '../../tools/op/index.js'
import { isPlainRecord, validateArguments } from '../operators/registry.js'
import { rejectedReceipt } from '../operators/receipt.js'
import type { WorkflowSelectors } from '../rollout.js'
import type {
  DecisionTrust,
  DeliveryProjectionContext,
  DeliveryStage,
  Requirements,
} from './delivery-gate-types.js'
import { buildDeliveryContext } from './delivery-provider.js'
import { createEvaluationProviderResolver } from './evaluation-provider-resolver.js'
import {
  projectVerifiedEvaluation,
  toEvidenceInput,
  verifyAssessment,
  type VerifiedAssessment,
} from './evaluation-refresh.js'
import type { EvaluationEvidenceScope, EvaluationRevisionSource } from './evaluation-evidence.js'
import type { RevisionProvider } from './freshness.js'
import type { EvidenceRecord, ResourceStamp } from './types.js'

const OP = 'modeling_evaluate'
type Row = Record<string, unknown>
type Profile = 'web' | 'desktop'
interface ObservationQuery {
  task: string
  session: string
  targetId: string
  input: Row
  proof: VerifiedAssessment
}
interface LiveSource {
  epoch: number
  stamps: Map<string, ResourceStamp>
  versions: Map<string, string>
}
interface RuntimeState {
  epoch: number
  queries: Map<string, Map<string, ObservationQuery>>
  live: Map<string, LiveSource>
  transport: ModelingOpBinding
  checkActive(): boolean
}
export interface EvaluationRuntimeOptions {
  decisions?: (scope: EvaluationEvidenceScope) => DecisionTrust | undefined
  requirementsForTask?: (taskId: string) => Partial<Requirements> | undefined
  stage?: DeliveryStage
  highRiskRuleVersion?: string
}

function callerRoot(exec: unknown): string | undefined {
  if (!isPlainRecord(exec) || !isPlainRecord(exec.agent) || !isPlainRecord(exec.agent.session))
    return undefined
  const caller = callerFromExec(exec)
  if (caller.agentId !== caller.dshSessionId || caller.agentId === 'unknown-agent') return undefined
  if (exec.signal instanceof AbortSignal && exec.signal.aborted) return undefined
  return caller.role === 'main' ? caller.agentId : caller.parentAgentId
}

function eligible(proof: VerifiedAssessment) {
  const { geometry, verdict, state, delivery } = proof
  if (state === 'degraded' || verdict.record.coverage !== 'complete') return [geometry]
  if (delivery === 'released' && (state === 'pass' || state === 'fail')) return [geometry, verdict]
  return [geometry]
}

function collectVerifiedSource(
  verified: readonly ObservationQuery[],
): { stamps: Map<string, ResourceStamp>; versions: Map<string, string> } | undefined {
  if (!verified.length) return undefined
  const stamps = new Map<string, ResourceStamp>()
  const versions = new Map<string, string>()
  for (const { task, proof } of verified) {
    for (const bundle of eligible(proof)) {
      const record = bundle.record
      const key = JSON.stringify([task, record.kind])
      if (versions.has(key) && versions.get(key) !== record.ruleVersion) return undefined
      versions.set(key, record.ruleVersion)
      for (const stamp of record.resources) {
        if (stamps.has(stamp.resourceId) && !isDeepStrictEqual(stamps.get(stamp.resourceId), stamp))
          return undefined
        stamps.set(stamp.resourceId, stamp)
      }
    }
  }
  return { stamps, versions }
}

function scopedSnapshot(
  scope: EvaluationEvidenceScope,
  verified: ObservationQuery[],
  live: () => boolean,
): RevisionProvider | undefined {
  const collected = collectVerifiedSource(verified)
  if (!collected) return undefined
  const source: EvaluationRevisionSource = {
    currentResource: (id) => collected.stamps.get(id),
    currentRuleVersion: (task, kind) => collected.versions.get(JSON.stringify([task, kind])),
  }
  const resolver = createEvaluationProviderResolver(() => (live() ? source : undefined))
  for (const { task, proof } of verified) {
    for (const bundle of eligible(proof)) resolver.recordExecution(scope, task, bundle)
  }
  return resolver.providerFor(scope)
}

function refreshLive(state: RuntimeState, root: string, current: ObservationQuery): void {
  // Only this exact query ran. A different object or task must revalidate its own archive.
  const collected = collectVerifiedSource([current])
  if (collected) {
    state.live.set(root, {
      epoch: state.epoch,
      stamps: collected.stamps,
      versions: collected.versions,
    })
  } else {
    state.live.delete(root)
  }
}

function publicResult(receipt: Row, proof: VerifiedAssessment) {
  const [geometry, verdict] = eligible(proof)
  const domain = isPlainRecord(receipt.domain) ? { ...receipt.domain } : {}
  delete domain.assessment
  const evaluation = {
    delivery: proof.delivery,
    verdict: proof.state,
    coverage: proof.verdict.record.coverage,
    evidence: geometry ? toEvidenceInput(geometry.record) : null,
    verdict_evidence: verdict ? toEvidenceInput(verdict.record) : null,
  }
  return { ...receipt, domain: { ...domain, evaluation } }
}

async function evaluate(state: RuntimeState, args: Row, exec: unknown) {
  const { queries, checkActive, transport } = state
  const root = callerRoot(exec)
  if (!root) return rejectedReceipt(OP, 'caller_identity_required')
  if (!checkActive()) return rejectedReceipt(OP, 'unsupported')
  if (typeof args.session_id !== 'string' || !args.session_id)
    return rejectedReceipt(OP, 'session_required')
  if (
    !isPlainRecord(args.modeling) ||
    !validateArguments(OP, args.modeling as Parameters<typeof validateArguments>[1])
  )
    return rejectedReceipt(OP, 'invalid_params')
  const input = structuredClone(args.modeling)
  const session = args.session_id
  const task = String(input.task_id)
  const targetId =
    isPlainRecord(input.target) && typeof input.target.id === 'string' ? input.target.id : ''
  const before = state.epoch
  state.live.clear()
  const result = await transport.invoke({ ...args, modeling: structuredClone(input) }, exec)
  if (!checkActive() || root !== callerRoot(exec) || before !== state.epoch)
    return rejectedReceipt(OP, 'scope_forbidden')
  if (isPlainRecord(result) && result.ok === false) return result
  const proof = verifyAssessment(result, input)
  if (!proof || !isPlainRecord(result)) return rejectedReceipt(OP, 'modeling_coverage_incomplete')
  const entries = queries.get(root) ?? new Map<string, ObservationQuery>()
  const key = JSON.stringify([task, proof.geometry.record.id])
  const prior = entries.get(key)
  if (
    prior &&
    (prior.session !== session ||
      !isDeepStrictEqual(prior.input, input) ||
      prior.proof.geometry.digest !== proof.geometry.digest)
  )
    return rejectedReceipt(OP, 'modeling_revision_conflict')
  for (const [otherKey, other] of entries) {
    if (otherKey !== key && other.task === task && other.targetId === targetId)
      entries.delete(otherKey)
  }
  const current = { task, session, targetId, input, proof }
  entries.set(key, current)
  queries.set(root, entries)
  state.epoch++
  refreshLive(state, root, current)
  return publicResult(result, proof)
}

function renderAssessment(transport: ModelingOpBinding, value: unknown) {
  const base = transport.render(value)
  const evaluation = projectVerifiedEvaluation(value)
  if (!evaluation) return base
  return [
    ...(Array.isArray(base) ? base : [base]),
    { type: 'text', text: JSON.stringify({ evaluation }) },
  ]
}

function validViewScope(profile: Profile, scope: EvaluationEvidenceScope): boolean {
  if (!isPlainRecord(scope)) return false
  if (scope.profile !== profile) return false
  const { sessionId, rootId } = scope
  if (typeof sessionId !== 'string' || typeof rootId !== 'string') return false
  if (sessionId !== rootId || sessionId.length === 0 || sessionId.length > 256) return false
  if (sessionId.trim() !== sessionId) return false
  if (sessionId === 'unknown-agent' || sessionId === 'unknown-session') return false
  return !sessionId.includes('/') && !sessionId.includes('\\')
}

function archivedRecords(entries: Map<string, ObservationQuery>): Map<string, EvidenceRecord> {
  const records = new Map<string, EvidenceRecord>()
  for (const item of entries.values()) {
    for (const bundle of eligible(item.proof)) {
      records.set(item.task + '\0' + bundle.record.id, bundle.record)
    }
  }
  return records
}

function createViewProvider(
  state: RuntimeState,
  root: string,
  entries: Map<string, ObservationQuery>,
): RevisionProvider {
  const records = archivedRecords(entries)
  const isCurrent = () => state.queries.get(root) === entries && entries.size > 0
  const live = () => {
    if (!isCurrent() || !state.checkActive()) return undefined
    const source = state.live.get(root)
    return source && source.epoch === state.epoch ? source : undefined
  }
  return {
    resolveEvidence: (taskId, evidenceId) => {
      if (!isCurrent()) return undefined
      const record = records.get(taskId + '\0' + evidenceId)
      return record ? structuredClone(record) : undefined
    },
    currentResource: (resourceId) => {
      const stamp = live()?.stamps.get(resourceId)
      return stamp ? structuredClone(stamp) : undefined
    },
    currentRuleVersion: (taskId, kind) => live()?.versions.get(JSON.stringify([taskId, kind])),
  }
}

function providerForView(
  profile: Profile,
  state: RuntimeState,
  scope: EvaluationEvidenceScope,
): RevisionProvider | undefined {
  if (!state.checkActive() || !validViewScope(profile, scope)) return undefined
  const entries = state.queries.get(scope.rootId)
  if (!entries?.size) return undefined
  return createViewProvider(state, scope.rootId, entries)
}

function deliveryForView(
  profile: Profile,
  state: RuntimeState,
  options: EvaluationRuntimeOptions,
  scope: EvaluationEvidenceScope,
): DeliveryProjectionContext | undefined {
  if (!state.checkActive() || !validViewScope(profile, scope)) return undefined
  const entries = state.queries.get(scope.rootId)
  if (!entries?.size) return undefined
  const source = state.live.get(scope.rootId)
  const live = source && source.epoch === state.epoch ? source : undefined
  const currentResources: Record<string, ResourceStamp> = {}
  if (live) for (const [id, stamp] of live.stamps) currentResources[id] = { ...stamp }
  let decisions: DecisionTrust | undefined
  try {
    decisions = options.decisions?.({ ...scope })
  } catch {
    decisions = undefined
  }
  const requirementsByTask: Record<string, Partial<Requirements>> = {}
  if (options.requirementsForTask) {
    for (const item of entries.values()) {
      try {
        const value = options.requirementsForTask(item.task)
        if (value) requirementsByTask[item.task] = value
      } catch {
        /* 需求来源异常按缺失处理 */
      }
    }
  }
  return buildDeliveryContext({
    entries: [...entries.values()].map(({ task, proof }) => ({ taskId: task, proof })),
    currentResources,
    ...(Object.keys(requirementsByTask).length > 0 ? { requirementsByTask } : {}),
    ...(decisions === undefined ? {} : { decisions }),
    ...(options.stage === undefined ? {} : { stage: options.stage }),
    ...(options.highRiskRuleVersion === undefined
      ? {}
      : { highRiskRuleVersion: options.highRiskRuleVersion }),
  })
}

function createResolveForCall(profile: Profile, state: RuntimeState, transport: ModelingOpBinding) {
  return async function resolveForCall(
    scope: EvaluationEvidenceScope,
    exec: unknown,
  ): Promise<RevisionProvider | undefined> {
    if (
      !state.checkActive() ||
      scope.profile !== profile ||
      scope.sessionId !== scope.rootId ||
      callerRoot(exec) !== scope.rootId
    )
      return undefined
    const entries = state.queries.get(scope.rootId)
    if (!entries?.size) return undefined
    const generation = state.epoch
    const live = () =>
      generation === state.epoch && state.checkActive() && callerRoot(exec) === scope.rootId
    state.live.delete(scope.rootId)
    const verified: ObservationQuery[] = []
    for (const item of entries.values()) {
      if (!live()) return undefined
      try {
        const result = await transport.invoke(
          { op: OP, session_id: item.session, modeling: structuredClone(item.input) },
          exec,
        )
        const current = verifyAssessment(result, item.input)
        if (!current || !isDeepStrictEqual(current, item.proof)) continue
        verified.push(item)
      } catch {
        return undefined
      }
    }
    if (!live()) return undefined
    const provider = scopedSnapshot(scope, verified, live)
    if (provider) {
      const collected = collectVerifiedSource(verified)
      if (collected) {
        state.live.set(scope.rootId, {
          epoch: generation,
          stamps: collected.stamps,
          versions: collected.versions,
        })
      }
    }
    return provider
  }
}

function createKernelBinding(state: RuntimeState, transport: ModelingOpBinding): ModelingOpBinding {
  return {
    ...transport,
    render: (value) => renderAssessment(transport, value),
    async invoke(args, exec) {
      if (args.op === OP) return evaluate(state, args, exec)
      state.epoch++
      state.live.clear()
      try {
        return await transport.invoke(args, exec)
      } finally {
        state.epoch++
        state.live.clear()
      }
    },
  }
}

/** Keep only queries from real, authorized calls. Every ledger use re-runs the same supervised read. */
export function createEvaluationRuntime(
  profile: Profile,
  workflow: WorkflowSelectors,
  transport: ModelingOpBinding,
  options: EvaluationRuntimeOptions = {},
) {
  const queries = new Map<string, Map<string, ObservationQuery>>()
  const state: RuntimeState = {
    epoch: 0,
    queries,
    live: new Map(),
    transport,
    checkActive,
  }
  function clear() {
    queries.clear()
    state.live.clear()
    state.epoch++
  }
  function checkActive() {
    return workflow.evaluationEvidence(
      () => {
        clear()
        return false
      },
      () => transport.ops.includes(OP),
    )
  }
  const resolver = {
    providerFor: (scope: EvaluationEvidenceScope) => providerForView(profile, state, scope),
    deliveryFor: (scope: EvaluationEvidenceScope) =>
      deliveryForView(profile, state, options, scope),
    recordExecution: (): never => {
      throw new Error('only a supervised evaluation may register evidence')
    },
    resolveForCall: createResolveForCall(profile, state, transport),
    invalidateScene() {
      state.live.clear()
      state.epoch++
    },
    clear,
  }
  return { kernel: createKernelBinding(state, transport), resolver }
}
