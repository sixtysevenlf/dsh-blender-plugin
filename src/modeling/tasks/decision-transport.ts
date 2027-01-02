/** Supervised evaluation only. No caller or model field supplies a user, observation or key. */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { isPlainRecord } from '../operators/registry.js'
import { rejectedReceipt } from '../operators/receipt.js'
import type { OperatorReceipt } from '../operators/types.js'
import {
  type DecisionEvaluationRequest,
  type HumanDecisionReference,
  type ProtectedDecisionSidecar,
} from './decision-grants.js'
import { APPROVED_HIGH_RISK_V1, categoryForCode } from './delivery-gate-policy.js'
import type { DecisionTrust, DeliveryEvaluationRecord } from './delivery-gate-types.js'
import type { LedgerStore } from './store.js'
import { convertVerifiedAssessment } from './evaluation-delivery.js'
import type { EvaluationEvidenceScope } from './evaluation-evidence.js'
import { verifyAssessment } from './evaluation-refresh.js'
import {
  sidecarFromDecisionService,
  type HostTarget,
  type HumanDecisionService,
  type VerifiedHumanDecisionReference,
} from './human-decisions.js'
import { resolveLedgerFile } from './ledger-path.js'
import { deriveLedger } from './reducer.js'
import { LedgerServiceError, recordHumanDecisionReference } from './service.js'

interface Attempt {
  request: DecisionEvaluationRequest
  reference: HumanDecisionReference
  sidecar: ProtectedDecisionSidecar
}
export interface ProtectedEvaluation {
  target: HostTarget
  user_id: string | null
  attempts: Attempt[]
}
type Read = (evaluation: ProtectedEvaluation) => Promise<OperatorReceipt>

