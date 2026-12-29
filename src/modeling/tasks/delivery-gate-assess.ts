import type {
  AggregationState,
  CheckContext,
  Coverage,
  CoverageGap,
  DecisionContext,
  DecisionError,
  DeclarationAssessment,
  DeliveryEvaluationRecord,
  DeliveryFinding,
  DeliveryFindingRisk,
  DeliveryGateAggregate,
  DeliveryGateInput,
  DeliveryStage,
  DeliveryVerdictState,
  Disclosure,
  FinalizedCoverage,
  FindingAssessment,
  RuleSummary,
} from './delivery-gate-types.js'
import {
  categoryApplicable,
  categoryForCode,
  HIGH_RISK_POLICY_UNAPPROVED,
} from './delivery-gate-policy.js'
import { checkRecordBinding, declarationState } from './delivery-gate-checks.js'
import { resolveDecision } from './delivery-gate-decisions.js'
import { computedVerdict } from './delivery-gate-normalize.js'
import { stable, uniq } from './delivery-gate-utils.js'

export const EVIDENCE_BLOCKER_CODES = new Set([
  'evaluation-invalid',
  'evaluation-untrusted-claim',
  'evidence-binding-mismatch',
  'evidence-stale',
  'acceptance-version-mismatch',
  'rule-version-mismatch',
  'high-risk-version-mismatch',
  'resource-revision-mismatch',
  'resource-unavailable',
  'coverage-incomplete',
  'coverage-degraded',
  'required-rule-missing',
  'required-coverage-missing',
  'verdict-mismatch',
  'rule-conflict',
  'task-mismatch',
  'geometry-mismatch',
  'delivery-evidence-missing',
  'delivery-context-missing',
  'evaluation-delivery-blocked',
  'evaluation-delivery-deferred',
  HIGH_RISK_POLICY_UNAPPROVED,
])

function mergeRules(
  state: AggregationState,
  record: DeliveryEvaluationRecord,
  blockers: Set<string>,
): void {
  for (const rule of record.results) {
    const existing = state.rules.get(rule.ruleId)
    if (existing) {
      if (existing.outcome !== rule.outcome) blockers.add('rule-conflict')
      continue
    }
    state.rules.set(rule.ruleId, {
      ruleId: rule.ruleId,
      outcome: rule.outcome,
      required: false,
      coverage: rule.coverage,
      findings: rule.findings,
    })
  }
}

function mergeCoverage(state: AggregationState, record: DeliveryEvaluationRecord): void {
  for (const id of record.requiredRules) state.requiredRules.add(id)
  for (const domain of record.requiredCoverage ?? []) state.requiredCoverage.add(domain)
  for (const domain of record.coverage.covered) state.covered.add(domain)
  for (const gap of record.coverage.gaps) state.gaps.set(stable(gap), gap)
}

function mergeFindings(
  state: AggregationState,
  record: DeliveryEvaluationRecord,
  blockers: Set<string>,
): void {
  for (const finding of record.findings) {
    const existing = state.findings.get(finding.findingId)
    if (existing && stable(existing) !== stable(finding)) {
      blockers.add('evaluation-invalid')
    } else {
      state.findings.set(finding.findingId, finding)
    }
  }
}

function mergeDeclarations(
  state: AggregationState,
  record: DeliveryEvaluationRecord,
  blockers: Set<string>,
): void {
  for (const declaration of record.declarations ?? []) {
    const existing = state.declarations.get(declaration.findingId)
    if (existing && stable(existing.declaration) !== stable(declaration)) {
      blockers.add('declaration-conflict')
    } else if (!existing) {
      state.declarations.set(declaration.findingId, { declaration, record })
    }
  }
}

export function mergeRecord(
  state: AggregationState,
  record: DeliveryEvaluationRecord,
  ctx: CheckContext,
): void {
  checkRecordBinding(record, ctx)
  state.validRecords += 1
  state.geometries.add(record.geometrySha256)
  mergeRules(state, record, ctx.blockers)
  mergeCoverage(state, record)
  mergeFindings(state, record, ctx.blockers)
  mergeDeclarations(state, record, ctx.blockers)
  const computed = computedVerdict(record)
  state.recordVerdicts.push(computed)
  if (record.verdict !== computed) ctx.blockers.add('verdict-mismatch')
}

