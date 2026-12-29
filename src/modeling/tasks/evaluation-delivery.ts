/**
 * 1.31 评估判定 → 交付门记录转换：只消费已由受监督只读动作核验过的 6.9 评估 bundle，
 * 把 Python 6.1/6.4 的观察与判定载荷映射为交付门 DeliveryEvaluationRecord。
 * 缺失来源、几何指纹、规则、覆盖或畸形载荷一律返回 null 与可追溯原因，绝不补造覆盖或批准。
 */
import { APPROVED_HIGH_RISK_V1 } from './delivery-gate-policy.js'
import type {
  Coverage,
  CoverageGap,
  Declaration,
  DeliveryEvaluationRecord,
  DeliveryFinding,
  Locator,
  Outcome,
  RuleResult,
} from './delivery-gate-types.js'
import type { VerifiedAssessment } from './evaluation-refresh.js'

const SHA256 = /^[0-9a-f]{64}$/
const VERDICTS = new Set<Outcome>(['pass', 'fail', 'degraded'])
const COVERAGE_STATUSES = new Set<Coverage['status']>(['complete', 'partial', 'unavailable'])

export interface EvaluationDeliveryOptions {
  taskId: string
  highRiskRuleVersion?: string
  declarations?: readonly Declaration[]
}

export interface EvaluationDeliveryConversion {
  record: DeliveryEvaluationRecord | null
  reasons: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function parseGap(value: unknown): CoverageGap | null {
  if (!isRecord(value)) return null
  const domain = text(value.domain)
  const reason = text(value.reason)
  if (!domain || !reason) return null
  if (value.detail !== undefined && typeof value.detail !== 'string') return null
  return { domain, reason, detail: typeof value.detail === 'string' ? value.detail : '' }
}

function coverageShapeValid(coverage: Coverage): boolean {
  if (coverage.status === 'complete')
    return coverage.gaps.length === 0 && coverage.covered.length > 0
  if (coverage.status === 'partial') return coverage.gaps.length > 0 && coverage.covered.length > 0
  return coverage.gaps.length > 0 && coverage.covered.length === 0
}

function parseCoverage(value: unknown): Coverage | null {
  if (!isRecord(value)) return null
  const status = value.status
  if (typeof status !== 'string' || !COVERAGE_STATUSES.has(status as Coverage['status']))
    return null
  if (!Array.isArray(value.covered) || !Array.isArray(value.gaps)) return null
  const covered: string[] = []
  for (const item of value.covered) {
    const domain = text(item)
    if (!domain) return null
    covered.push(domain)
  }
  const gaps: CoverageGap[] = []
  for (const item of value.gaps) {
    const gap = parseGap(item)
    if (!gap) return null
    gaps.push(gap)
  }
  const coverage: Coverage = {
    status: status as Coverage['status'],
    covered: [...new Set(covered)].sort(),
    gaps,
  }
  return coverageShapeValid(coverage) ? coverage : null
}

function parseLocator(value: unknown): Locator | null {
  if (!isRecord(value)) return null
  const kind = text(value.kind)
  if (!kind || !isRecord(value.data)) return null
  return { kind, data: { ...value.data } }
}

function parseFinding(value: unknown): DeliveryFinding | null {
  if (!isRecord(value)) return null
  const findingId = text(value.finding_id)
  const ruleId = text(value.rule_id)
  const code = text(value.code)
  const message = text(value.message)
  const locator = parseLocator(value.locator)
  if (!findingId || !ruleId || !code || !message || !locator) return null
  return { findingId, ruleId, code, message, locator }
}

function parseRuleResult(value: unknown): RuleResult | null {
  if (!isRecord(value)) return null
  const ruleId = text(value.rule_id)
  const outcome = value.outcome
  if (!ruleId || typeof outcome !== 'string' || !VERDICTS.has(outcome as Outcome)) return null
  const coverage = parseCoverage(value.coverage)
  if (!coverage || !Array.isArray(value.findings)) return null
  const findings: DeliveryFinding[] = []
  for (const raw of value.findings) {
    const finding = parseFinding(raw)
    if (!finding) return null
    findings.push(finding)
  }
  return { ruleId, outcome: outcome as Outcome, coverage, findings }
}

function parseTextList(value: unknown, nonEmpty: boolean): string[] | null {
  if (!Array.isArray(value)) return null
  if (nonEmpty && value.length === 0) return null
  const out: string[] = []
  for (const item of value) {
    const entry = text(item)
    if (!entry) return null
    out.push(entry)
  }
  return [...new Set(out)].sort()
}

interface VerdictPayload {
  state: Outcome
  coverage: Coverage
  results: RuleResult[]
  findings: DeliveryFinding[]
  requiredRules: string[]
  requiredCoverage: string[]
}

function parseVerdictPayload(raw: unknown): VerdictPayload | null {
  if (!isRecord(raw)) return null
  const state = raw.state
  if (typeof state !== 'string' || !VERDICTS.has(state as Outcome)) return null
  const coverage = parseCoverage(raw.coverage)
  if (!coverage) return null
  if (!Array.isArray(raw.results) || raw.results.length === 0) return null
  const results: RuleResult[] = []
  for (const item of raw.results) {
    const result = parseRuleResult(item)
    if (!result) return null
    results.push(result)
  }
  if (!Array.isArray(raw.findings)) return null
  const findings: DeliveryFinding[] = []
  for (const item of raw.findings) {
    const finding = parseFinding(item)
    if (!finding) return null
    findings.push(finding)
  }
  const requiredRules = parseTextList(raw.required_rules, true)
  const requiredCoverage =
    raw.required_coverage === undefined ? [] : parseTextList(raw.required_coverage, false)
  if (!requiredRules || !requiredCoverage) return null
  return {
    state: state as Outcome,
    coverage,
    results,
    findings,
    requiredRules,
    requiredCoverage,
  }
}

function parseJson(payloadJson: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(payloadJson) as unknown }
  } catch {
    return { ok: false }
  }
}

