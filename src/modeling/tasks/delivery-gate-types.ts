/**
 * 6.10 交付门公共与内部类型。
 * 公共类型由 delivery-gate.ts 重新导出以保持原接口不变。
 */
import type {
  DecisionEvaluationRequest,
  DecisionPublicJwk,
  HumanDecisionReference,
} from './decision-grants.js'
import type { EvidenceCoverage, ResourceStamp } from './types.js'

export const DELIVERY_GATE_SCHEMA_VERSION = 1 as const

export type DeliveryGateStatus = 'blocked' | 'deferred' | 'released'
export type DeliveryVerdictState = 'pass' | 'fail' | 'degraded' | 'unavailable'
export type DeliveryStage = 'intermediate' | 'final'
export type DeliveryFindingRisk = 'high_risk' | 'not_high_risk' | 'unknown'

export type Outcome = 'pass' | 'fail' | 'degraded'

export interface Locator {
  kind: string
  data: Record<string, unknown>
}

export interface CoverageGap {
  domain: string
  reason: string
  detail: string
}

export interface Coverage {
  status: 'complete' | 'partial' | 'unavailable'
  covered: string[]
  gaps: CoverageGap[]
}

export interface DeliveryFinding {
  findingId: string
  ruleId: string
  code: string
  message: string
  locator: Locator
}

export interface RuleResult {
  ruleId: string
  outcome: Outcome
  coverage: Coverage
  findings: DeliveryFinding[]
}

export interface Declaration {
  findingId: string
  locator: Locator
  reason: string
  impact: string
  stage: string
  revisions: ResourceStamp[]
  ruleVersion: string
  geometrySha256: string
}

export interface DeliveryEvaluationRecord {
  evidenceId: string
  digest: string
  taskId: string
  acceptanceVersion: number
  ruleVersion: string
  highRiskRuleVersion: string
  geometrySha256: string
  resources: ResourceStamp[]
  coverage: Coverage
  verdict: Outcome
  requiredRules: string[]
  requiredCoverage?: string[]
  results: RuleResult[]
  findings: DeliveryFinding[]
  declarations?: Declaration[]
}

export interface LedgerEvidence {
  id: string
  digest: string | null
  resources: ResourceStamp[]
  ruleVersion: string
  acceptanceVersion: number
  coverage?: EvidenceCoverage
  fresh?: boolean
  staleReasons?: readonly string[]
}

export interface Requirements {
  requiresEvaluatedGeometry: boolean
  requiresWatertightOrPrintable: boolean
  requiresNonemptyDeliverable: boolean
  scope: string | null
}

export interface HighRiskCategory {
  id: string
  ruleVersion: string
  disposition: 'high_risk_block'
  requiresExplicitCommitment: boolean
  applicability: 'evaluated' | 'watertight' | 'nonempty'
  codes: readonly string[]
}

export interface HighRiskPolicy {
  ruleVersion: string
  categories: readonly HighRiskCategory[]
}

export interface DecisionSource {
  status: 'available' | 'unavailable'
  target: string | null
  reason: string
}

export interface DecisionSidecar {
  version: 1
  grant: string | null
  public_keys: Readonly<Record<string, DecisionPublicJwk>>
  decision_id: string | null
  request_sha256: string | null
  kid: string | null
}

export interface DecisionAttempt {
  sidecar: DecisionSidecar
  request: DecisionEvaluationRequest
  reference: HumanDecisionReference
  now: number
}

export interface DecisionTrust {
  source: DecisionSource
  now: number
  verifiedReferences?: readonly unknown[]
  attempts?: Readonly<Record<string, DecisionAttempt>>
}

export interface DeliveryGateInput {
  task: {
    taskId: string
    sessionId?: string
    acceptanceVersion: number
    requirements?: Partial<Requirements>
  }
  expectedRuleVersion?: string
  highRiskPolicy?: HighRiskPolicy
  currentResources?: Readonly<Record<string, number | ResourceStamp>>
  evaluations: readonly DeliveryEvaluationRecord[]
  ledgerEvidence?: readonly LedgerEvidence[]
  decisions?: DecisionTrust
  stage?: DeliveryStage
  evaluationBlockers?: readonly string[]
  optionalEvidence?: { images?: number | readonly unknown[] }
  sanitizeText?: (value: string, max?: number) => string
}

