import type {
  AggregationState,
  CheckContext,
  DecisionContext,
  DecisionError,
  DeclarationAssessment,
  DeliveryEvaluationRecord,
  DeliveryGateAggregate,
  DeliveryGateInput,
  DeliveryGateStatus,
  DeliveryVerdictState,
  FinalizedCoverage,
  FindingAssessment,
  HighRiskPolicy,
  RuleSummary,
} from './delivery-gate-types.js'
import { DELIVERY_GATE_SCHEMA_VERSION } from './delivery-gate-types.js'
import {
  HIGH_RISK_POLICY_UNAPPROVED,
  normalizeRequirements,
  resolveHighRiskPolicy,
} from './delivery-gate-policy.js'
import { normalizeEvaluation } from './delivery-gate-normalize.js'
import { normalizeDecisionSource } from './delivery-gate-decisions.js'
import {
  assessAllFindings,
  computeVerdict,
  EVIDENCE_BLOCKER_CODES,
  finalizeCoverage,
  mergeRecord,
  normalizeImages,
} from './delivery-gate-assess.js'
import { isText, sanitizeValue, uniq } from './delivery-gate-utils.js'

function createState(blockers: Set<string>): AggregationState {
  return {
    blockers,
    reasons: new Set(),
    rules: new Map(),
    findings: new Map(),
    declarations: new Map(),
    requiredRules: new Set(),
    requiredCoverage: new Set(),
    covered: new Set(),
    gaps: new Map(),
    geometries: new Set(),
    recordVerdicts: [],
    validRecords: 0,
  }
}

function createCheckContext(
  input: DeliveryGateInput,
  expectedRuleVersion: string | null,
  policy: HighRiskPolicy,
  blockers: Set<string>,
): CheckContext {
  return {
    taskId: input.task.taskId,
    sessionId: isText(input.task.sessionId) ? input.task.sessionId : null,
    acceptanceVersion: input.task.acceptanceVersion,
    expectedRuleVersion,
    policy,
    requirements: normalizeRequirements(input.task.requirements),
    currentResources: input.currentResources,
    ledgerEvidence: input.ledgerEvidence,
    blockers,
    staleIds: new Set(),
    usedIds: new Set(),
    ledgerIds: new Set((input.ledgerEvidence ?? []).map((item) => item.id)),
  }
}

function mergeEvaluations(
  evaluations: readonly DeliveryEvaluationRecord[],
  state: AggregationState,
  ctx: CheckContext,
  blockers: Set<string>,
): void {
  for (const raw of evaluations) {
    const issues: string[] = []
    const record = normalizeEvaluation(raw, issues)
    for (const issue of issues) blockers.add(issue)
    if (record) mergeRecord(state, record, ctx)
  }
}

interface AggregateOutcome {
  status: DeliveryGateStatus
  clean: boolean
  verdictState: DeliveryVerdictState
  rules: RuleSummary[]
}

function summarizeOutcome(
  state: AggregationState,
  blockers: Set<string>,
  assessed: { declarations: DeclarationAssessment[]; findings: FindingAssessment[] },
  finalized: FinalizedCoverage,
): AggregateOutcome {
  const rules = [...state.rules.values()].sort((a, b) => a.ruleId.localeCompare(b.ruleId))
  const verdictState = computeVerdict(state, assessed.findings, rules, finalized.coverage)
  for (const reason of state.reasons) {
    if (EVIDENCE_BLOCKER_CODES.has(reason)) blockers.add(reason)
  }
  const anyBlocked =
    blockers.size > 0 || assessed.findings.some((item) => item.blocked) || finalized.gaps.length > 0
  const anyDeferred = !anyBlocked && assessed.findings.some((item) => item.deferred)
  const status: DeliveryGateStatus = anyBlocked ? 'blocked' : anyDeferred ? 'deferred' : 'released'
  const clean =
    status === 'released' &&
    verdictState === 'pass' &&
    assessed.findings.length === 0 &&
    finalized.gaps.length === 0 &&
    blockers.size === 0
  return { status, clean, verdictState, rules }
}

const EVALUATION_BLOCKERS = new Set([
  'evaluation-delivery-blocked',
  'evaluation-delivery-deferred',
  'evaluation-source-missing',
  'evaluation-invalid',
])

function applyEvaluationBlockers(input: DeliveryGateInput, blockers: Set<string>): void {
  if (!Array.isArray(input.evaluationBlockers)) return
  for (const blocker of input.evaluationBlockers) {
    if (typeof blocker === 'string' && EVALUATION_BLOCKERS.has(blocker)) blockers.add(blocker)
  }
}

export function aggregateDeliveryGate(input: DeliveryGateInput): DeliveryGateAggregate {
  const resolved = resolveHighRiskPolicy(input.highRiskPolicy)
  const policy = resolved.policy
  const expectedRuleVersion = isText(input.expectedRuleVersion) ? input.expectedRuleVersion : null
  const blockers = new Set<string>()
  if (resolved.unapproved) blockers.add(HIGH_RISK_POLICY_UNAPPROVED)
  if (expectedRuleVersion === null) blockers.add('delivery-context-missing')
  applyEvaluationBlockers(input, blockers)
  const evaluations = Array.isArray(input.evaluations) ? input.evaluations : []
  if (evaluations.length === 0) blockers.add('delivery-evidence-missing')
  const ctx = createCheckContext(input, expectedRuleVersion, policy, blockers)
  const state = createState(blockers)
  mergeEvaluations(evaluations, state, ctx, blockers)
  const finalized = finalizeCoverage(state)
  const decisionSource = normalizeDecisionSource(input.decisions?.source)
  const decisionErrors: DecisionError[] = []
  const decisionCtx: DecisionContext = {
    ...ctx,
    geometry: state.geometries.size === 1 ? [...state.geometries][0]! : null,
    decisions: input.decisions,
  }
  const assessed = assessAllFindings(state, input, ctx, decisionCtx, decisionErrors)
  const outcome = summarizeOutcome(state, blockers, assessed, finalized)
  const reasons = uniq([
    ...blockers,
    ...state.reasons,
    ...(finalized.gaps.length > 0 ? ['coverage-degraded'] : []),
  ])
  const result: DeliveryGateAggregate = {
    schemaVersion: DELIVERY_GATE_SCHEMA_VERSION,
    taskId: input.task.taskId,
    acceptanceVersion: input.task.acceptanceVersion,
    status: outcome.status,
    clean: outcome.clean,
    verdictState: outcome.verdictState,
    ruleVersion: expectedRuleVersion,
    highRiskRuleVersion: policy.ruleVersion,
    reasons,
    rules: outcome.rules,
    requiredRules: [...state.requiredRules].sort(),
    missingRules: finalized.missingRules,
    missingCoverage: finalized.missingCoverage,
    coverage: finalized.coverage,
    coverageGaps: finalized.gaps,
    findings: assessed.findings,
    declarations: assessed.declarations,
    decisionSource,
    decisionErrors,
    evidence: {
      ledgerIds: [...ctx.ledgerIds].sort(),
      usedIds: [...ctx.usedIds].sort(),
      staleIds: [...ctx.staleIds].sort(),
    },
    optionalEvidence: { images: normalizeImages(input.optionalEvidence) },
    geometrySha256: decisionCtx.geometry,
  }
  return sanitizeValue(result, input.sanitizeText)
}
