import { isDeepStrictEqual } from 'node:util'
import { callerFromExec } from '../../host/exec-context.js'
import type { ModelingOpBinding } from '../../tools/op/index.js'
import { isPlainRecord, validateArguments } from '../operators/registry.js'
import { rejectedReceipt } from '../operators/receipt.js'
import type { WorkflowSelectors } from '../rollout.js'
import { createEvaluationProviderResolver } from './evaluation-provider-resolver.js'
import {
  projectVerifiedEvaluation,
  toEvidenceInput,
  verifyAssessment,
  type VerifiedAssessment,
} from './evaluation-refresh.js'
import type { EvaluationEvidenceScope, EvaluationRevisionSource } from './evaluation-evidence.js'
import type { RevisionProvider } from './freshness.js'
import type { ResourceStamp } from './types.js'

const OP = 'modeling_evaluate'
type Row = Record<string, unknown>
type Profile = 'web' | 'desktop'
interface ObservationQuery {
  task: string
  session: string
  input: Row
  proof: VerifiedAssessment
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
  if (state === 'fail') return []
  if (state === 'pass' && delivery === 'released' && verdict.record.coverage === 'complete')
    return [geometry, verdict]
  return [geometry]
}

function scopedSnapshot(
  scope: EvaluationEvidenceScope,
  verified: ObservationQuery[],
  live: () => boolean,
): RevisionProvider | undefined {
  if (!verified.length) return undefined
  const stamps = new Map<string, ResourceStamp>()
  const versions = new Map<string, string>()
  const source: EvaluationRevisionSource = {
    currentResource: (id) => stamps.get(id),
    currentRuleVersion: (task, kind) => versions.get(JSON.stringify([task, kind])),
  }
  const resolver = createEvaluationProviderResolver(() => (live() ? source : undefined))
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
      resolver.recordExecution(scope, task, bundle)
    }
  }
  return resolver.providerFor(scope)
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

interface RuntimeState {
  epoch: number
  queries: Map<string, Map<string, ObservationQuery>>
  transport: ModelingOpBinding
  checkActive(): boolean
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
  const before = state.epoch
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
  entries.set(key, { task, session, input, proof })
  queries.set(root, entries)
  state.epoch++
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

/** Keep only queries from real, authorized calls. Every ledger use re-runs the same supervised read. */
export function createEvaluationRuntime(
  profile: Profile,
  workflow: WorkflowSelectors,
  transport: ModelingOpBinding,
) {
  const queries = new Map<string, Map<string, ObservationQuery>>()
  const state: RuntimeState = { epoch: 0, queries, transport, checkActive }
  function clear() {
    queries.clear()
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
  const kernel: ModelingOpBinding = {
    ...transport,
    render: (value) => renderAssessment(transport, value),
    async invoke(args, exec) {
      if (args.op === OP) return evaluate(state, args, exec)
      state.epoch++
      try {
        return await transport.invoke(args, exec)
      } finally {
        state.epoch++
      }
    },
  }
  async function resolveForCall(
    scope: EvaluationEvidenceScope,
    exec: unknown,
  ): Promise<RevisionProvider | undefined> {
    if (
      !checkActive() ||
      scope.profile !== profile ||
      scope.sessionId !== scope.rootId ||
      callerRoot(exec) !== scope.rootId
    )
      return undefined
    const entries = queries.get(scope.rootId)
    if (!entries?.size) return undefined
    const generation = state.epoch
    const live = () =>
      generation === state.epoch && checkActive() && callerRoot(exec) === scope.rootId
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
    return live() ? scopedSnapshot(scope, verified, live) : undefined
  }
  // A UI read does not own an Agent execution context. Never replay another call's credentials.
  const resolver = {
    providerFor: (_scope: EvaluationEvidenceScope): RevisionProvider | undefined => undefined,
    recordExecution: (): never => {
      throw new Error('only a supervised evaluation may register evidence')
    },
    resolveForCall,
    clear,
  }
  return { kernel, resolver }
}