function addMissingCoverageGap(state: AggregationState, domain: string): void {
  const exists = [...state.gaps.values()].some((gap) => gap.domain === domain)
  if (exists) return
  const gap = { domain, reason: 'required_coverage_missing', detail: '' }
  state.gaps.set(stable(gap), gap)
}

function summarizeCoverage(state: AggregationState, gaps: CoverageGap[]): Coverage {
  if (state.validRecords === 0) return { status: 'unavailable', covered: [], gaps: [] }
  const covered = uniq([...state.covered])
  if (gaps.length > 0) {
    return { status: state.covered.size > 0 ? 'partial' : 'unavailable', covered, gaps }
  }
  return { status: state.covered.size > 0 ? 'complete' : 'unavailable', covered, gaps: [] }
}

export function finalizeCoverage(state: AggregationState): FinalizedCoverage {
  const { blockers } = state
  const missingRules = [...state.requiredRules].filter((id) => !state.rules.has(id)).sort()
  if (missingRules.length > 0) blockers.add('required-rule-missing')
  for (const rule of state.rules.values()) rule.required = state.requiredRules.has(rule.ruleId)
  const missingCoverage = [...state.requiredCoverage]
    .filter((domain) => !state.covered.has(domain))
    .sort()
  if (missingCoverage.length > 0) blockers.add('required-coverage-missing')
  for (const domain of missingCoverage) addMissingCoverageGap(state, domain)
  if (state.gaps.size > 0) blockers.add('coverage-degraded')
  if (state.geometries.size > 1) blockers.add('geometry-mismatch')
  const gaps = [...state.gaps.values()].sort((a, b) => stable(a).localeCompare(stable(b)))
  return { coverage: summarizeCoverage(state, gaps), missingRules, missingCoverage, gaps }
}

interface HighRiskOutcome {
  accepted: boolean
  acceptance: Disclosure | null
  blocked: boolean
  riskDisclosure: string
}

function highRiskAssessment(
  finding: DeliveryFinding,
  decisionCtx: DecisionContext,
  decisionErrors: DecisionError[],
  reasons: Set<string>,
): HighRiskOutcome {
  const resolution = resolveDecision(finding, decisionCtx)
  decisionErrors.push(...resolution.errors)
  for (const reason of resolution.reasons) reasons.add(reason)
  if (resolution.accepted && resolution.acceptance) {
    reasons.add('high-risk-accepted')
    return {
      accepted: true,
      acceptance: resolution.acceptance,
      blocked: false,
      riskDisclosure:
        'original-high-risk-finding-retained; high-risk accepted by verified decision ' +
        resolution.acceptance.decisionId,
    }
  }
  reasons.add('high-risk-unaccepted')
  return {
    accepted: false,
    acceptance: resolution.acceptance,
    blocked: true,
    riskDisclosure: 'original-high-risk-finding-retained; high-risk unaccepted',
  }
}

function otherRiskAssessment(
  risk: DeliveryFindingRisk,
  declaration: DeclarationAssessment | null,
  stage: DeliveryStage | undefined,
  reasons: Set<string>,
): { blocked: boolean; deferred: boolean } {
  if (risk === 'unknown') {
    reasons.add('classification-unknown')
    return { blocked: true, deferred: false }
  }
  if (!declaration) {
    reasons.add('finding-unresolved')
    return { blocked: true, deferred: false }
  }
  if (declaration.state === 'stale') {
    reasons.add('exception-stale')
    reasons.add(declaration.reason)
    return { blocked: true, deferred: false }
  }
  if (declaration.state === 'unmatched') {
    reasons.add('finding-unresolved')
    return { blocked: true, deferred: false }
  }
  if (stage === 'intermediate') {
    reasons.add('declaration-pending')
    return { blocked: false, deferred: true }
  }
  reasons.add('declaration-pending')
  return { blocked: true, deferred: false }
}

