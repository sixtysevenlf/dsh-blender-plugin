import type {
  Coverage,
  CoverageGap,
  Declaration,
  DeliveryEvaluationRecord,
  DeliveryFinding,
  DeliveryVerdictState,
  Locator,
  Outcome,
  RuleResult,
} from './delivery-gate-types.js'
import type { ResourceStamp } from './types.js'
import {
  hasTrustClaim,
  isInt,
  isOutcome,
  isRecord,
  isSha,
  isText,
  stable,
  uniq,
} from './delivery-gate-utils.js'

function normalizeGap(value: unknown, issues: string[]): CoverageGap | null {
  if (!isRecord(value) || !isText(value.domain) || !isText(value.reason)) {
    issues.push('evaluation-invalid')
    return null
  }
  return {
    domain: value.domain,
    reason: value.reason,
    detail: typeof value.detail === 'string' ? value.detail : '',
  }
}

function coverageStatusValid(status: unknown): status is Coverage['status'] {
  return status === 'complete' || status === 'partial' || status === 'unavailable'
}

function coverageShapeValid(coverage: Coverage): boolean {
  if (coverage.status === 'complete') {
    return coverage.gaps.length === 0 && coverage.covered.length > 0
  }
  if (coverage.status === 'partial') {
    return coverage.gaps.length > 0 && coverage.covered.length > 0
  }
  return coverage.gaps.length > 0 && coverage.covered.length === 0
}

export function normalizeCoverage(value: unknown, issues: string[]): Coverage {
  if (!isRecord(value)) {
    issues.push('evaluation-invalid')
    return { status: 'unavailable', covered: [], gaps: [] }
  }
  const coveredRaw = value.covered
  const gapsRaw = value.gaps
  if (!Array.isArray(coveredRaw) || !Array.isArray(gapsRaw)) {
    issues.push('evaluation-invalid')
    return { status: 'unavailable', covered: [], gaps: [] }
  }
  const covered = uniq(coveredRaw.filter(isText))
  const gaps: CoverageGap[] = []
  for (const gap of gapsRaw) {
    const normalized = normalizeGap(gap, issues)
    if (normalized) gaps.push(normalized)
  }
  const rawStatus = value.status
  const valid = coverageStatusValid(rawStatus)
  const status: Coverage['status'] = valid ? rawStatus : 'unavailable'
  if (!valid || !coverageShapeValid({ status, covered, gaps })) {
    issues.push('evaluation-invalid')
  }
  gaps.sort((a, b) => stable(a).localeCompare(stable(b)))
  return { status, covered, gaps }
}

function normalizeStamp(value: unknown, issues: string[]): ResourceStamp | null {
  if (!isRecord(value) || !isText(value.resourceId) || !isInt(value.revision, 1)) {
    issues.push('evaluation-invalid')
    return null
  }
  const stamp: ResourceStamp = { resourceId: value.resourceId, revision: value.revision }
  if (isText(value.kind)) stamp.kind = value.kind as ResourceStamp['kind']
  if (isInt(value.generation, 0)) stamp.generation = value.generation
  return stamp
}

export function normalizeStamps(
  value: unknown,
  issues: string[],
  nonEmpty: boolean,
): ResourceStamp[] {
  let list: unknown[] = []
  if (Array.isArray(value) && (!nonEmpty || value.length > 0)) list = value
  else issues.push('evaluation-invalid')
  const out: ResourceStamp[] = []
  for (const item of list) {
    const stamp = normalizeStamp(item, issues)
    if (stamp) out.push(stamp)
  }
  return out
}

function normalizeLocator(value: unknown): Locator | null {
  if (!isRecord(value) || !isText(value.kind) || !isRecord(value.data)) return null
  return { kind: value.kind, data: value.data }
}

export function normalizeFinding(value: unknown, issues: string[]): DeliveryFinding | null {
  if (!isRecord(value)) {
    issues.push('evaluation-invalid')
    return null
  }
  const textKeys = ['findingId', 'ruleId', 'code', 'message']
  if (!textKeys.every((key) => isText(value[key]))) {
    issues.push('evaluation-invalid')
    return null
  }
  const locator = normalizeLocator(value.locator)
  if (!locator) {
    issues.push('evaluation-invalid')
    return null
  }
  return {
    findingId: value.findingId as string,
    ruleId: value.ruleId as string,
    code: value.code as string,
    message: value.message as string,
    locator,
  }
}

export function normalizeRuleResult(value: unknown, issues: string[]): RuleResult | null {
  if (!isRecord(value)) {
    issues.push('evaluation-invalid')
    return null
  }
  const outcome = value.outcome
  const findingsRaw = value.findings
  if (!isText(value.ruleId) || !Array.isArray(findingsRaw) || !isOutcome(outcome)) {
    issues.push('evaluation-invalid')
    return null
  }
  const coverage = normalizeCoverage(value.coverage, issues)
  const findings: DeliveryFinding[] = []
  for (const raw of findingsRaw) {
    const finding = normalizeFinding(raw, issues)
    if (finding) findings.push(finding)
  }
  if (findings.some((finding) => finding.ruleId !== value.ruleId)) {
    issues.push('evaluation-invalid')
  }
  const consistent =
    outcome === 'pass'
      ? findings.length === 0 && coverage.status === 'complete'
      : outcome === 'fail'
        ? findings.length > 0
        : findings.length === 0 && coverage.status !== 'complete'
  if (!consistent) issues.push('evaluation-invalid')
  return { ruleId: value.ruleId as string, outcome, coverage, findings }
}