function geometryFingerprint(proof: VerifiedAssessment): string | null {
  const parsed = parseJson(proof.geometry.payload_json)
  if (!parsed.ok || !isRecord(parsed.value)) return null
  const digest = parsed.value.digest
  return typeof digest === 'string' && SHA256.test(digest) ? digest : null
}

function fail(reasons: string[]): EvaluationDeliveryConversion {
  return { record: null, reasons }
}

/** 把已验证判定映射为交付门记录；不完整或畸形来源返回 null 与原因，不伪造覆盖或批准。 */
export function convertVerifiedAssessment(
  proof: VerifiedAssessment,
  options: EvaluationDeliveryOptions,
): EvaluationDeliveryConversion {
  const taskId = isRecord(options) ? text(options.taskId) : null
  if (!taskId) return fail(['evaluation-invalid'])
  const geometrySha256 = geometryFingerprint(proof)
  if (!geometrySha256) return fail(['evaluation-source-missing'])
  const parsed = parseJson(proof.verdict.payload_json)
  if (!parsed.ok) return fail(['evaluation-source-missing'])
  const payload = parseVerdictPayload(parsed.value)
  if (!payload || payload.state !== proof.state) return fail(['evaluation-invalid'])
  const geometryRecord = proof.geometry.record
  const verdictRecord = proof.verdict.record
  const digest = verdictRecord.digest
  if (
    !digest ||
    geometryRecord.acceptanceVersion !== verdictRecord.acceptanceVersion ||
    geometryRecord.ruleVersion !== verdictRecord.ruleVersion ||
    verdictRecord.resources.length === 0
  )
    return fail(['evaluation-invalid'])
  const record: DeliveryEvaluationRecord = {
    evidenceId: verdictRecord.id,
    digest,
    taskId,
    acceptanceVersion: verdictRecord.acceptanceVersion,
    ruleVersion: verdictRecord.ruleVersion,
    highRiskRuleVersion: options.highRiskRuleVersion ?? APPROVED_HIGH_RISK_V1.ruleVersion,
    geometrySha256,
    resources: verdictRecord.resources.map((stamp) => ({ ...stamp })),
    coverage: payload.coverage,
    verdict: payload.state,
    requiredRules: payload.requiredRules,
    requiredCoverage: payload.requiredCoverage,
    results: payload.results,
    findings: payload.findings,
    declarations: options.declarations ? options.declarations.map((item) => ({ ...item })) : [],
  }
  return { record, reasons: [] }
}

/** 受监督评估自身声明的交付状态不是 released 时，交付门不得把它当成干净通过。 */
export function evaluationDeliveryBlocker(
  proof: VerifiedAssessment,
): 'evaluation-delivery-blocked' | 'evaluation-delivery-deferred' | null {
  if (proof.delivery === 'blocked') return 'evaluation-delivery-blocked'
  if (proof.delivery === 'deferred') return 'evaluation-delivery-deferred'
  return null
}