export function evaluationReady(
  dispatch: string,
  exists: (file: string) => boolean,
  read: (file: string) => string,
) {
  const root = path.resolve(path.dirname(dispatch), '../evaluation')
  const required = [
    'action',
    'evidence',
    'assess',
    'assessment_result',
    'assessment_policy',
    'rulepacks',
    'approved_policy',
    'delivery_policy',
    'decision_context',
    'decision_grants',
    'assessment_evidence',
    'assessment_rules',
    'topology',
    'topology_advanced',
  ]
  if (!required.every((name) => exists(path.join(root, name + '.py')))) return false
  try {
    const code = read(dispatch)
    return (
      /^def execute_read\(/m.test(read(path.join(root, 'action.py'))) &&
      /^ {4}"modeling_evaluate": "read",$/m.test(code) &&
      /^ {8}result = action\.execute_read\(value, evaluation_context=bound\)$/m.test(code)
    )
  } catch {
    return false
  }
}

function issueAttempts(
  store: LedgerStore,
  service: HumanDecisionService,
  session: string,
  taskId: string,
  input: Record<string, unknown>,
  record: DeliveryEvaluationRecord,
) {
  const attempts: Attempt[] = []
  const verified: VerifiedHumanDecisionReference[] = []
  const events = store.read()
  const owner = events.find((event) => event.type === 'task/created')?.actor
  const task = deriveLedger(events).tasks[taskId]
  if (
    owner?.role !== 'main' ||
    owner.id !== session ||
    task?.acceptance.version !== input.acceptance_version
  )
    return undefined
  const input_sha256 = createHash('sha256').update(JSON.stringify(input), 'utf8').digest('hex')
  for (const finding of record.findings) {
    if (!categoryForCode(APPROVED_HIGH_RISK_V1, finding.code)) continue
    const observation = {
      session_id: session,
      task_id: taskId,
      finding_id: finding.findingId,
      geometry_sha256: record.geometrySha256,
      rule_version: record.highRiskRuleVersion,
      scope: 'delivery:' + taskId,
    }
    const match = service.matchObservation(observation)
    if (!match) continue
    const { reference, verifiedAt: now } = match
    const binding = { ...observation, user_id: reference.user_id }
    const request: DecisionEvaluationRequest = {
      v: 1,
      op: 'evaluate',
      decision_id: reference.decision_id,
      ...binding,
      input_sha256,
    }
    const issued = service.issueGrant({ request, observation: binding, now })
    if (!issued.ok) continue
    if (
      !task.history.some(
        (event) =>
          event.type === 'decision/referenced' &&
          event.decision.decisionId === reference.decision_id,
      )
    ) {
      recordHumanDecisionReference(
        store,
        owner,
        { taskId, reference: match, now },
        (code, reason) => new LedgerServiceError(code, reason),
      )
    }
    attempts.push({ reference, request, sidecar: sidecarFromDecisionService(service, issued) })
    verified.push(match)
  }
  return { attempts, verified }
}

interface DecisionTransportState {
  target: HostTarget
  home: string
  service: HumanDecisionService
  consumed: Map<string, VerifiedHumanDecisionReference>
}

async function evaluateBound(
  state: DecisionTransportState,
  session: string,
  input: Record<string, unknown>,
  read: Read,
) {
  const { target, home, service, consumed } = state
  const first = await read({ target, user_id: null, attempts: [] })
  const source = service.capability()
  if (source.status !== 'available' || source.target !== target || !first.ok) return first
  const proof = verifyAssessment(first, input)
  if (!proof || proof.state !== 'fail' || typeof input.task_id !== 'string') return first
  const taskId = input.task_id
  const { record } = convertVerifiedAssessment(proof, { taskId })
  if (!record || !record.findings.length) return first
  const file = resolveLedgerFile(home, target, session)
  if (!existsSync(file)) return first
  const { openLedgerStore } = await import('./store.js')
  const store = openLedgerStore(file)
  let issued
  try {
    issued = issueAttempts(store, service, session, taskId, input, record)
  } finally {
    store.close()
  }
  if (!issued) return first
  const { attempts, verified } = issued
  if (!attempts.length) return first
  const second = await read({ target, user_id: attempts[0].reference.user_id, attempts })
  if (!second.ok) return second
  const current = verifyAssessment(second, input)
  if (
    !current ||
    current.geometry.digest !== proof.geometry.digest ||
    current.verdict.digest !== proof.verdict.digest
  )
    return rejectedReceipt('modeling_evaluate', 'modeling_revision_conflict')
  const assessment = second.domain?.assessment
  const disclosure = isPlainRecord(assessment) ? assessment.decision : null
  const rows = isPlainRecord(disclosure) ? disclosure.findings : null
  if (!Array.isArray(rows)) return first
  for (const entry of verified) {
    const ref = entry.reference
    if (service.matchObservation(ref)?.reference.decision_id !== ref.decision_id) return first
    if (
      rows.some(
        (row) =>
          isPlainRecord(row) &&
          row.finding_id === ref.finding_id &&
          row.risk === 'high_risk' &&
          row.accepted === true,
      )
    ) {
      consumed.set(ref.decision_id, entry)
    }
  }
  return second
}

// The tool sanitizer and ToolRegistry both detach JSON values before rendering.
// Match copies by their evaluated subject and exact public disclosure. Never render
// arbitrary fields supplied by a caller, or retain a receipt, user event or grant.
function disclosureKey(value: unknown): string | undefined {
  if (
    !isPlainRecord(value) ||
    value.version !== 1 ||
    value.op !== 'modeling_evaluate' ||
    value.ok !== true ||
    !isPlainRecord(value.domain) ||
    !isPlainRecord(value.domain.decision) ||
    !Array.isArray(value.observations) ||
    value.observations.length !== 1 ||
    !isPlainRecord(value.observations[0])
  )
    return undefined
  const { digest, revisions } = value.observations[0]
  const binding = [value.targets, digest, revisions, value.artifacts, value.domain.decision]
  return createHash('sha256').update(JSON.stringify(binding)).digest('hex')
}

/** One instance per profile. Only the service retains events, never the tool or a receipt. */
export function createDecisionTransport(
  target: HostTarget,
  home: string,
  service: HumanDecisionService,
) {
  const consumed = new Map<string, VerifiedHumanDecisionReference>()
  function decisions(scope: EvaluationEvidenceScope): DecisionTrust | undefined {
    if (scope.profile !== target || scope.sessionId !== scope.rootId) return undefined
    const source = service.capability()
    const now = Math.floor(Date.now() / 1000)
    const verifiedReferences = []
    for (const [key, saved] of consumed) {
      const ref = saved.reference
      if (now >= ref.expires_at || source.status !== 'available') consumed.delete(key)
      else if (ref.session_id === scope.rootId) {
        const current = service.matchObservation(ref)
        if (current?.reference.decision_id === ref.decision_id) verifiedReferences.push(current)
        else consumed.delete(key)
      }
    }
    return { source, now, verifiedReferences }
  }

  const state = { target, home, service, consumed }
  // The public evaluation projection drops raw assessment bundles. Retain only known
  // risk codes and dispositions, never user identifiers, grant data or free-form text.
  const disclosures = new Map<string, string>()
  async function evaluate(session: string, input: Record<string, unknown>, read: Read) {
    const result = await evaluateBound(state, session, input, read)
    const assessment = result.domain?.assessment
    if (!result.ok || !isPlainRecord(assessment)) return result
    const raw = isPlainRecord(assessment.decision) ? assessment.decision.findings : undefined
    const { status, highRiskExemption } = service.capability()
    const findings = []
    for (const row of Array.isArray(raw) ? raw : []) {
      if (!isPlainRecord(row) || typeof row.code !== 'string' || row.risk !== 'high_risk') continue
      const category = categoryForCode(APPROVED_HIGH_RISK_V1, row.code)
      if (!category || row.finding_id !== category.id + ':' + row.code) continue
      const accepted = status === 'available' && row.accepted === true && row.blocked === false
      findings.push({
        finding_id: row.finding_id,
        code: row.code,
        risk: row.risk,
        accepted,
        blocked: !accepted,
      })
    }
    const decision = { target, status, highRiskExemption, findings }
    const receipt = { ...result, domain: { ...result.domain, decision } }
    const key = disclosureKey(receipt)
    if (key) {
      disclosures.set(key, JSON.stringify({ decision }))
      if (disclosures.size > 256) disclosures.delete(disclosures.keys().next().value!)
    }
    return receipt
  }
  return {
    evaluate,
    decisions,
    disclosure(value: unknown) {
      const key = disclosureKey(value)
      return key ? disclosures.get(key) : undefined
    },
    requirementsForTask: (taskId: string) => ({ scope: 'delivery:' + taskId }),
    dispose() {
      consumed.clear()
      disclosures.clear()
      service.dispose()
    },
  }
}
export type DecisionTransport = ReturnType<typeof createDecisionTransport>