export function normalizeDeclaration(value: unknown, issues: string[]): Declaration | null {
  if (!isRecord(value)) {
    issues.push('evaluation-invalid')
    return null
  }
  const textKeys = ['findingId', 'reason', 'impact', 'stage', 'ruleVersion']
  if (!textKeys.every((key) => isText(value[key])) || !isSha(value.geometrySha256)) {
    issues.push('evaluation-invalid')
    return null
  }
  const locator = normalizeLocator(value.locator)
  if (!locator) {
    issues.push('evaluation-invalid')
    return null
  }
  return {
    findingId: value.findingId as string,
    locator,
    reason: value.reason as string,
    impact: value.impact as string,
    stage: value.stage as string,
    revisions: normalizeStamps(value.revisions, issues, true),
    ruleVersion: value.ruleVersion as string,
    geometrySha256: value.geometrySha256 as string,
  }
}

function textListValid(value: unknown, nonEmpty: boolean): value is string[] {
  if (!Array.isArray(value)) return false
  if (nonEmpty && value.length === 0) return false
  return value.every((item) => isText(item))
}

function evaluationHeaderValid(value: Record<string, unknown>): boolean {
  if (!isText(value.evidenceId) || !isSha(value.digest) || !isText(value.taskId)) return false
  if (!isInt(value.acceptanceVersion, 1)) return false
  if (!isText(value.ruleVersion) || !isText(value.highRiskRuleVersion)) return false
  if (!isSha(value.geometrySha256) || !isOutcome(value.verdict)) return false
  if (!textListValid(value.requiredRules, true)) return false
  if (value.requiredCoverage !== undefined && !textListValid(value.requiredCoverage, false)) {
    return false
  }
  if (!Array.isArray(value.results) || value.results.length === 0) return false
  return Array.isArray(value.findings)
}

export function normalizeEvaluation(
  value: unknown,
  issues: string[],
): DeliveryEvaluationRecord | null {
  if (!isRecord(value)) {
    issues.push('evaluation-invalid')
    return null
  }
  if (hasTrustClaim(value)) issues.push('evaluation-untrusted-claim')
  if (!evaluationHeaderValid(value)) {
    issues.push('evaluation-invalid')
    return null
  }
  const results: RuleResult[] = []
  for (const raw of value.results as unknown[]) {
    const rule = normalizeRuleResult(raw, issues)
    if (rule) results.push(rule)
  }
  const findings: DeliveryFinding[] = []
  for (const raw of value.findings as unknown[]) {
    const finding = normalizeFinding(raw, issues)
    if (finding) findings.push(finding)
  }
  const declarations: Declaration[] = []
  if (Array.isArray(value.declarations)) {
    for (const raw of value.declarations) {
      const declaration = normalizeDeclaration(raw, issues)
      if (declaration) declarations.push(declaration)
    }
  }
  const union = results
    .flatMap((rule) => rule.findings)
    .map((finding) => finding.findingId)
    .sort()
  const declaredIds = findings.map((finding) => finding.findingId).sort()
  if (stable(union) !== stable(declaredIds)) issues.push('evaluation-invalid')
  return {
    evidenceId: value.evidenceId as string,
    digest: value.digest as string,
    taskId: value.taskId as string,
    acceptanceVersion: value.acceptanceVersion as number,
    ruleVersion: value.ruleVersion as string,
    highRiskRuleVersion: value.highRiskRuleVersion as string,
    geometrySha256: value.geometrySha256 as string,
    resources: normalizeStamps(value.resources, issues, true),
    coverage: normalizeCoverage(value.coverage, issues),
    verdict: value.verdict as Outcome,
    requiredRules: uniq(value.requiredRules as string[]),
    requiredCoverage: uniq((value.requiredCoverage ?? []) as string[]),
    results,
    findings,
    declarations,
  }
}

export function computedVerdict(record: DeliveryEvaluationRecord): DeliveryVerdictState {
  if (record.results.some((rule) => rule.outcome === 'fail') || record.findings.length > 0) {
    return 'fail'
  }
  const missingRule = record.requiredRules.some(
    (id) => !record.results.some((rule) => rule.ruleId === id),
  )
  const missingCoverage = (record.requiredCoverage ?? []).some(
    (domain) => !record.coverage.covered.includes(domain),
  )
  const degraded =
    record.results.some((rule) => rule.outcome === 'degraded') ||
    record.coverage.status !== 'complete' ||
    missingRule ||
    missingCoverage
  return degraded ? 'degraded' : 'pass'
}
