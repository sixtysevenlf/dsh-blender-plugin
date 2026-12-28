import { createHash, generateKeyPairSync } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DecisionSigningKey,
  type DecisionEvaluationRequest,
  type HumanDecisionReference,
} from '../../../../src/modeling/tasks/decision-grants.js'
import {
  aggregateDeliveryGate,
  APPROVED_HIGH_RISK_V1,
  type DeliveryEvaluationRecord,
  type DeliveryFinding,
} from '../../../../src/modeling/tasks/delivery-gate.js'
import {
  createHumanDecisionService,
  isVerifiedHumanDecisionReference,
  sidecarFromDecisionService,
  type HostTarget,
  type HumanDecisionService,
  type TrustedUserEventSource,
} from '../../../../src/modeling/tasks/human-decisions.js'
import { buildProjectionSnapshot } from '../../../../src/modeling/tasks/projection.js'
import type { DerivedLedger } from '../../../../src/modeling/tasks/types.js'

const NOW = 1_800_000_000
const RESOURCE_ID = '11111111-1111-4111-8111-111111111111'
const GEOMETRY = 'b'.repeat(64)
const DIGEST = 'a'.repeat(64)
const RULE_VERSION = 'evaluation-rules-v1'
const HIGH_RISK_VERSION = 'high-risk-v1'
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const TASKS_DIR = path.join(REPO_ROOT, 'src', 'modeling', 'tasks')
const HIGH_RISK_FIXTURE = path.join(REPO_ROOT, 'tests', 'fixtures', 'modeling', 'high-risk-v1.json')
const APPROVAL_CONFIG = path.join(REPO_ROOT, 'config', 'modeling-policy-approval-v1.json')
const SCOPE = 'delivery:task-1'
const TASK_ID = 'task-1'
const SESSION_ID = 'root-session-1'

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const TEST_SIGNING_KEY = DecisionSigningKey.fromPrivateKey({
  kid: 'delivery-isolated-test-v1',
  privateKey,
})

const services: HumanDecisionService[] = []

afterEach(() => {
  for (const service of services.splice(0)) service.dispose()
})

interface IsolatedTestSource extends TrustedUserEventSource {
  readonly testOnly: true
  emit(event: unknown): void
}

