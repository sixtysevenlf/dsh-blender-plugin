import type { HighRiskCategory, HighRiskPolicy, Requirements } from './delivery-gate-types.js'
import { isRecord, isText } from './delivery-gate-utils.js'

export const HIGH_RISK_POLICY_UNAPPROVED = 'high-risk-policy-unapproved'

const APPROVED_RULE_VERSION = 'high-risk-v1'
const POLICY_KEYS = ['ruleVersion', 'categories']
const CATEGORY_KEYS = [
  'id',
  'ruleVersion',
  'disposition',
  'requiresExplicitCommitment',
  'applicability',
  'codes',
]

function approvedCodes(id: string, facts: readonly string[]): readonly string[] {
  const codes = [id]
  for (const fact of facts) {
    codes.push(fact, fact.replaceAll('_', '-'))
  }
  return Object.freeze(codes)
}

function approvedCategory(
  id: string,
  applicability: HighRiskCategory['applicability'],
  requiresExplicitCommitment: boolean,
  facts: readonly string[],
): HighRiskCategory {
  return Object.freeze({
    id,
    ruleVersion: APPROVED_RULE_VERSION,
    disposition: 'high_risk_block',
    requiresExplicitCommitment,
    applicability,
    codes: approvedCodes(id, facts),
  })
}

/**
 * 与 6.0 已批准 high-risk-v1 fixture 对齐并深冻结；改类必须更新批准 fixture 与规则版本。
 * 冻结后调用方无法通过改写默认对象弱化同名分类。
 */
export const APPROVED_HIGH_RISK_V1: HighRiskPolicy = Object.freeze({
  ruleVersion: APPROVED_RULE_VERSION,
  categories: Object.freeze([
    approvedCategory('non-finite-coordinates', 'evaluated', false, [
      'evaluated_vertex_coordinate_non_finite',
    ]),
    approvedCategory('evaluation-unavailable', 'evaluated', false, ['evaluated_stack_failed']),
    approvedCategory('watertight-printability-promise-violated', 'watertight', true, [
      'evaluated_boundary_edges_present',
      'evaluated_non_manifold_edges_present',
    ]),
    approvedCategory('inconsistent-solid-orientation', 'watertight', true, [
      'evaluated_closed_solid_winding_inconsistent',
    ]),
    approvedCategory('unusable-evaluated-geometry', 'nonempty', false, [
      'evaluated_deliverable_empty',
      'evaluated_faces_all_zero_area',
    ]),
  ]),
})

function hasExactKeys(record: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(record).sort()
  const sorted = [...expected].sort()
  if (keys.length !== sorted.length) return false
  return sorted.every((key, index) => keys[index] === key)
}

function categoryMatches(candidate: unknown, approved: HighRiskCategory): boolean {
  if (!isRecord(candidate) || !hasExactKeys(candidate, CATEGORY_KEYS)) return false
  if (candidate.id !== approved.id) return false
  if (candidate.ruleVersion !== approved.ruleVersion) return false
  if (candidate.disposition !== approved.disposition) return false
  if (candidate.requiresExplicitCommitment !== approved.requiresExplicitCommitment) return false
  if (candidate.applicability !== approved.applicability) return false
  const codes = candidate.codes
  if (!Array.isArray(codes) || codes.length !== approved.codes.length) return false
  return approved.codes.every((code, index) => codes[index] === code)
}

function policyMatchesApproved(value: unknown): boolean {
  if (!isRecord(value) || !hasExactKeys(value, POLICY_KEYS)) return false
  if (value.ruleVersion !== APPROVED_HIGH_RISK_V1.ruleVersion) return false
  const categories = value.categories
  if (!Array.isArray(categories)) return false
  const approved = APPROVED_HIGH_RISK_V1.categories
  if (categories.length !== approved.length) return false
  return approved.every((category, index) => categoryMatches(categories[index], category))
}

export interface ResolvedHighRiskPolicy {
  policy: HighRiskPolicy
  unapproved: boolean
}

export function resolveHighRiskPolicy(value: unknown): ResolvedHighRiskPolicy {
  if (value === undefined) return { policy: APPROVED_HIGH_RISK_V1, unapproved: false }
  try {
    if (policyMatchesApproved(value)) {
      return { policy: APPROVED_HIGH_RISK_V1, unapproved: false }
    }
  } catch {
    /* 读取抛错的策略对象按未批准策略失败关闭 */
  }
  return { policy: APPROVED_HIGH_RISK_V1, unapproved: true }
}

export function categoryForCode(policy: HighRiskPolicy, code: string): HighRiskCategory | null {
  return policy.categories.find((category) => category.codes.includes(code)) ?? null
}

export function categoryApplicable(
  category: HighRiskCategory,
  requirements: Requirements,
): boolean {
  if (category.requiresExplicitCommitment) return requirements.requiresWatertightOrPrintable
  if (category.applicability === 'nonempty') return requirements.requiresNonemptyDeliverable
  return requirements.requiresEvaluatedGeometry
}

export function normalizeRequirements(v: Partial<Requirements> | undefined): Requirements {
  return {
    requiresEvaluatedGeometry: v?.requiresEvaluatedGeometry ?? true,
    requiresWatertightOrPrintable: v?.requiresWatertightOrPrintable ?? false,
    requiresNonemptyDeliverable: v?.requiresNonemptyDeliverable ?? true,
    scope: isText(v?.scope) ? v.scope : null,
  }
}