export function assessFinding(
  finding: DeliveryFinding,
  state: AggregationState,
  input: DeliveryGateInput,
  ctx: CheckContext,
  decisionCtx: DecisionContext,
  declaration: DeclarationAssessment | null,
  decisionErrors: DecisionError[],
): FindingAssessment {
  const category = categoryForCode(ctx.policy, finding.code)
  const applicable = category ? categoryApplicable(category, ctx.requirements) : false
  const risk: DeliveryFindingRisk = category
    ? applicable
      ? 'high_risk'
      : 'not_high_risk'
    : 'unknown'
  const reasons = new Set<string>()
  let accepted = false
  let acceptance: Disclosure | null = null
  let blocked: boolean
  let deferred = false
  let riskDisclosure: string | null = null
  if (risk === 'high_risk') {
    const outcome = highRiskAssessment(finding, decisionCtx, decisionErrors, reasons)
    accepted = outcome.accepted
    acceptance = outcome.acceptance
    blocked = outcome.blocked
    riskDisclosure = outcome.riskDisclosure
  } else {
    const outcome = otherRiskAssessment(risk, declaration, input.stage, reasons)
    blocked = outcome.blocked
    deferred = outcome.deferred
  }
  for (const reason of reasons) state.reasons.add(reason)
  return {
    ...finding,
    risk,
    categoryId: category?.id ?? null,
    applicable,
    declaration,
    accepted,
    acceptance,
    blocked,
    deferred,
    reasons: [...reasons].sort(),
    riskDisclosure,
  }
}

export function assessAllFindings(
  state: AggregationState,
  input: DeliveryGateInput,
  ctx: CheckContext,
  decisionCtx: DecisionContext,
  decisionErrors: DecisionError[],
): { declarations: DeclarationAssessment[]; findings: FindingAssessment[] } {
  const declarationByFinding = new Map<string, DeclarationAssessment>()
  const declarations: DeclarationAssessment[] = []
  for (const [findingId, entry] of state.declarations) {
    const finding = state.findings.get(findingId)
    const assessment: DeclarationAssessment = finding
      ? declarationState(finding, entry.declaration, entry.record)
      : {
          findingId,
          state: 'unmatched',
          reason: 'finding_missing',
          declaration: entry.declaration,
        }
    declarations.push(assessment)
    declarationByFinding.set(findingId, assessment)
  }
  declarations.sort((a, b) => a.findingId.localeCompare(b.findingId))
  const findings = [...state.findings.values()]
    .sort((a, b) => a.findingId.localeCompare(b.findingId))
    .map((finding) =>
      assessFinding(
        finding,
        state,
        input,
        ctx,
        decisionCtx,
        declarationByFinding.get(finding.findingId) ?? null,
        decisionErrors,
      ),
    )
  return { declarations, findings }
}

export function computeVerdict(
  state: AggregationState,
  findings: readonly FindingAssessment[],
  rules: readonly RuleSummary[],
  coverage: Coverage,
): DeliveryVerdictState {
  if (state.validRecords === 0) return 'unavailable'
  if (
    findings.some((item) => item.reasons.includes('finding-unresolved')) ||
    state.findings.size > 0 ||
    state.recordVerdicts.some((verdict) => verdict === 'fail')
  ) {
    return 'fail'
  }
  const blocked = [...EVIDENCE_BLOCKER_CODES].some((code) => state.blockers.has(code))
  if (
    blocked ||
    rules.some((rule) => rule.outcome === 'degraded') ||
    coverage.status !== 'complete'
  ) {
    return 'degraded'
  }
  return 'pass'
}

export function normalizeImages(
  value: DeliveryGateInput['optionalEvidence'],
): DeliveryGateAggregate['optionalEvidence']['images'] {
  const raw = value?.images
  const present =
    typeof raw === 'number' && Number.isFinite(raw)
      ? Math.max(0, Math.floor(raw))
      : Array.isArray(raw)
        ? raw.length
        : 0
  return {
    present,
    missing: present === 0,
    required: false as const,
    effect: 'not-required' as const,
  }
}