export interface Disclosure {
  decisionId: string
  originEvent: string
  userId: string
  sessionId: string
  taskId: string
  scope: string
  geometrySha256: string
  ruleVersion: string
  expiresAt: number
  verifiedBy: 'verified-reference' | 'verified-grant'
}

export interface DeclarationAssessment {
  findingId: string
  state: 'declared_pending' | 'stale' | 'unmatched'
  reason: string
  declaration: Declaration | null
}

export interface FindingAssessment extends DeliveryFinding {
  risk: DeliveryFindingRisk
  categoryId: string | null
  applicable: boolean
  declaration: DeclarationAssessment | null
  accepted: boolean
  acceptance: Disclosure | null
  blocked: boolean
  deferred: boolean
  reasons: string[]
  riskDisclosure: string | null
}

export interface RuleSummary {
  ruleId: string
  outcome: Outcome
  required: boolean
  coverage: Coverage
  findings: DeliveryFinding[]
}

export interface DecisionError {
  findingId: string
  code: string
  reason: string
}

export interface DeliveryGateAggregate {
  schemaVersion: typeof DELIVERY_GATE_SCHEMA_VERSION
  taskId: string
  acceptanceVersion: number
  status: DeliveryGateStatus
  clean: boolean
  verdictState: DeliveryVerdictState
  ruleVersion: string | null
  highRiskRuleVersion: string
  reasons: string[]
  rules: RuleSummary[]
  requiredRules: string[]
  missingRules: string[]
  missingCoverage: string[]
  coverage: Coverage
  coverageGaps: CoverageGap[]
  findings: FindingAssessment[]
  declarations: DeclarationAssessment[]
  decisionSource: DecisionSource
  decisionErrors: DecisionError[]
  evidence: { ledgerIds: string[]; usedIds: string[]; staleIds: string[] }
  optionalEvidence: {
    images: { present: number; missing: boolean; required: false; effect: 'not-required' }
  }
  geometrySha256: string | null
}

export interface DeliveryGateSummary {
  status: DeliveryGateStatus
  clean: boolean
  taskCount: number
  releasedCount: number
  blockedCount: number
  deferredCount: number
  reasons: string[]
}

export interface DeliveryProjectionContext {
  expectedRuleVersion?: string
  highRiskPolicy?: HighRiskPolicy
  evaluationsByTask?: Readonly<Record<string, readonly DeliveryEvaluationRecord[]>>
  decisions?: DecisionTrust
  stage?: DeliveryStage
  requirementsByTask?: Readonly<Record<string, Partial<Requirements>>>
  currentResources?: Readonly<Record<string, number | ResourceStamp>>
  evaluationBlockersByTask?: Readonly<Record<string, readonly string[]>>
}

export interface DeliveryTreeNode {
  delivery: DeliveryGateAggregate
  children?: readonly DeliveryTreeNode[]
}

export interface CheckContext {
  taskId: string
  sessionId: string | null
  acceptanceVersion: number
  expectedRuleVersion: string | null
  policy: HighRiskPolicy
  requirements: Requirements
  currentResources?: Readonly<Record<string, number | ResourceStamp>>
  ledgerEvidence?: readonly LedgerEvidence[]
  blockers: Set<string>
  staleIds: Set<string>
  usedIds: Set<string>
  ledgerIds: Set<string>
}

export interface DecisionContext extends CheckContext {
  geometry: string | null
  decisions?: DecisionTrust
}

export interface AttemptOutcome {
  ok: boolean
  acceptance?: Disclosure
  reason?: string
  code?: string
  detail?: string
}

export interface Resolution {
  accepted: boolean
  acceptance: Disclosure | null
  reasons: string[]
  errors: DecisionError[]
}

export interface AggregationState {
  blockers: Set<string>
  reasons: Set<string>
  rules: Map<string, RuleSummary>
  findings: Map<string, DeliveryFinding>
  declarations: Map<string, { declaration: Declaration; record: DeliveryEvaluationRecord }>
  requiredRules: Set<string>
  requiredCoverage: Set<string>
  covered: Set<string>
  gaps: Map<string, CoverageGap>
  geometries: Set<string>
  recordVerdicts: DeliveryVerdictState[]
  validRecords: number
}

export interface FinalizedCoverage {
  coverage: Coverage
  missingRules: string[]
  missingCoverage: string[]
  gaps: CoverageGap[]
}
