/** 6.10 结构化交付门聚合：只读复查验收版本、规则、资源、覆盖、原始 findings、例外声明与可信人工决定；无数据、过期、降级、未知分类或未接受高风险一律 fail closed；不写账本、不自动完成、不放宽 gate_deliver。 */
import {
  verifyDecisionGrant,
  type DecisionEvaluationRequest,
  type DecisionPublicJwk,
  type HumanDecisionReference,
} from './decision-grants.js'
import { isVerifiedHumanDecisionReference } from './human-decisions.js'
import type { DerivedLedger, DerivedTask, EvidenceCoverage, ResourceStamp } from './types.js'

// prettier-ignore
export const DELIVERY_GATE_SCHEMA_VERSION = 1 as const
// prettier-ignore
export type DeliveryGateStatus = 'blocked' | 'deferred' | 'released'
// prettier-ignore
export type DeliveryVerdictState = 'pass' | 'fail' | 'degraded' | 'unavailable'
// prettier-ignore
export type DeliveryStage = 'intermediate' | 'final'
// prettier-ignore
export type DeliveryFindingRisk = 'high_risk' | 'not_high_risk' | 'unknown'
// prettier-ignore
type Outcome = 'pass' | 'fail' | 'degraded'
// prettier-ignore
type Loc = { kind: string; data: Record<string, unknown> }
// prettier-ignore
type CovGap = { domain: string; reason: string; detail: string }
// prettier-ignore
type Cov = { status: 'complete' | 'partial' | 'unavailable'; covered: string[]; gaps: CovGap[] }
// prettier-ignore
export type DeliveryFinding = { findingId: string; ruleId: string; code: string; message: string; locator: Loc }
// prettier-ignore
type RuleRes = { ruleId: string; outcome: Outcome; coverage: Cov; findings: DeliveryFinding[] }
// prettier-ignore
type Decl = { findingId: string; locator: Loc; reason: string; impact: string; stage: string; revisions: ResourceStamp[]; ruleVersion: string; geometrySha256: string }
// prettier-ignore
export type DeliveryEvaluationRecord = { evidenceId: string; digest: string; taskId: string; acceptanceVersion: number; ruleVersion: string; highRiskRuleVersion: string; geometrySha256: string; resources: ResourceStamp[]; coverage: Cov; verdict: Outcome; requiredRules: string[]; requiredCoverage?: string[]; results: RuleRes[]; findings: DeliveryFinding[]; declarations?: Decl[] }
// prettier-ignore
type LedgerEv = { id: string; digest: string | null; resources: ResourceStamp[]; ruleVersion: string; acceptanceVersion: number; coverage?: EvidenceCoverage; fresh?: boolean; staleReasons?: readonly string[] }
// prettier-ignore
type Req = { requiresEvaluatedGeometry: boolean; requiresWatertightOrPrintable: boolean; requiresNonemptyDeliverable: boolean; scope: string | null }
// prettier-ignore
type Cat = { id: string; ruleVersion: string; disposition: 'high_risk_block'; requiresExplicitCommitment: boolean; applicability: 'evaluated' | 'watertight' | 'nonempty'; codes: readonly string[] }
// prettier-ignore
type Policy = { ruleVersion: string; categories: readonly Cat[] }
// prettier-ignore
type Src = { status: 'available' | 'unavailable'; target: string | null; reason: string }
// prettier-ignore
type Attempt = { sidecar: { version: 1; grant: string | null; public_keys: Readonly<Record<string, DecisionPublicJwk>>; decision_id: string | null; request_sha256: string | null; kid: string | null }; request: DecisionEvaluationRequest; reference: HumanDecisionReference; now: number }
// prettier-ignore
type Trust = { source: Src; now: number; verifiedReferences?: readonly unknown[]; attempts?: Readonly<Record<string, Attempt>> }
// prettier-ignore
export type DeliveryGateInput = { task: { taskId: string; sessionId?: string; acceptanceVersion: number; requirements?: Partial<Req> }; expectedRuleVersion?: string; highRiskPolicy?: Policy; currentResources?: Readonly<Record<string, number | ResourceStamp>>; evaluations: readonly DeliveryEvaluationRecord[]; ledgerEvidence?: readonly LedgerEv[]; decisions?: Trust; stage?: DeliveryStage; optionalEvidence?: { images?: number | readonly unknown[] }; sanitizeText?: (value: string, max?: number) => string }
// prettier-ignore
type Disclosure = { decisionId: string; originEvent: string; userId: string; sessionId: string; taskId: string; scope: string; geometrySha256: string; ruleVersion: string; expiresAt: number; verifiedBy: 'verified-reference' | 'verified-grant' }
// prettier-ignore
type DeclAssess = { findingId: string; state: 'declared_pending' | 'stale' | 'unmatched'; reason: string; declaration: Decl | null }
// prettier-ignore
type FindingAssess = DeliveryFinding & { risk: DeliveryFindingRisk; categoryId: string | null; applicable: boolean; declaration: DeclAssess | null; accepted: boolean; acceptance: Disclosure | null; blocked: boolean; deferred: boolean; reasons: string[]; riskDisclosure: string | null }
// prettier-ignore
type RuleSummary = { ruleId: string; outcome: Outcome; required: boolean; coverage: Cov; findings: DeliveryFinding[] }
// prettier-ignore
type DecisionError = { findingId: string; code: string; reason: string }
// prettier-ignore
export type DeliveryGateAggregate = { schemaVersion: typeof DELIVERY_GATE_SCHEMA_VERSION; taskId: string; acceptanceVersion: number; status: DeliveryGateStatus; clean: boolean; verdictState: DeliveryVerdictState; ruleVersion: string | null; highRiskRuleVersion: string; reasons: string[]; rules: RuleSummary[]; requiredRules: string[]; missingRules: string[]; missingCoverage: string[]; coverage: Cov; coverageGaps: CovGap[]; findings: FindingAssess[]; declarations: DeclAssess[]; decisionSource: Src; decisionErrors: DecisionError[]; evidence: { ledgerIds: string[]; usedIds: string[]; staleIds: string[] }; optionalEvidence: { images: { present: number; missing: boolean; required: false; effect: 'not-required' } }; geometrySha256: string | null }
// prettier-ignore
export type DeliveryGateSummary = { status: DeliveryGateStatus; clean: boolean; taskCount: number; releasedCount: number; blockedCount: number; deferredCount: number; reasons: string[] }
// prettier-ignore
export type DeliveryProjectionContext = { expectedRuleVersion?: string; highRiskPolicy?: Policy; evaluationsByTask?: Readonly<Record<string, readonly DeliveryEvaluationRecord[]>>; decisions?: Trust; stage?: DeliveryStage; requirementsByTask?: Readonly<Record<string, Partial<Req>>>; currentResources?: Readonly<Record<string, number | ResourceStamp>> }
// prettier-ignore
const C = (id: string, applicability: Cat['applicability'], commitment: boolean, facts: string[]): Cat => ({ id, ruleVersion: 'high-risk-v1', disposition: 'high_risk_block', requiresExplicitCommitment: commitment, applicability, codes: [id, ...facts.flatMap((fact) => [fact, fact.replaceAll('_', '-')])] })
/** 与 6.0 已批准 high-risk-v1 对齐；改类必须更新批准 fixture 与规则版本。 */
// prettier-ignore
export const APPROVED_HIGH_RISK_V1: Policy = { ruleVersion: 'high-risk-v1', categories: [C('non-finite-coordinates', 'evaluated', false, ['evaluated_vertex_coordinate_non_finite']), C('evaluation-unavailable', 'evaluated', false, ['evaluated_stack_failed']), C('watertight-printability-promise-violated', 'watertight', true, ['evaluated_boundary_edges_present', 'evaluated_non_manifold_edges_present']), C('inconsistent-solid-orientation', 'watertight', true, ['evaluated_closed_solid_winding_inconsistent']), C('unusable-evaluated-geometry', 'nonempty', false, ['evaluated_deliverable_empty', 'evaluated_faces_all_zero_area'])] }
// prettier-ignore
const TRUST_KEYS = new Set(['accepted', 'confirmed', 'userAccepted', 'user_accepted', 'waived', 'waiver', 'pass_with_risk', 'passWithRisk', 'clean', 'verified'])
// prettier-ignore
const EVIDENCE_BLOCKERS = new Set(['evaluation-invalid', 'evaluation-untrusted-claim', 'evidence-binding-mismatch', 'evidence-stale', 'acceptance-version-mismatch', 'rule-version-mismatch', 'high-risk-version-mismatch', 'resource-revision-mismatch', 'resource-unavailable', 'coverage-incomplete', 'coverage-degraded', 'required-rule-missing', 'required-coverage-missing', 'verdict-mismatch', 'rule-conflict', 'task-mismatch', 'geometry-mismatch', 'delivery-evidence-missing', 'delivery-context-missing'])
// prettier-ignore
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
// prettier-ignore
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
// prettier-ignore
const isSha = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
// prettier-ignore
const isInt = (v: unknown, min = 0): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min
// prettier-ignore
const uniq = (items: readonly string[]): string[] => [...new Set(items)].sort()
// prettier-ignore
function stable(v: unknown): string { if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']'; if (isRecord(v)) { const keys = Object.keys(v).filter((key) => v[key] !== undefined).sort(); return '{' + keys.map((key) => JSON.stringify(key) + ':' + stable(v[key])).join(',') + '}' } return JSON.stringify(v) }
// prettier-ignore
function hasTrustClaim(v: unknown, depth = 0): boolean { if (depth > 8) return false; if (Array.isArray(v)) return v.some((item) => hasTrustClaim(item, depth + 1)); if (!isRecord(v)) return false; return Object.entries(v).some(([key, item]) => TRUST_KEYS.has(key) || hasTrustClaim(item, depth + 1)) }
// prettier-ignore
function normalizeCoverage(v: unknown, issues: string[]): Cov {
  if (!isRecord(v) || !Array.isArray(v.covered) || !Array.isArray(v.gaps)) { issues.push('evaluation-invalid'); return { status: 'unavailable', covered: [], gaps: [] } }
  const covered = uniq(v.covered.filter(isText)); const gaps: CovGap[] = []
  for (const gap of v.gaps) { if (!isRecord(gap) || !isText(gap.domain) || !isText(gap.reason)) issues.push('evaluation-invalid'); else gaps.push({ domain: gap.domain, reason: gap.reason, detail: typeof gap.detail === 'string' ? gap.detail : '' }) }
  const status = v.status; const valid = status === 'complete' || status === 'partial' || status === 'unavailable'
  const ok = valid && (status === 'complete' ? gaps.length === 0 && covered.length > 0 : status === 'partial' ? gaps.length > 0 && covered.length > 0 : gaps.length > 0 && covered.length === 0)
  if (!ok) issues.push('evaluation-invalid')
  return { status: valid ? status : 'unavailable', covered, gaps: gaps.sort((a, b) => stable(a).localeCompare(stable(b))) }
}
// prettier-ignore
function normalizeStamps(v: unknown, issues: string[], nonEmpty: boolean): ResourceStamp[] {
  const list = Array.isArray(v) && (!nonEmpty || v.length > 0) ? v : (issues.push('evaluation-invalid'), []); const out: ResourceStamp[] = []
  for (const item of list) { if (!isRecord(item) || !isText(item.resourceId) || !isInt(item.revision, 1)) { issues.push('evaluation-invalid'); continue } out.push({ resourceId: item.resourceId, revision: item.revision, ...(isText(item.kind) ? { kind: item.kind as ResourceStamp['kind'] } : {}), ...(isInt(item.generation, 0) ? { generation: item.generation } : {}) }) }
  return out
}
// prettier-ignore
const normalizeLocator = (v: unknown): Loc | null => (isRecord(v) && isText(v.kind) && isRecord(v.data) ? { kind: v.kind, data: v.data } : null)
// prettier-ignore
function normalizeFinding(v: unknown, issues: string[]): DeliveryFinding | null {
  if (!isRecord(v) || !['findingId', 'ruleId', 'code', 'message'].every((key) => isText(v[key]))) { issues.push('evaluation-invalid'); return null }
  const locator = normalizeLocator(v.locator); if (!locator) { issues.push('evaluation-invalid'); return null }
  return { findingId: v.findingId as string, ruleId: v.ruleId as string, code: v.code as string, message: v.message as string, locator }
}
// prettier-ignore
function normalizeRuleResult(v: unknown, issues: string[]): RuleRes | null {
  const outcome = isRecord(v) ? v.outcome : null
  if (!isRecord(v) || !isText(v.ruleId) || !Array.isArray(v.findings) || (outcome !== 'pass' && outcome !== 'fail' && outcome !== 'degraded')) { issues.push('evaluation-invalid'); return null }
  const coverage = normalizeCoverage(v.coverage, issues); const findings = v.findings.map((x: unknown) => normalizeFinding(x, issues)).filter((x: DeliveryFinding | null): x is DeliveryFinding => x !== null)
  if (findings.some((finding) => finding.ruleId !== v.ruleId)) issues.push('evaluation-invalid')
  const ok = outcome === 'pass' ? findings.length === 0 && coverage.status === 'complete' : outcome === 'fail' ? findings.length > 0 : findings.length === 0 && coverage.status !== 'complete'
  if (!ok) issues.push('evaluation-invalid')
  return { ruleId: v.ruleId as string, outcome, coverage, findings }
}
// prettier-ignore
function normalizeDeclaration(v: unknown, issues: string[]): Decl | null {
  if (!isRecord(v) || !['findingId', 'reason', 'impact', 'stage', 'ruleVersion'].every((key) => isText(v[key])) || !isSha(v.geometrySha256)) { issues.push('evaluation-invalid'); return null }
  const locator = normalizeLocator(v.locator); if (!locator) { issues.push('evaluation-invalid'); return null }
  return { findingId: v.findingId as string, locator, reason: v.reason as string, impact: v.impact as string, stage: v.stage as string, revisions: normalizeStamps(v.revisions, issues, true), ruleVersion: v.ruleVersion as string, geometrySha256: v.geometrySha256 as string }
}
// prettier-ignore
function normalizeEvaluation(v: unknown, issues: string[]): DeliveryEvaluationRecord | null {
  if (!isRecord(v)) { issues.push('evaluation-invalid'); return null }
  if (hasTrustClaim(v)) issues.push('evaluation-untrusted-claim')
  const verdict = v.verdict
  const bad = !isText(v.evidenceId) || !isSha(v.digest) || !isText(v.taskId) || !isInt(v.acceptanceVersion, 1) || !isText(v.ruleVersion) || !isText(v.highRiskRuleVersion) || !isSha(v.geometrySha256) || (verdict !== 'pass' && verdict !== 'fail' && verdict !== 'degraded') || !Array.isArray(v.requiredRules) || v.requiredRules.length === 0 || v.requiredRules.some((x: unknown) => !isText(x)) || (v.requiredCoverage !== undefined && (!Array.isArray(v.requiredCoverage) || v.requiredCoverage.some((x: unknown) => !isText(x)))) || !Array.isArray(v.results) || v.results.length === 0 || !Array.isArray(v.findings)
  if (bad) { issues.push('evaluation-invalid'); return null }
  const results: RuleRes[] = (v.results as unknown[]).map((x: unknown) => normalizeRuleResult(x, issues)).filter((x: RuleRes | null): x is RuleRes => x !== null)
  const findings: DeliveryFinding[] = (v.findings as unknown[]).map((x: unknown) => normalizeFinding(x, issues)).filter((x: DeliveryFinding | null): x is DeliveryFinding => x !== null)
  const declarations: Decl[] = Array.isArray(v.declarations) ? (v.declarations as unknown[]).map((x: unknown) => normalizeDeclaration(x, issues)).filter((x: Decl | null): x is Decl => x !== null) : []
  const union = results.flatMap((r) => r.findings).map((f) => f.findingId).sort()
  if (stable(union) !== stable(findings.map((f) => f.findingId).sort())) issues.push('evaluation-invalid')
  return { evidenceId: v.evidenceId as string, digest: v.digest as string, taskId: v.taskId as string, acceptanceVersion: v.acceptanceVersion as number, ruleVersion: v.ruleVersion as string, highRiskRuleVersion: v.highRiskRuleVersion as string, geometrySha256: v.geometrySha256 as string, resources: normalizeStamps(v.resources, issues, true), coverage: normalizeCoverage(v.coverage, issues), verdict: verdict as Outcome, requiredRules: uniq(v.requiredRules as string[]), requiredCoverage: uniq((v.requiredCoverage ?? []) as string[]), results, findings, declarations }
}
// prettier-ignore
function computedVerdict(record: DeliveryEvaluationRecord): DeliveryVerdictState {
  if (record.results.some((r) => r.outcome === 'fail') || record.findings.length > 0) return 'fail'
  const missRule = record.requiredRules.some((id) => !record.results.some((r) => r.ruleId === id)); const missCov = (record.requiredCoverage ?? []).some((d) => !record.coverage.covered.includes(d))
  return record.results.some((r) => r.outcome === 'degraded') || record.coverage.status !== 'complete' || missRule || missCov ? 'degraded' : 'pass'
}
// prettier-ignore
const stampKey = (s: ResourceStamp): string => [s.resourceId, s.revision, s.kind ?? '', s.generation ?? ''].join('|')
// prettier-ignore
const sameStampSet = (a: readonly ResourceStamp[], b: readonly ResourceStamp[]): boolean => stable(a.map(stampKey).sort()) === stable(b.map(stampKey).sort())
// prettier-ignore
function resourceIssue(resources: readonly ResourceStamp[], current: Readonly<Record<string, number | ResourceStamp>> | undefined): string | null {
  for (const stamp of resources) {
    if (!current || !Object.hasOwn(current, stamp.resourceId)) return 'resource-unavailable'
    const live = current[stamp.resourceId]
    if (typeof live === 'number') { if (live !== stamp.revision) return 'resource-revision-mismatch'; continue }
    if (!isRecord(live)) return 'resource-unavailable'
    if (live.revision !== stamp.revision) return 'resource-revision-mismatch'
    if (stamp.kind !== undefined && live.kind !== undefined && live.kind !== stamp.kind) return 'resource-revision-mismatch'
    if (stamp.generation !== undefined && live.generation !== undefined && live.generation !== stamp.generation) return 'resource-revision-mismatch'
  }
  return null
}
// prettier-ignore
const categoryForCode = (policy: Policy, code: string) => policy.categories.find((category) => category.codes.includes(code)) ?? null
// prettier-ignore
const categoryApplicable = (category: Cat, req: Req): boolean => category.requiresExplicitCommitment ? req.requiresWatertightOrPrintable : category.applicability === 'nonempty' ? req.requiresNonemptyDeliverable : req.requiresEvaluatedGeometry
// prettier-ignore
const normalizeRequirements = (v: Partial<Req> | undefined): Req => ({ requiresEvaluatedGeometry: v?.requiresEvaluatedGeometry ?? true, requiresWatertightOrPrintable: v?.requiresWatertightOrPrintable ?? false, requiresNonemptyDeliverable: v?.requiresNonemptyDeliverable ?? true, scope: isText(v?.scope) ? v.scope : null })
// prettier-ignore
function normalizeDecisionSource(v: unknown): Src { if (!isRecord(v) || (v.status !== 'available' && v.status !== 'unavailable')) return { status: 'unavailable', target: null, reason: 'decision-source-not-provided' }; return { status: v.status, target: isText(v.target) ? v.target : null, reason: isText(v.reason) ? v.reason : v.status } }
// prettier-ignore
interface CheckContext { taskId: string; sessionId: string | null; acceptanceVersion: number; expectedRuleVersion: string | null; policy: Policy; requirements: Req; currentResources?: Readonly<Record<string, number | ResourceStamp>>; ledgerEvidence?: readonly LedgerEv[]; blockers: Set<string>; staleIds: Set<string>; usedIds: Set<string>; ledgerIds: Set<string> }
// prettier-ignore
function checkRecordBinding(record: DeliveryEvaluationRecord, ctx: CheckContext): void {
  const { blockers } = ctx; ctx.usedIds.add(record.evidenceId)
  if (record.taskId !== ctx.taskId) blockers.add('task-mismatch')
  if (record.acceptanceVersion !== ctx.acceptanceVersion) blockers.add('acceptance-version-mismatch')
  if (record.highRiskRuleVersion !== ctx.policy.ruleVersion) blockers.add('high-risk-version-mismatch')
  if (ctx.expectedRuleVersion === null) blockers.add('delivery-context-missing'); else if (record.ruleVersion !== ctx.expectedRuleVersion) blockers.add('rule-version-mismatch')
  if (record.coverage.status !== 'complete') blockers.add('coverage-incomplete')
  const own = resourceIssue(record.resources, ctx.currentResources); if (own) blockers.add(own)
  const ledger = ctx.ledgerEvidence?.find((item) => item.id === record.evidenceId)
  if (!ledger) { blockers.add('evidence-binding-mismatch'); ctx.staleIds.add(record.evidenceId); return }
  if (ledger.digest !== record.digest) blockers.add('evidence-binding-mismatch')
  if (ledger.acceptanceVersion !== ctx.acceptanceVersion) blockers.add('acceptance-version-mismatch')
  if (ctx.expectedRuleVersion !== null && ledger.ruleVersion !== ctx.expectedRuleVersion) blockers.add('rule-version-mismatch')
  if (ledger.coverage !== 'complete') blockers.add('coverage-incomplete')
  if (ledger.fresh !== true || (ledger.staleReasons?.length ?? 0) > 0) { blockers.add('evidence-stale'); ctx.staleIds.add(record.evidenceId); for (const reason of ledger.staleReasons ?? []) if (isText(reason)) blockers.add(reason) }
  const ledgerResource = resourceIssue(ledger.resources, ctx.currentResources); if (ledgerResource) blockers.add(ledgerResource)
  if (!sameStampSet(ledger.resources, record.resources)) blockers.add('evidence-binding-mismatch')
}
// prettier-ignore
function declarationState(finding: DeliveryFinding, declaration: Decl, record: DeliveryEvaluationRecord): DeclAssess {
  let reason = 'pending_confirmation'
  if (declaration.geometrySha256 !== record.geometrySha256) reason = 'fingerprint_changed'
  else if (!sameStampSet(declaration.revisions, record.resources)) reason = 'revision_changed'
  else if (declaration.ruleVersion !== record.ruleVersion) reason = 'rule_version_changed'
  else if (stable(declaration.locator) !== stable(finding.locator)) reason = 'locator_changed'
  return { findingId: finding.findingId, state: reason === 'pending_confirmation' ? 'declared_pending' : 'stale', reason, declaration }
}
// prettier-ignore
function disclosure(ref: HumanDecisionReference, verifiedBy: Disclosure['verifiedBy'], overrides?: Partial<Disclosure>): Disclosure { return { decisionId: ref.decision_id, originEvent: ref.origin_event, userId: ref.user_id, sessionId: ref.session_id, taskId: ref.task_id, scope: ref.scope, geometrySha256: ref.geometry_sha256, ruleVersion: ref.rule_version, expiresAt: ref.expires_at, verifiedBy, ...(overrides ?? {}) } }
// prettier-ignore
interface DecisionContext extends CheckContext { geometry: string | null; decisions?: Trust }
// prettier-ignore
function bindingIssue(ref: HumanDecisionReference, finding: DeliveryFinding, ctx: DecisionContext): string | null {
  const bad = !isText(ref.decision_id) || !isText(ref.origin_event) || !isText(ref.user_id) || ref.finding_id !== finding.findingId || ref.task_id !== ctx.taskId || ctx.sessionId === null || ref.session_id !== ctx.sessionId || ref.geometry_sha256 !== ctx.geometry || ref.rule_version !== ctx.policy.ruleVersion || ctx.requirements.scope === null || ref.scope !== ctx.requirements.scope
  return bad ? 'decision-binding-mismatch' : null
}
// prettier-ignore
interface AttemptOutcome { ok: boolean; acceptance?: Disclosure; reason?: string; code?: string; detail?: string }
// prettier-ignore
function verifyAttempt(attempt: Attempt, finding: DeliveryFinding, ctx: DecisionContext, now: number): AttemptOutcome {
  if (!isRecord(attempt) || !isRecord(attempt.sidecar) || !isRecord(attempt.request) || !isRecord(attempt.reference) || !isInt(attempt.now, 0) || attempt.sidecar.version !== 1 || typeof attempt.sidecar.grant !== 'string' || !isRecord(attempt.sidecar.public_keys)) return { ok: false, reason: 'decision-invalid', code: 'modeling_decision_invalid', detail: 'invalid_attempt' }
  const result = verifyDecisionGrant({ token: attempt.sidecar.grant, trustedKeys: attempt.sidecar.public_keys, request: attempt.request, reference: attempt.reference, now: attempt.now })
  if (!result.ok) return { ok: false, code: result.code, detail: result.reason, reason: result.code === 'modeling_decision_unavailable' ? 'decision-unavailable' : 'decision-invalid' }
  const claims = result.claims; const ref = attempt.reference as HumanDecisionReference
  if (attempt.sidecar.decision_id !== claims.decision_id || attempt.sidecar.request_sha256 !== claims.request_sha256 || attempt.sidecar.kid !== result.header.kid) return { ok: false, reason: 'decision-invalid', code: 'modeling_decision_invalid', detail: 'sidecar_mismatch' }
  const synthetic = { ...claims, origin_event: ref.origin_event, expires_at: ref.expires_at } as HumanDecisionReference; const binding = bindingIssue(synthetic, finding, ctx)
  if (binding) return { ok: false, reason: binding, code: 'modeling_decision_invalid', detail: 'binding_mismatch' }
  if (now >= ref.expires_at || now >= claims.exp) return { ok: false, reason: 'decision-expired', code: 'modeling_decision_unavailable', detail: 'decision_expired' }
  return { ok: true, acceptance: disclosure(ref, 'verified-grant', { decisionId: claims.decision_id, userId: claims.user_id, sessionId: claims.session_id, taskId: claims.task_id, scope: claims.scope, geometrySha256: claims.geometry_sha256, ruleVersion: claims.rule_version }) }
}
// prettier-ignore
interface Resolution { accepted: boolean; acceptance: Disclosure | null; reasons: string[]; errors: DecisionError[] }
// prettier-ignore
function resolveDecision(finding: DeliveryFinding, ctx: DecisionContext): Resolution {
  const source = normalizeDecisionSource(ctx.decisions?.source); if (source.status !== 'available') return { accepted: false, acceptance: null, reasons: ['decision-source-unavailable'], errors: [] }
  const now = ctx.decisions && isInt(ctx.decisions.now, 0) ? ctx.decisions.now : NaN; if (!Number.isSafeInteger(now)) return { accepted: false, acceptance: null, reasons: ['decision-invalid'], errors: [] }
  const reasons = new Set<string>(); const errors: DecisionError[] = []; const attempt = ctx.decisions?.attempts?.[finding.findingId]
  if (attempt) { const outcome = verifyAttempt(attempt, finding, ctx, now); if (outcome.ok && outcome.acceptance) return { accepted: true, acceptance: outcome.acceptance, reasons: ['high-risk-accepted'], errors }; reasons.add(outcome.reason ?? 'decision-invalid'); errors.push({ findingId: finding.findingId, code: outcome.code ?? 'modeling_decision_invalid', reason: outcome.detail ?? outcome.reason ?? 'decision_invalid' }) }
  const refs = ctx.decisions?.verifiedReferences ?? []
  for (const candidate of refs) { if (!isVerifiedHumanDecisionReference(candidate)) { reasons.add('decision-untrusted'); continue } const ref = candidate.reference; const binding = bindingIssue(ref, finding, ctx); if (binding) { reasons.add(binding); continue } if (now >= ref.expires_at) { reasons.add('decision-expired'); continue } return { accepted: true, acceptance: disclosure(ref, 'verified-reference'), reasons: ['high-risk-accepted'], errors } }
  if (!attempt && refs.length === 0) reasons.add('decision-unavailable')
  return { accepted: false, acceptance: null, reasons: [...reasons], errors }
}
// prettier-ignore
function normalizeImages(value: DeliveryGateInput['optionalEvidence']) { const raw = value?.images; const present = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : Array.isArray(raw) ? raw.length : 0; return { present, missing: present === 0, required: false as const, effect: 'not-required' as const } }
// prettier-ignore
function sanitizeValue<T>(value: T, fn: ((text: string, max?: number) => string) | undefined): T { if (!fn) return value; if (typeof value === 'string') return fn(value) as T; if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, fn)) as T; if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitizeValue(item, fn)])) as T; return value }
// prettier-ignore
interface AggState { blockers: Set<string>; reasons: Set<string>; rules: Map<string, RuleSummary>; findings: Map<string, DeliveryFinding>; declarations: Map<string, { declaration: Decl; record: DeliveryEvaluationRecord }>; requiredRules: Set<string>; requiredCoverage: Set<string>; covered: Set<string>; gaps: Map<string, CovGap>; geometries: Set<string>; recordVerdicts: DeliveryVerdictState[]; validRecords: number }
// prettier-ignore
function mergeRecord(state: AggState, record: DeliveryEvaluationRecord, ctx: CheckContext): void {
  checkRecordBinding(record, ctx); state.validRecords += 1; state.geometries.add(record.geometrySha256)
  for (const rule of record.results) { const existing = state.rules.get(rule.ruleId); if (existing) { if (existing.outcome !== rule.outcome) ctx.blockers.add('rule-conflict') } else state.rules.set(rule.ruleId, { ruleId: rule.ruleId, outcome: rule.outcome, required: false, coverage: rule.coverage, findings: rule.findings }) }
  for (const id of record.requiredRules) state.requiredRules.add(id); for (const domain of record.requiredCoverage ?? []) state.requiredCoverage.add(domain); for (const domain of record.coverage.covered) state.covered.add(domain); for (const gap of record.coverage.gaps) state.gaps.set(stable(gap), gap)
  for (const finding of record.findings) { const existing = state.findings.get(finding.findingId); if (existing && stable(existing) !== stable(finding)) ctx.blockers.add('evaluation-invalid'); else state.findings.set(finding.findingId, finding) }
  for (const declaration of record.declarations ?? []) { const existing = state.declarations.get(declaration.findingId); if (existing && stable(existing.declaration) !== stable(declaration)) ctx.blockers.add('declaration-conflict'); else if (!existing) state.declarations.set(declaration.findingId, { declaration, record }) }
  const computed = computedVerdict(record); state.recordVerdicts.push(computed); if (record.verdict !== computed) ctx.blockers.add('verdict-mismatch')
}
// prettier-ignore
function finalizeCoverage(state: AggState) {
  const { blockers } = state; const missingRules = [...state.requiredRules].filter((id) => !state.rules.has(id)).sort(); if (missingRules.length > 0) blockers.add('required-rule-missing'); for (const rule of state.rules.values()) rule.required = state.requiredRules.has(rule.ruleId)
  const missingCoverage = [...state.requiredCoverage].filter((domain) => !state.covered.has(domain)).sort(); if (missingCoverage.length > 0) blockers.add('required-coverage-missing')
  for (const domain of missingCoverage) { if (![...state.gaps.values()].some((gap) => gap.domain === domain)) { const gap = { domain, reason: 'required_coverage_missing', detail: '' }; state.gaps.set(stable(gap), gap) } }
  if (state.gaps.size > 0) blockers.add('coverage-degraded'); if (state.geometries.size > 1) blockers.add('geometry-mismatch')
  const gaps = [...state.gaps.values()].sort((a, b) => stable(a).localeCompare(stable(b))); const coverage: Cov = state.validRecords === 0 ? { status: 'unavailable', covered: [], gaps: [] } : gaps.length > 0 ? { status: state.covered.size > 0 ? 'partial' : 'unavailable', covered: uniq([...state.covered]), gaps } : { status: state.covered.size > 0 ? 'complete' : 'unavailable', covered: uniq([...state.covered]), gaps: [] }
  return { coverage, missingRules, missingCoverage, gaps }
}
// prettier-ignore
function assessFinding(finding: DeliveryFinding, state: AggState, input: DeliveryGateInput, ctx: CheckContext, decisionCtx: DecisionContext, declaration: DeclAssess | null, decisionErrors: DecisionError[]): FindingAssess {
  const category = categoryForCode(ctx.policy, finding.code); const applicable = category ? categoryApplicable(category, ctx.requirements) : false; const risk: DeliveryFindingRisk = category ? (applicable ? 'high_risk' : 'not_high_risk') : 'unknown'
  const reasons = new Set<string>(); let accepted = false; let acceptance: Disclosure | null = null; let blocked = false; let deferred = false; let riskDisclosure: string | null = null
  if (risk === 'high_risk') { const resolution = resolveDecision(finding, decisionCtx); accepted = resolution.accepted; acceptance = resolution.acceptance; decisionErrors.push(...resolution.errors); for (const reason of resolution.reasons) reasons.add(reason); if (accepted) reasons.add('high-risk-accepted'); else { blocked = true; reasons.add('high-risk-unaccepted') } riskDisclosure = accepted ? 'original-high-risk-finding-retained; high-risk accepted by verified decision ' + acceptance!.decisionId : 'original-high-risk-finding-retained; high-risk unaccepted' }
  else if (risk === 'unknown') { blocked = true; reasons.add('classification-unknown') }
  else if (!declaration) { blocked = true; reasons.add('finding-unresolved') }
  else if (declaration.state === 'stale') { blocked = true; reasons.add('exception-stale'); reasons.add(declaration.reason) }
  else if (declaration.state === 'unmatched') { blocked = true; reasons.add('finding-unresolved') }
  else if (input.stage === 'intermediate') { deferred = true; reasons.add('declaration-pending') }
  else { blocked = true; reasons.add('declaration-pending') }
  for (const reason of reasons) state.reasons.add(reason)
  return { ...finding, risk, categoryId: category?.id ?? null, applicable, declaration, accepted, acceptance, blocked, deferred, reasons: [...reasons].sort(), riskDisclosure }
}
// prettier-ignore
function assessAllFindings(state: AggState, input: DeliveryGateInput, ctx: CheckContext, decisionCtx: DecisionContext, decisionErrors: DecisionError[]) {
  const declarationByFinding = new Map<string, DeclAssess>(); const declarations: DeclAssess[] = []
  for (const [findingId, entry] of state.declarations) { const finding = state.findings.get(findingId); const assessment: DeclAssess = finding ? declarationState(finding, entry.declaration, entry.record) : { findingId, state: 'unmatched', reason: 'finding_missing', declaration: entry.declaration }; declarations.push(assessment); declarationByFinding.set(findingId, assessment) }
  declarations.sort((a, b) => a.findingId.localeCompare(b.findingId))
  const findings = [...state.findings.values()].sort((a, b) => a.findingId.localeCompare(b.findingId)).map((finding) => assessFinding(finding, state, input, ctx, decisionCtx, declarationByFinding.get(finding.findingId) ?? null, decisionErrors))
  return { declarations, findings }
}
// prettier-ignore
function computeVerdict(state: AggState, findings: FindingAssess[], rules: RuleSummary[], coverage: Cov): DeliveryVerdictState {
  if (state.validRecords === 0) return 'unavailable'
  if (findings.some((item) => item.reasons.includes('finding-unresolved')) || state.findings.size > 0 || state.recordVerdicts.some((v) => v === 'fail')) return 'fail'
  if ([...EVIDENCE_BLOCKERS].some((code) => state.blockers.has(code)) || rules.some((rule) => rule.outcome === 'degraded') || coverage.status !== 'complete') return 'degraded'
  return 'pass'
}
// prettier-ignore
export function aggregateDeliveryGate(input: DeliveryGateInput): DeliveryGateAggregate {
  const policy = input.highRiskPolicy ?? APPROVED_HIGH_RISK_V1; const requirements = normalizeRequirements(input.task.requirements); const expectedRuleVersion = isText(input.expectedRuleVersion) ? input.expectedRuleVersion : null
  const blockers = new Set<string>(); if (expectedRuleVersion === null) blockers.add('delivery-context-missing'); const evaluations = Array.isArray(input.evaluations) ? input.evaluations : []; if (evaluations.length === 0) blockers.add('delivery-evidence-missing')
  const ctx: CheckContext = { taskId: input.task.taskId, sessionId: isText(input.task.sessionId) ? input.task.sessionId : null, acceptanceVersion: input.task.acceptanceVersion, expectedRuleVersion, policy, requirements, currentResources: input.currentResources, ledgerEvidence: input.ledgerEvidence, blockers, staleIds: new Set(), usedIds: new Set(), ledgerIds: new Set((input.ledgerEvidence ?? []).map((item) => item.id)) }
  const state: AggState = { blockers, reasons: new Set(), rules: new Map(), findings: new Map(), declarations: new Map(), requiredRules: new Set(), requiredCoverage: new Set(), covered: new Set(), gaps: new Map(), geometries: new Set(), recordVerdicts: [], validRecords: 0 }
  for (const raw of evaluations) { const issues: string[] = []; const record = normalizeEvaluation(raw, issues); for (const issue of issues) blockers.add(issue); if (record) mergeRecord(state, record, ctx) }
  const finalized = finalizeCoverage(state); const decisionSource = normalizeDecisionSource(input.decisions?.source); const decisionErrors: DecisionError[] = []
  const decisionCtx: DecisionContext = { ...ctx, geometry: state.geometries.size === 1 ? [...state.geometries][0]! : null, decisions: input.decisions }; const assessed = assessAllFindings(state, input, ctx, decisionCtx, decisionErrors)
  const rules = [...state.rules.values()].sort((a, b) => a.ruleId.localeCompare(b.ruleId)); const verdictState = computeVerdict(state, assessed.findings, rules, finalized.coverage)
  for (const reason of state.reasons) if (EVIDENCE_BLOCKERS.has(reason)) blockers.add(reason)
  const anyBlocked = blockers.size > 0 || assessed.findings.some((item) => item.blocked) || finalized.gaps.length > 0; const anyDeferred = !anyBlocked && assessed.findings.some((item) => item.deferred); const status: DeliveryGateStatus = anyBlocked ? 'blocked' : anyDeferred ? 'deferred' : 'released'
  const reasons = uniq([...blockers, ...state.reasons, ...(finalized.gaps.length > 0 ? ['coverage-degraded'] : [])]); const clean = status === 'released' && verdictState === 'pass' && assessed.findings.length === 0 && finalized.gaps.length === 0 && blockers.size === 0
  return sanitizeValue({ schemaVersion: DELIVERY_GATE_SCHEMA_VERSION, taskId: input.task.taskId, acceptanceVersion: input.task.acceptanceVersion, status, clean, verdictState, ruleVersion: expectedRuleVersion, highRiskRuleVersion: policy.ruleVersion, reasons, rules, requiredRules: [...state.requiredRules].sort(), missingRules: finalized.missingRules, missingCoverage: finalized.missingCoverage, coverage: finalized.coverage, coverageGaps: finalized.gaps, findings: assessed.findings, declarations: assessed.declarations, decisionSource, decisionErrors, evidence: { ledgerIds: [...ctx.ledgerIds].sort(), usedIds: [...ctx.usedIds].sort(), staleIds: [...ctx.staleIds].sort() }, optionalEvidence: { images: normalizeImages(input.optionalEvidence) }, geometrySha256: decisionCtx.geometry }, input.sanitizeText)
}
// prettier-ignore
export function projectTaskDelivery(task: DerivedTask, ledger: DerivedLedger, scope: { sessionId: string }, context: DeliveryProjectionContext | undefined, redact?: (value: string, max?: number) => string): DeliveryGateAggregate { return aggregateDeliveryGate({ task: { taskId: task.id, sessionId: scope.sessionId, acceptanceVersion: task.acceptance.version, requirements: context?.requirementsByTask?.[task.id] }, expectedRuleVersion: context?.expectedRuleVersion, highRiskPolicy: context?.highRiskPolicy, currentResources: context?.currentResources ?? ledger.resources, evaluations: context?.evaluationsByTask?.[task.id] ?? [], ledgerEvidence: task.evidence, decisions: context?.decisions, stage: context?.stage ?? 'final', optionalEvidence: { images: task.evidence.filter((item) => item.kind === 'image').length }, sanitizeText: redact }) }
// prettier-ignore
type DeliveryTreeNode = { delivery: DeliveryGateAggregate; children?: readonly DeliveryTreeNode[] }
// prettier-ignore
export function summarizeDeliveryGate(tree: readonly DeliveryTreeNode[]): DeliveryGateSummary {
  const items: DeliveryGateAggregate[] = []; const walk = (nodes: readonly DeliveryTreeNode[]): void => { for (const node of nodes) { items.push(node.delivery); if (node.children) walk(node.children) } }; walk(tree)
  const releasedCount = items.filter((item) => item.status === 'released').length; const blockedCount = items.filter((item) => item.status === 'blocked').length; const deferredCount = items.filter((item) => item.status === 'deferred').length
  const status: DeliveryGateStatus = items.length === 0 || blockedCount > 0 ? 'blocked' : deferredCount > 0 ? 'deferred' : 'released'
  return { status, clean: status === 'released' && items.every((item) => item.clean), taskCount: items.length, releasedCount, blockedCount, deferredCount, reasons: uniq([...(items.length === 0 ? ['delivery-no-tasks'] : []), ...items.flatMap((item) => item.reasons)]) }
}