function makeIsolatedTestSource(target: HostTarget = 'web'): IsolatedTestSource {
  const handlers = new Set<(event: unknown) => void>()
  return {
    target,
    testOnly: true,
    capability: () => ({
      status: 'available',
      target,
      reason: 'isolated-test-source',
      highRiskExemption: 'allowed',
    }),
    install(handler) {
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
    emit(event) {
      for (const handler of [...handlers]) handler(event)
    },
  }
}

function bindingFor(findingId: string) {
  return {
    user_id: 'user-1',
    session_id: SESSION_ID,
    task_id: TASK_ID,
    finding_id: findingId,
    geometry_sha256: GEOMETRY,
    rule_version: HIGH_RISK_VERSION,
    scope: SCOPE,
  }
}

function stamp(revision = 1) {
  return { resourceId: RESOURCE_ID, revision, kind: 'mesh' as const, generation: 1 }
}

function completeCoverage() {
  return {
    status: 'complete' as const,
    covered: ['evaluated-topology', 'evaluated-shading'],
    gaps: [],
  }
}

function makeLedgerEvidence(overrides: any = {}) {
  return {
    id: 'ev-eval-1',
    kind: 'observation',
    ref: 'eval:ev-eval-1',
    digest: DIGEST,
    resources: [stamp()],
    ruleVersion: RULE_VERSION,
    acceptanceVersion: 1,
    coverage: 'complete' as const,
    fresh: true,
    staleReasons: [],
    ...overrides,
  }
}

function makeEvaluation(
  overrides: Partial<DeliveryEvaluationRecord> & Record<string, any> = {},
): DeliveryEvaluationRecord {
  const coverage = overrides.coverage ?? completeCoverage()
  const results = overrides.results ?? [
    { ruleId: 'evaluated-view-required', outcome: 'pass', coverage, findings: [] },
    { ruleId: 'coverage-required', outcome: 'pass', coverage, findings: [] },
  ]
  return {
    evidenceId: 'ev-eval-1',
    digest: DIGEST,
    taskId: TASK_ID,
    acceptanceVersion: 1,
    ruleVersion: RULE_VERSION,
    highRiskRuleVersion: HIGH_RISK_VERSION,
    geometrySha256: GEOMETRY,
    resources: [stamp()],
    coverage,
    verdict: 'pass',
    requiredRules: ['evaluated-view-required', 'coverage-required'],
    requiredCoverage: ['evaluated-topology', 'evaluated-shading'],
    results,
    findings: [],
    declarations: [],
    ...overrides,
  }
}

function makeFinding(
  overrides: Partial<DeliveryFinding> & Record<string, any> = {},
): DeliveryFinding {
  return {
    findingId: 'finding-1',
    ruleId: 'evaluated-view-required',
    code: 'non-finite-coordinates',
    message: '求值顶点包含非有限坐标',
    locator: { kind: 'vertex', data: { index: 3, axis: 'x' } },
    ...overrides,
  }
}

function makeFailEvaluation(
  finding: DeliveryFinding,
  overrides: any = {},
): DeliveryEvaluationRecord {
  const coverage = completeCoverage()
  return makeEvaluation({
    verdict: 'fail',
    coverage,
    results: [
      { ruleId: 'evaluated-view-required', outcome: 'fail', coverage, findings: [finding] },
      { ruleId: 'coverage-required', outcome: 'pass', coverage, findings: [] },
    ],
    findings: [finding],
    ...overrides,
  })
}

function makeDeclaration(finding: DeliveryFinding, overrides: any = {}) {
  return {
    findingId: finding.findingId,
    locator: finding.locator,
    reason: '该开放边界符合当前阶段意图',
    impact: '最终交付前仍需确认或修复',
    stage: 'final',
    revisions: [stamp()],
    ruleVersion: RULE_VERSION,
    geometrySha256: GEOMETRY,
    ...overrides,
  }
}

function baseRequirements(overrides: any = {}) {
  return {
    requiresEvaluatedGeometry: true,
    requiresWatertightOrPrintable: false,
    requiresNonemptyDeliverable: true,
    scope: SCOPE,
    ...overrides,
  }
}

function makeInput(overrides: any = {}) {
  const evaluations = overrides.evaluations ?? [overrides.evaluation ?? makeEvaluation()]
  const ledgerEvidence = overrides.ledgerEvidence ?? [makeLedgerEvidence()]
  const input: any = {
    task: {
      taskId: TASK_ID,
      sessionId: SESSION_ID,
      acceptanceVersion: 1,
      requirements: overrides.requirements ?? baseRequirements(),
      ...(overrides.task ?? {}),
    },
    expectedRuleVersion: overrides.expectedRuleVersion ?? RULE_VERSION,
    currentResources: overrides.currentResources ?? {
      [RESOURCE_ID]: stamp(),
    },
    evaluations,
    ledgerEvidence,
    stage: overrides.stage ?? 'final',
    optionalEvidence: overrides.optionalEvidence ?? { images: 0 },
  }
  if ('highRiskPolicy' in overrides) input.highRiskPolicy = overrides.highRiskPolicy
  if ('decisions' in overrides) input.decisions = overrides.decisions
  return input
}

function emitAcceptedDecision(
  source: IsolatedTestSource,
  findingId: string,
  overrides: Record<string, unknown> = {},
): string {
  const decisionId = 'decision-' + findingId
  const binding = bindingFor(findingId)
  source.emit({
    kind: 'human-decision',
    decision_id: decisionId,
    origin_event: 'user-event-' + findingId,
    outcome: 'accepted',
    ...binding,
    expires_at: NOW + 3600,
    ...overrides,
  })
  return decisionId
}

function decisionTrustFor(findingIds: readonly string[], now = NOW) {
  const source = makeIsolatedTestSource()
  const service = createHumanDecisionService({
    source,
    signingKey: TEST_SIGNING_KEY,
    now: () => NOW,
    ttlSeconds: 60,
  })
  services.push(service)
  const verifiedReferences: unknown[] = []
  const attempts: Record<string, any> = {}
  for (const findingId of findingIds) {
    const decisionId = emitAcceptedDecision(source, findingId)
    const observation = bindingFor(findingId)
    const verified = service.verifyReference({ decision_id: decisionId, observation, now: NOW })
    if (!verified.ok) throw new Error('test decision verification failed')
    expect(isVerifiedHumanDecisionReference(verified.verified)).toBe(true)
    verifiedReferences.push(verified.verified)
    const request: DecisionEvaluationRequest = {
      v: 1,
      op: 'evaluate',
      decision_id: decisionId,
      ...observation,
      input_sha256: 'c'.repeat(64),
    }
    const issued = service.issueGrant({ request, observation, now: NOW })
    if (!issued.ok) throw new Error('test grant issuance failed: ' + issued.reason)
    attempts[findingId] = {
      sidecar: sidecarFromDecisionService(service, issued),
      request,
      reference: verified.verified.reference as HumanDecisionReference,
      now: NOW,
    }
  }
  return {
    decisions: {
      source: service.capability(),
      now,
      verifiedReferences,
      attempts,
    },
    service,
  }
}

function makeDerivedLedger(): DerivedLedger {
  const acceptance = {
    version: 1,
    criteria: ['按已批准规则交付'],
    source: 'user-request' as const,
    reason: '用户交付要求',
    parentVersion: null,
  }
  return {
    schemaVersion: 1,
    events: [],
    resources: { [RESOURCE_ID]: 1 },
    roots: [TASK_ID],
    tasks: {
      [TASK_ID]: {
        id: TASK_ID,
        parentId: null,
        rootId: TASK_ID,
        order: 0,
        title: '交付门任务',
        required: true,
        acceptance,
        acceptanceHistory: [acceptance],
        assignee: null,
        progress: null,
        blocked: false,
        needsRecovery: false,
        evidence: [makeLedgerEvidence() as any],
        completion: null,
        done: false,
        staleDone: false,
        staleReasons: [],
        unmetChildren: [],
        history: [],
      },
    },
  }
}

describe('structured delivery gate aggregation', () => {
  it('releases a clean pass only with current complete evidence and never requires optional screenshots', () => {
    const result = aggregateDeliveryGate(makeInput())
    expect(result.status).toBe('released')
    expect(result.verdictState).toBe('pass')
    expect(result.clean).toBe(true)
    expect(result.reasons).toEqual([])
    expect(result.findings).toEqual([])
    expect(result.rules.map((rule) => [rule.ruleId, rule.outcome])).toEqual([
      ['coverage-required', 'pass'],
      ['evaluated-view-required', 'pass'],
    ])
    expect(result.optionalEvidence.images).toMatchObject({
      present: 0,
      missing: true,
      required: false,
      effect: 'not-required',
    })
    expect(result.decisionSource.status).toBe('unavailable')

    const withImage = aggregateDeliveryGate(makeInput({ optionalEvidence: { images: 1 } }))
    expect(withImage.status).toBe('released')
    expect(withImage.clean).toBe(true)
    expect(withImage.optionalEvidence.images.present).toBe(1)
  })

  it('fails closed with no evaluation evidence or no projection delivery context', () => {
    const empty = aggregateDeliveryGate(makeInput({ evaluations: [], ledgerEvidence: [] }))
    expect(empty.status).toBe('blocked')
    expect(empty.clean).toBe(false)
    expect(empty.verdictState).toBe('unavailable')
    expect(empty.reasons).toContain('delivery-evidence-missing')

    const snapshot = buildProjectionSnapshot(makeDerivedLedger(), {
      profile: 'web',
      sessionId: SESSION_ID,
      rootId: TASK_ID,
    })
    expect(snapshot.tree[0]!.delivery.status).toBe('blocked')
    expect(snapshot.tree[0]!.delivery.clean).toBe(false)
    expect(snapshot.tree[0]!.delivery.verdictState).toBe('unavailable')
    expect(snapshot.tree[0]!.delivery.reasons).toContain('delivery-context-missing')
    expect(snapshot.deliveryGate).toMatchObject({
      status: 'blocked',
      clean: false,
      taskCount: 1,
      releasedCount: 0,
      blockedCount: 1,
    })
  })

  it('rechecks acceptance version, rule versions and ledger freshness item by item', () => {
    const stale = aggregateDeliveryGate(
      makeInput({
        ledgerEvidence: [makeLedgerEvidence({ fresh: false, staleReasons: ['resource-revision'] })],
      }),
    )
    expect(stale.status).toBe('blocked')
    expect(stale.clean).toBe(false)
    expect(stale.verdictState).toBe('degraded')
    expect(stale.reasons).toEqual(expect.arrayContaining(['evidence-stale', 'resource-revision']))

    const acceptance = aggregateDeliveryGate(
      makeInput({ evaluation: makeEvaluation({ acceptanceVersion: 2 }) }),
    )
    expect(acceptance.status).toBe('blocked')
    expect(acceptance.reasons).toContain('acceptance-version-mismatch')

    const taskAcceptance = aggregateDeliveryGate(
      makeInput({
        ledgerEvidence: [makeLedgerEvidence({ acceptanceVersion: 1 })],
        task: { acceptanceVersion: 2 },
      }),
    )
    expect(taskAcceptance.status).toBe('blocked')
    expect(taskAcceptance.reasons).toContain('acceptance-version-mismatch')

    const rules = aggregateDeliveryGate(
      makeInput({ evaluation: makeEvaluation({ ruleVersion: 'old-rules' }) }),
    )
    expect(rules.status).toBe('blocked')
    expect(rules.reasons).toContain('rule-version-mismatch')

    const highRiskVersion = aggregateDeliveryGate(
      makeInput({ evaluation: makeEvaluation({ highRiskRuleVersion: 'high-risk-v0' }) }),
    )
    expect(highRiskVersion.status).toBe('blocked')
    expect(highRiskVersion.reasons).toContain('high-risk-version-mismatch')
  })

  it('rechecks resources, coverage, required rules and required coverage', () => {
    const staleResource = aggregateDeliveryGate(
      makeInput({ currentResources: { [RESOURCE_ID]: stamp(2) } }),
    )
    expect(staleResource.status).toBe('blocked')
    expect(staleResource.reasons).toContain('resource-revision-mismatch')

    const missingResource = aggregateDeliveryGate(makeInput({ currentResources: {} }))
    expect(missingResource.status).toBe('blocked')
    expect(missingResource.reasons).toContain('resource-unavailable')

    const gap = { domain: 'evaluated-shading', reason: 'extractor-unavailable', detail: '' }
    const partial = aggregateDeliveryGate(
      makeInput({
        evaluation: makeEvaluation({
          verdict: 'pass',
          coverage: { status: 'partial', covered: ['evaluated-topology'], gaps: [gap] },
          results: [
            {
              ruleId: 'evaluated-view-required',
              outcome: 'pass',
              coverage: completeCoverage(),
              findings: [],
            },
            {
              ruleId: 'coverage-required',
              outcome: 'pass',
              coverage: completeCoverage(),
              findings: [],
            },
          ],
        }),
        ledgerEvidence: [makeLedgerEvidence({ coverage: 'partial' })],
      }),
    )
    expect(partial.status).toBe('blocked')
    expect(partial.clean).toBe(false)
    expect(partial.verdictState).toBe('degraded')
    expect(partial.reasons).toEqual(
      expect.arrayContaining([
        'coverage-incomplete',
        'coverage-degraded',
        'verdict-mismatch',
        'required-coverage-missing',
      ]),
    )
    expect(partial.coverageGaps).toEqual([gap])

    const missingRule = aggregateDeliveryGate(
      makeInput({
        evaluation: makeEvaluation({
          requiredRules: ['evaluated-view-required', 'coverage-required', 'hard-budget-limit'],
        }),
      }),
    )
    expect(missingRule.status).toBe('blocked')
    expect(missingRule.verdictState).toBe('degraded')
    expect(missingRule.missingRules).toEqual(['hard-budget-limit'])
    expect(missingRule.reasons).toContain('required-rule-missing')
  })

  it('rejects unbound ledger evidence, task mismatch, duplicate conflicting rules and tampered verdicts', () => {
    const wrongId = aggregateDeliveryGate(
      makeInput({ ledgerEvidence: [makeLedgerEvidence({ id: 'ev-other' })] }),
    )
    expect(wrongId.status).toBe('blocked')
    expect(wrongId.reasons).toContain('evidence-binding-mismatch')

    const wrongDigest = aggregateDeliveryGate(
      makeInput({ ledgerEvidence: [makeLedgerEvidence({ digest: 'd'.repeat(64) })] }),
    )
    expect(wrongDigest.reasons).toContain('evidence-binding-mismatch')

    const wrongTask = aggregateDeliveryGate(
      makeInput({ evaluation: makeEvaluation({ taskId: 'other-task' }) }),
    )
    expect(wrongTask.status).toBe('blocked')
    expect(wrongTask.reasons).toContain('task-mismatch')

    const conflict = aggregateDeliveryGate(
      makeInput({
        evaluations: [
          makeEvaluation(),
          makeEvaluation({
            evidenceId: 'ev-eval-2',
            digest: 'e'.repeat(64),
            verdict: 'fail',
            findings: [makeFinding()],
            results: [
              {
                ruleId: 'evaluated-view-required',
                outcome: 'fail',
                coverage: completeCoverage(),
                findings: [makeFinding()],
              },
              {
                ruleId: 'coverage-required',
                outcome: 'pass',
                coverage: completeCoverage(),
                findings: [],
              },
            ],
          }),
        ],
        ledgerEvidence: [
          makeLedgerEvidence(),
          makeLedgerEvidence({ id: 'ev-eval-2', digest: 'e'.repeat(64) }),
        ],
      }),
    )
    expect(conflict.status).toBe('blocked')
    expect(conflict.reasons).toContain('rule-conflict')

    const tamperedVerdict = aggregateDeliveryGate(
      makeInput({
        evaluation: makeEvaluation({
          verdict: 'pass',
          coverage: completeCoverage(),
          findings: [makeFinding()],
          results: [
            {
              ruleId: 'evaluated-view-required',
              outcome: 'pass',
              coverage: completeCoverage(),
              findings: [],
            },
            {
              ruleId: 'coverage-required',
              outcome: 'pass',
              coverage: completeCoverage(),
              findings: [],
            },
          ],
        }),
      }),
    )
    expect(tamperedVerdict.status).toBe('blocked')
    expect(tamperedVerdict.verdictState).toBe('fail')
    expect(tamperedVerdict.reasons).toEqual(
      expect.arrayContaining(['evaluation-invalid', 'verdict-mismatch']),
    )
  })

  it('classifies findings from the approved high-risk-v1 policy and blocks unknown codes', () => {
    const nonCommitted = makeFinding({ code: 'evaluated_boundary_edges_present' })
    const notHighRisk = aggregateDeliveryGate(
      makeInput({ evaluation: makeFailEvaluation(nonCommitted) }),
    )
    expect(notHighRisk.findings[0]).toMatchObject({
      findingId: 'finding-1',
      risk: 'not_high_risk',
      applicable: false,
      categoryId: 'watertight-printability-promise-violated',
      accepted: false,
      blocked: true,
    })
    expect(notHighRisk.reasons).toContain('finding-unresolved')

    const committed = aggregateDeliveryGate(
      makeInput({
        requirements: baseRequirements({ requiresWatertightOrPrintable: true }),
        evaluation: makeFailEvaluation(nonCommitted),
      }),
    )
    expect(committed.findings[0]).toMatchObject({
      risk: 'high_risk',
      applicable: true,
      categoryId: 'watertight-printability-promise-violated',
      accepted: false,
      blocked: true,
    })
    expect(committed.reasons).toEqual(
      expect.arrayContaining(['high-risk-unaccepted', 'decision-source-unavailable']),
    )

    const unknown = aggregateDeliveryGate(
      makeInput({ evaluation: makeFailEvaluation(makeFinding({ code: 'mystery-code' })) }),
    )
    expect(unknown.findings[0]).toMatchObject({ risk: 'unknown', applicable: false, blocked: true })
    expect(unknown.reasons).toContain('classification-unknown')

    const nonFinite = aggregateDeliveryGate(
      makeInput({
        evaluation: makeFailEvaluation(
          makeFinding({ code: 'evaluated_vertex_coordinate_non_finite' }),
        ),
      }),
    )
    expect(nonFinite.findings[0]).toMatchObject({
      risk: 'high_risk',
      categoryId: 'non-finite-coordinates',
    })
    expect(APPROVED_HIGH_RISK_V1.ruleVersion).toBe(HIGH_RISK_VERSION)
  })

  it('accepts high-risk only through real verified references or verified grants and keeps risk disclosure', () => {
    const finding = makeFinding()
    const evaluation = makeFailEvaluation(finding)
    const trust = decisionTrustFor([finding.findingId])
    const accepted = aggregateDeliveryGate(
      makeInput({
        evaluation,
        decisions: {
          source: trust.decisions.source,
          now: NOW,
          verifiedReferences: trust.decisions.verifiedReferences,
        },
      }),
    )
    expect(accepted.findings).toHaveLength(1)
    expect(accepted.findings[0]).toMatchObject({
      findingId: finding.findingId,
      code: finding.code,
      message: finding.message,
      risk: 'high_risk',
      accepted: true,
      blocked: false,
      acceptance: {
        decisionId: 'decision-finding-1',
        originEvent: 'user-event-finding-1',
        userId: 'user-1',
        sessionId: SESSION_ID,
        taskId: TASK_ID,
        scope: SCOPE,
        geometrySha256: GEOMETRY,
        ruleVersion: HIGH_RISK_VERSION,
        expiresAt: NOW + 3600,
        verifiedBy: 'verified-reference',
      },
    })
    expect(accepted.findings[0]!.riskDisclosure).toContain('original-high-risk-finding-retained')
    expect(accepted.findings[0]!.riskDisclosure).toContain('decision-finding-1')
    expect(accepted.status).toBe('released')
    expect(accepted.verdictState).toBe('fail')
    expect(accepted.clean).toBe(false)
    expect(accepted.reasons).toContain('high-risk-accepted')

    const withGrant = aggregateDeliveryGate(
      makeInput({
        evaluation,
        decisions: {
          source: trust.decisions.source,
          now: NOW,
          attempts: { [finding.findingId]: trust.decisions.attempts[finding.findingId] },
        },
      }),
    )
    expect(withGrant.findings[0]).toMatchObject({
      accepted: true,
      blocked: false,
      acceptance: { verifiedBy: 'verified-grant', decisionId: 'decision-finding-1' },
    })
    expect(withGrant.status).toBe('released')
    expect(withGrant.clean).toBe(false)
    expect(withGrant.verdictState).toBe('fail')

    const tamperedAttempt = JSON.parse(JSON.stringify(trust.decisions.attempts[finding.findingId]))
    tamperedAttempt.sidecar.grant = tamperedAttempt.sidecar.grant.slice(0, -2) + 'aa'
    const tampered = aggregateDeliveryGate(
      makeInput({
        evaluation,
        decisions: {
          source: trust.decisions.source,
          now: NOW,
          attempts: { [finding.findingId]: tamperedAttempt },
        },
      }),
    )
    expect(tampered.status).toBe('blocked')
    expect(tampered.findings[0]).toMatchObject({ accepted: false, blocked: true })
    expect(tampered.reasons).toEqual(
      expect.arrayContaining(['high-risk-unaccepted', 'decision-invalid']),
    )
    expect(tampered.findings).toHaveLength(1)
  })

  it('rejects forged booleans, unverified references, wrong bindings and expired decisions', () => {
    const finding = makeFinding()
    const evaluation = makeFailEvaluation(finding)
    const forgedRecord = aggregateDeliveryGate(
      makeInput({
        evaluation: makeEvaluation({
          ...evaluation,
          confirmed: true,
          accepted: true,
          user_accepted: true,
        }),
      }),
    )
    expect(forgedRecord.status).toBe('blocked')
    expect(forgedRecord.clean).toBe(false)
    expect(forgedRecord.reasons).toContain('evaluation-untrusted-claim')

    const forgedTrust = aggregateDeliveryGate(
      makeInput({
        evaluation,
        decisions: {
          source: { status: 'available', target: 'web', reason: 'isolated-test-source' },
          now: NOW,
          verifiedReferences: [
            {
              accepted: true,
              confirmed: true,
              reference: {
                ...bindingFor(finding.findingId),
                decision_id: 'forged',
                origin_event: 'fake',
                expires_at: NOW + 3600,
              },
            },
          ],
        },
      }),
    )
    expect(forgedTrust.status).toBe('blocked')
    expect(forgedTrust.findings[0]).toMatchObject({ accepted: false, blocked: true })
    expect(forgedTrust.reasons).toEqual(
      expect.arrayContaining(['decision-untrusted', 'high-risk-unaccepted']),
    )

    const trust = decisionTrustFor([finding.findingId])
    const expired = aggregateDeliveryGate(
      makeInput({
        evaluation,
        decisions: {
          source: trust.decisions.source,
          now: NOW + 4000,
          verifiedReferences: trust.decisions.verifiedReferences,
        },
      }),
    )
    expect(expired.status).toBe('blocked')
    expect(expired.findings[0]).toMatchObject({ accepted: false, blocked: true })
    expect(expired.reasons).toContain('decision-expired')

    const wrongBinding = aggregateDeliveryGate(
      makeInput({
        evaluation,
        requirements: baseRequirements({ scope: 'other-scope' }),
        decisions: {
          source: trust.decisions.source,
          now: NOW,
          verifiedReferences: trust.decisions.verifiedReferences,
        },
      }),
    )
    expect(wrongBinding.status).toBe('blocked')
    expect(wrongBinding.findings[0]).toMatchObject({ accepted: false, blocked: true })
    expect(wrongBinding.reasons).toContain('decision-binding-mismatch')
  })

  it('handles pending non-high-risk declarations: final blocks, intermediate defers, stale blocks', () => {
    const finding = makeFinding({ code: 'evaluated_boundary_edges_present' })
    const evaluation = makeFailEvaluation(finding)
    const declaration = makeDeclaration(finding)

    const final = aggregateDeliveryGate(
      makeInput({
        evaluation: makeEvaluation({ ...evaluation, declarations: [declaration] }),
        stage: 'final',
      }),
    )
    expect(final.status).toBe('blocked')
    expect(final.clean).toBe(false)
    expect(final.findings[0]).toMatchObject({
      risk: 'not_high_risk',
      blocked: true,
      declaration: { state: 'declared_pending' },
    })
    expect(final.reasons).toContain('declaration-pending')

    const intermediate = aggregateDeliveryGate(
      makeInput({
        evaluation: makeEvaluation({ ...evaluation, declarations: [declaration] }),
        stage: 'intermediate',
      }),
    )
    expect(intermediate.status).toBe('deferred')
    expect(intermediate.clean).toBe(false)
    expect(intermediate.verdictState).toBe('fail')
    expect(intermediate.findings[0]).toMatchObject({
      deferred: true,
      blocked: false,
      declaration: { state: 'declared_pending' },
    })
    expect(intermediate.reasons).toContain('declaration-pending')

    const stale = aggregateDeliveryGate(
      makeInput({
        evaluation: makeEvaluation({
          ...evaluation,
          declarations: [makeDeclaration(finding, { geometrySha256: 'f'.repeat(64) })],
        }),
        stage: 'intermediate',
      }),
    )
    expect(stale.status).toBe('blocked')
    expect(stale.findings[0]).toMatchObject({
      blocked: true,
      declaration: { state: 'stale' },
    })
    expect(stale.reasons).toContain('exception-stale')

    const highRiskPending = aggregateDeliveryGate(
      makeInput({
        evaluation: makeEvaluation({
          ...makeFailEvaluation(makeFinding()),
          declarations: [makeDeclaration(makeFinding())],
        }),
      }),
    )
    expect(highRiskPending.status).toBe('blocked')
    expect(highRiskPending.findings[0]).toMatchObject({
      risk: 'high_risk',
      accepted: false,
      blocked: true,
    })
    expect(highRiskPending.reasons).toContain('high-risk-unaccepted')
  })
})

describe('projection compatibility and production boundary', () => {
  it('adds a read-only delivery aggregate to the visible projection without changing task completion', () => {
    const derived = makeDerivedLedger()
    const scope = { profile: 'web' as const, sessionId: SESSION_ID, rootId: TASK_ID }
    const snapshot = buildProjectionSnapshot(derived, scope, {
      delivery: {
        expectedRuleVersion: RULE_VERSION,
        evaluationsByTask: { [TASK_ID]: [makeEvaluation()] },
        requirementsByTask: { [TASK_ID]: baseRequirements() },
        stage: 'final',
      },
    })
    expect(snapshot.tree[0]!.delivery.status).toBe('released')
    expect(snapshot.tree[0]!.delivery.clean).toBe(true)
    expect(snapshot.deliveryGate).toMatchObject({
      status: 'released',
      clean: true,
      taskCount: 1,
      releasedCount: 1,
      blockedCount: 0,
      deferredCount: 0,
    })
    expect(snapshot.tree[0]!.done).toBe(false)
    expect(snapshot.tree[0]!.completion).toBeNull()
    expect(snapshot.events).toEqual([])
    expect(snapshot.summary).toEqual({
      taskCount: 1,
      doneCount: 0,
      staleDoneCount: 0,
      blockedCount: 0,
      needsRecoveryCount: 0,
      reopenCount: 0,
    })
  })

  it('redacts paths and secrets from projected delivery findings and keeps negative disclosure visible', () => {
    const finding = makeFinding({
      message: 'bad geometry at D:/private/model.blend token=sk-secret12345678',
    })
    const evaluation = makeFailEvaluation(finding)
    const derived = makeDerivedLedger()
    const snapshot = buildProjectionSnapshot(
      derived,
      { profile: 'web', sessionId: SESSION_ID, rootId: TASK_ID },
      {
        delivery: {
          expectedRuleVersion: RULE_VERSION,
          evaluationsByTask: { [TASK_ID]: [evaluation] },
          requirementsByTask: { [TASK_ID]: baseRequirements() },
          stage: 'final',
        },
      },
    )
    const serialized = JSON.stringify(snapshot)
    expect(serialized).not.toContain('D:/private')
    expect(serialized).not.toContain('sk-secret12345678')
    expect(snapshot.tree[0]!.delivery.status).toBe('blocked')
    expect(snapshot.tree[0]!.delivery.clean).toBe(false)
    expect(snapshot.tree[0]!.delivery.findings).toHaveLength(1)
    expect(snapshot.tree[0]!.delivery.findings[0]!.message).toContain('[path]')
  })
})

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  const record = value as Record<string, unknown>
  return (
    '{' +
    Object.keys(record)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + canonicalJson(record[key]))
      .join(',') +
    '}'
  )
}

function sha256Json(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex')
}

describe('approved high-risk policy integrity and readable module boundaries', () => {
  it('matches the approved high-risk-v1 fixture and approval anchor without exemptions', () => {
    const fixture = JSON.parse(readFileSync(HIGH_RISK_FIXTURE, 'utf8'))
    const approval = JSON.parse(readFileSync(APPROVAL_CONFIG, 'utf8'))
    expect(fixture.status).toBe('approved')
    expect(fixture.rule_version).toBe(HIGH_RISK_VERSION)
    expect(fixture.approval).toMatchObject({
      state: 'approved',
      origin: 'developer_explicit_content_acceptance',
      includes_exemptions: false,
      is_individual_waiver: false,
      self_report_replaces_record: false,
      task_checked: false,
    })
    expect(sha256Json(fixture)).toBe(approval.scope.high_risk.content_sha256)
    expect(sha256Json(fixture.categories)).toBe(approval.scope.high_risk.classification_sha256)
    expect(approval.scope.high_risk.rule_version).toBe(HIGH_RISK_VERSION)
    const expected = fixture.categories.map((category: any) => {
      const facts = category.observable_evidence.map((entry: any) => entry.fact)
      const codes = [
        category.id,
        ...facts.flatMap((fact: string) => [fact, fact.replaceAll('_', '-')]),
      ]
      const applicability = category.applicability.requires_explicit_commitment
        ? 'watertight'
        : category.id === 'unusable-evaluated-geometry'
          ? 'nonempty'
          : 'evaluated'
      return {
        id: category.id,
        ruleVersion: category.version,
        disposition: category.disposition,
        requiresExplicitCommitment: category.applicability.requires_explicit_commitment,
        applicability,
        codes,
      }
    })
    expect(APPROVED_HIGH_RISK_V1).toEqual({
      ruleVersion: fixture.rule_version,
      categories: expected,
    })
  })

  it('rejects unapproved highRiskPolicy weakening same-name categories and never self-reports clean pass', () => {
    const cleanWeakened = aggregateDeliveryGate(
      makeInput({ highRiskPolicy: { ruleVersion: HIGH_RISK_VERSION, categories: [] } }),
    )
    expect(cleanWeakened.status).toBe('blocked')
    expect(cleanWeakened.clean).toBe(false)
    expect(cleanWeakened.verdictState).not.toBe('pass')
    expect(cleanWeakened.reasons).toContain('high-risk-policy-unapproved')

    const nullPolicy = aggregateDeliveryGate(makeInput({ highRiskPolicy: null }))
    expect(nullPolicy.status).toBe('blocked')
    expect(nullPolicy.clean).toBe(false)
    expect(nullPolicy.reasons).toContain('high-risk-policy-unapproved')

    const malformed = aggregateDeliveryGate(
      makeInput({ highRiskPolicy: { ruleVersion: HIGH_RISK_VERSION } }),
    )
    expect(malformed.status).toBe('blocked')
    expect(malformed.clean).toBe(false)
    expect(malformed.reasons).toContain('high-risk-policy-unapproved')

    const weakenedCategories = APPROVED_HIGH_RISK_V1.categories.map((category) =>
      category.id === 'non-finite-coordinates'
        ? {
            ...category,
            requiresExplicitCommitment: true,
            applicability: 'watertight' as const,
            codes: ['non-finite-coordinates'],
          }
        : category,
    )
    const weakened = aggregateDeliveryGate(
      makeInput({
        highRiskPolicy: { ruleVersion: HIGH_RISK_VERSION, categories: weakenedCategories },
        evaluation: makeFailEvaluation(
          makeFinding({ code: 'evaluated_vertex_coordinate_non_finite' }),
        ),
      }),
    )
    expect(weakened.status).toBe('blocked')
    expect(weakened.clean).toBe(false)
    expect(weakened.reasons).toContain('high-risk-policy-unapproved')
    expect(weakened.reasons).toContain('high-risk-unaccepted')
    expect(weakened.findings[0]).toMatchObject({
      risk: 'high_risk',
      applicable: true,
      categoryId: 'non-finite-coordinates',
      accepted: false,
      blocked: true,
    })

    const throwingPolicy = {
      ruleVersion: HIGH_RISK_VERSION,
      get categories(): never {
        throw new Error('policy read must fail closed')
      },
    }
    const throwing = aggregateDeliveryGate(makeInput({ highRiskPolicy: throwingPolicy }))
    expect(throwing.status).toBe('blocked')
    expect(throwing.clean).toBe(false)
    expect(throwing.reasons).toContain('high-risk-policy-unapproved')
  })

  it('keeps approved high-risk classification, exemption verification and disclosure under a forged policy', () => {
    const finding = makeFinding({ code: 'non-finite-coordinates' })
    const evaluation = makeFailEvaluation(finding)
    const trust = decisionTrustFor([finding.findingId])
    const weakened = {
      ruleVersion: HIGH_RISK_VERSION,
      categories: APPROVED_HIGH_RISK_V1.categories.map((category) =>
        category.id === 'non-finite-coordinates'
          ? {
              ...category,
              requiresExplicitCommitment: true,
              applicability: 'watertight' as const,
            }
          : category,
      ),
    }
    const result = aggregateDeliveryGate(
      makeInput({
        evaluation,
        highRiskPolicy: weakened,
        decisions: {
          source: trust.decisions.source,
          now: NOW,
          verifiedReferences: trust.decisions.verifiedReferences,
        },
      }),
    )
    expect(result.status).toBe('blocked')
    expect(result.clean).toBe(false)
    expect(result.reasons).toContain('high-risk-policy-unapproved')
    expect(result.findings[0]).toMatchObject({
      risk: 'high_risk',
      categoryId: 'non-finite-coordinates',
      accepted: true,
      blocked: false,
      acceptance: { decisionId: 'decision-finding-1', verifiedBy: 'verified-reference' },
    })
    expect(result.findings[0]!.riskDisclosure).toContain('original-high-risk-finding-retained')
    expect(result.findings[0]!.riskDisclosure).toContain('decision-finding-1')
  })

  it('freezes the default approved policy so callers cannot weaken classification by mutation', () => {
    expect(Object.isFrozen(APPROVED_HIGH_RISK_V1)).toBe(true)
    expect(Object.isFrozen(APPROVED_HIGH_RISK_V1.categories)).toBe(true)
    for (const category of APPROVED_HIGH_RISK_V1.categories) {
      expect(Object.isFrozen(category)).toBe(true)
      expect(Object.isFrozen(category.codes)).toBe(true)
    }
    const original = JSON.parse(JSON.stringify(APPROVED_HIGH_RISK_V1))
    const mutable = APPROVED_HIGH_RISK_V1 as unknown as {
      ruleVersion: string
      categories: Array<{ codes: string[] }>
    }
    expect(() => {
      mutable.categories[0]!.codes.push('forged-code')
    }).toThrow()
    expect(() => {
      mutable.ruleVersion = 'forged-version'
    }).toThrow()
    expect(() => {
      mutable.categories.pop()
    }).toThrow()
    expect(APPROVED_HIGH_RISK_V1).toEqual(original)
    const result = aggregateDeliveryGate(makeInput())
    expect(result.status).toBe('released')
    expect(result.clean).toBe(true)
  })

  it('remains compatible with omitted or explicitly approved high-risk policy', () => {
    const omitted = aggregateDeliveryGate(makeInput())
    const explicit = aggregateDeliveryGate(makeInput({ highRiskPolicy: APPROVED_HIGH_RISK_V1 }))
    expect(omitted).toMatchObject({ status: 'released', clean: true, verdictState: 'pass' })
    expect(explicit).toEqual(omitted)
  })

  it('keeps delivery-gate modules readable without prettier-ignore or waiver comments', () => {
    const modules = readdirSync(TASKS_DIR)
      .filter((name) => name === 'delivery-gate.ts' || /^delivery-gate-.+\.ts$/.test(name))
      .sort()
    expect(modules.length).toBeGreaterThan(1)
    expect(modules).toContain('delivery-gate.ts')
    for (const name of modules) {
      const text = readFileSync(path.join(TASKS_DIR, name), 'utf8')
      expect(text, name).not.toContain('prettier-ignore')
      expect(text, name).not.toMatch(/eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck/)
      expect(text.split(/\r?\n/).length, name).toBeLessThanOrEqual(600)
    }
  })
})
