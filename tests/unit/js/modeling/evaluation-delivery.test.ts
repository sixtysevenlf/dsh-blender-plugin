import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  aggregateDeliveryGate,
  APPROVED_HIGH_RISK_V1,
  type DeliveryEvaluationRecord,
  type DeliveryGateInput,
  type DeliveryProjectionContext,
} from '../../../../src/modeling/tasks/delivery-gate.js'
import { buildDeliveryContext } from '../../../../src/modeling/tasks/delivery-provider.js'
import {
  convertVerifiedAssessment,
  evaluationDeliveryBlocker,
} from '../../../../src/modeling/tasks/evaluation-delivery.js'
import {
  EVALUATION_EVIDENCE_TYPE,
  EVALUATION_EVIDENCE_VERSION,
  evaluationEvidenceRef,
  type EvaluationEvidenceBinding,
  type EvaluationEvidenceBundle,
  type EvaluationEvidenceRole,
} from '../../../../src/modeling/tasks/evaluation-evidence.js'
import type { VerifiedAssessment } from '../../../../src/modeling/tasks/evaluation-refresh.js'
import {
  createHumanDecisionService,
  type HostTarget,
  type HumanDecisionService,
  type TrustedUserEventSource,
} from '../../../../src/modeling/tasks/human-decisions.js'
import type { EvidenceRecord } from '../../../../src/modeling/tasks/types.js'

const NOW = 1_800_000_000
const TASK_ID = 'task-1'
const SESSION_ID = 'root-session-1'
const RID_OBJ = '11111111-2222-4333-8444-555555555555'
const RID_MESH = '22222222-3333-4444-8555-666666666666'
const GEOMETRY = 'b'.repeat(64)
const HIGH_RISK_VERSION = 'high-risk-v1'
const SCOPE = 'delivery:' + TASK_ID
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const RULE_FIXTURE = JSON.parse(
  readFileSync(
    path.join(REPO_ROOT, 'tests', 'fixtures', 'modeling', 'evaluation-rules-v1.json'),
    'utf8',
  ),
) as { pack: { id: string; version: string } }

const services: HumanDecisionService[] = []

afterEach(() => {
  for (const service of services.splice(0)) service.dispose()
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

function sha256Text(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
}

function packToken(pack: { pack_id: string; version: string; digest: string }): string {
  return pack.pack_id + ':' + pack.version + ':' + pack.digest
}

const PACK = {
  pack_id: RULE_FIXTURE.pack.id,
  version: RULE_FIXTURE.pack.version,
  digest: sha256Text(canonicalJson(RULE_FIXTURE)),
}

function entriesFor(revision = 1) {
  return [
    { id: RID_OBJ, kind: 'object' as const, revision, generation: 0 },
    { id: RID_MESH, kind: 'mesh' as const, revision, generation: 0 },
  ]
}

function extractors() {
  return [{ extractor_id: 'observe-evaluated', version: '4.6' }]
}

function finishBundle(
  role: EvaluationEvidenceRole,
  id: string,
  payload: Record<string, unknown>,
  bindingFor: (digest: string) => EvaluationEvidenceBinding,
  acceptanceVersion = 1,
): EvaluationEvidenceBundle {
  const payload_json = canonicalJson(payload)
  const digest = sha256Text(payload_json)
  const binding = bindingFor(digest)
  const record: EvidenceRecord = {
    id,
    kind: role === 'observation' ? 'observation' : 'receipt',
    ref: evaluationEvidenceRef(role, digest),
    digest,
    resources: binding.revisions.entries.map((entry) => ({
      resourceId: entry.id,
      kind: entry.kind,
      revision: entry.revision,
      generation: entry.generation,
    })),
    ruleVersion: packToken(binding.rule_version),
    acceptanceVersion,
    coverage: binding.coverage,
  }
  return {
    type: EVALUATION_EVIDENCE_TYPE,
    version: EVALUATION_EVIDENCE_VERSION,
    role,
    digest,
    payload_json,
    record,
    binding,
  }
}

function geometryBundle(
  id = 'eval-task-1-geometry',
  acceptanceVersion = 1,
  revision = 1,
  content = GEOMETRY,
): EvaluationEvidenceBundle {
  const entries = entriesFor(revision)
  const payload = {
    observation_id: id,
    target: { id: RID_OBJ, kind: 'object', revision, generation: 0 },
    view: 'evaluated',
    revisions: { entries },
    digest: content,
    extractor: extractors()[0],
    coverage: { status: 'complete', covered: ['geometry'], gaps: [] },
    data: { counts: { vertices: 8, faces: 6, boundary_edges: 0 }, empty: false },
  }
  return finishBundle(
    'observation',
    id,
    payload,
    () => ({
      rule_version: PACK,
      revisions: { entries },
      extractor_versions: extractors(),
      coverage: 'complete',
      geometry_sha256: null,
      verdict_digest: null,
    }),
    acceptanceVersion,
  )
}

interface VerdictSpec {
  state: 'pass' | 'fail' | 'degraded'
  coverage: {
    status: 'complete' | 'partial' | 'unavailable'
    covered: string[]
    gaps: Array<{ domain: string; reason: string; detail: string }>
  }
  results: Array<Record<string, unknown>>
  findings: Array<Record<string, unknown>>
  requiredRules: string[]
  requiredCoverage: string[]
}

function completeCoverage() {
  return {
    status: 'complete' as const,
    covered: ['evaluated-topology', 'evaluated-shading'],
    gaps: [],
  }
}

function passSpec(): VerdictSpec {
  const coverage = completeCoverage()
  return {
    state: 'pass',
    coverage,
    results: [
      { rule_id: 'evaluated-view-required', outcome: 'pass', coverage, findings: [] },
      { rule_id: 'coverage-required', outcome: 'pass', coverage, findings: [] },
    ],
    findings: [],
    requiredRules: ['evaluated-view-required', 'coverage-required'],
    requiredCoverage: ['evaluated-topology', 'evaluated-shading'],
  }
}

function degradedSpec(): VerdictSpec {
  const covered = ['evaluated-topology']
  const partial = {
    status: 'partial' as const,
    covered,
    gaps: [
      { domain: 'budget', reason: 'budget-requirement-missing', detail: '' },
      { domain: 'self-intersection', reason: 'not-implemented', detail: '' },
    ],
  }
  const complete = { status: 'complete' as const, covered, gaps: [] }
  return {
    state: 'degraded',
    coverage: partial,
    results: [
      { rule_id: 'evaluated-view-required', outcome: 'pass', coverage: complete, findings: [] },
      { rule_id: 'budget-rule', outcome: 'degraded', coverage: partial, findings: [] },
    ],
    findings: [],
    requiredRules: ['evaluated-view-required', 'budget-rule'],
    requiredCoverage: ['evaluated-topology'],
  }
}

function highRiskFinding() {
  return {
    finding_id: 'finding-1',
    rule_id: 'evaluated-view-required',
    code: 'non-finite-coordinates',
    message: '求值顶点包含非有限坐标',
    locator: { kind: 'vertex', data: { index: 3, axis: 'x' } },
  }
}

function failSpec(): VerdictSpec {
  const coverage = completeCoverage()
  const finding = highRiskFinding()
  return {
    state: 'fail',
    coverage,
    results: [
      { rule_id: 'evaluated-view-required', outcome: 'fail', coverage, findings: [finding] },
      { rule_id: 'coverage-required', outcome: 'pass', coverage, findings: [] },
    ],
    findings: [finding],
    requiredRules: ['evaluated-view-required', 'coverage-required'],
    requiredCoverage: ['evaluated-topology', 'evaluated-shading'],
  }
}

function verdictBundle(
  spec: VerdictSpec,
  id = 'eval-task-1-verdict',
  acceptanceVersion = 1,
  revision = 1,
): EvaluationEvidenceBundle {
  const entries = entriesFor(revision)
  const payload = {
    state: spec.state,
    rule_version: PACK,
    extractor_versions: extractors(),
    revisions: { entries },
    coverage: spec.coverage,
    results: spec.results,
    findings: spec.findings,
    evidence: [],
    required_rules: spec.requiredRules,
    required_coverage: spec.requiredCoverage,
  }
  return finishBundle(
    'verdict',
    id,
    payload,
    (digest) => ({
      rule_version: PACK,
      revisions: { entries },
      extractor_versions: extractors(),
      coverage: spec.coverage.status,
      geometry_sha256: null,
      verdict_digest: digest,
    }),
    acceptanceVersion,
  )
}

function proofFor(
  spec: VerdictSpec,
  delivery: VerifiedAssessment['delivery'] = spec.state === 'pass' ? 'released' : 'blocked',
  revision = 1,
  acceptanceVersion = 1,
): VerifiedAssessment {
  return {
    geometry: geometryBundle('eval-task-1-geometry', acceptanceVersion, revision),
    verdict: verdictBundle(spec, 'eval-task-1-verdict', acceptanceVersion, revision),
    state: spec.state,
    delivery,
  }
}

function ledgerFor(record: DeliveryEvaluationRecord, overrides: Record<string, unknown> = {}) {
  return {
    id: record.evidenceId,
    digest: record.digest,
    resources: record.resources,
    ruleVersion: record.ruleVersion,
    acceptanceVersion: record.acceptanceVersion,
    coverage: record.coverage.status,
    fresh: true,
    staleReasons: [],
    ...overrides,
  }
}

function resourcesFor(revision = 1) {
  return {
    [RID_OBJ]: { resourceId: RID_OBJ, revision, kind: 'object' as const, generation: 0 },
    [RID_MESH]: { resourceId: RID_MESH, revision, kind: 'mesh' as const, generation: 0 },
  }
}

function gateInput(
  record: DeliveryEvaluationRecord | null,
  overrides: Partial<DeliveryGateInput> = {},
): DeliveryGateInput {
  const evaluations = record ? [record] : []
  return {
    task: {
      taskId: TASK_ID,
      sessionId: SESSION_ID,
      acceptanceVersion: 1,
      requirements: {
        requiresEvaluatedGeometry: true,
        requiresWatertightOrPrintable: false,
        requiresNonemptyDeliverable: true,
        scope: SCOPE,
      },
    },
    expectedRuleVersion: record?.ruleVersion,
    currentResources: resourcesFor(),
    evaluations,
    ledgerEvidence: record ? [ledgerFor(record)] : [],
    ...overrides,
  }
}

function convert(proof: VerifiedAssessment, extra: Record<string, unknown> = {}) {
  return convertVerifiedAssessment(proof, { taskId: TASK_ID, ...extra })
}

interface IsolatedTestSource extends TrustedUserEventSource {
  readonly testOnly: true
  emit(event: unknown): void
}

function makeSource(target: HostTarget = 'web'): IsolatedTestSource {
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

function decisionEvent(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'human-decision',
    decision_id: 'decision-finding-1',
    origin_event: 'user-event-finding-1',
    outcome: 'accepted',
    user_id: 'user-1',
    session_id: SESSION_ID,
    task_id: TASK_ID,
    finding_id: 'finding-1',
    geometry_sha256: GEOMETRY,
    rule_version: HIGH_RISK_VERSION,
    scope: SCOPE,
    expires_at: NOW + 3600,
    ...overrides,
  }
}

function decisionBinding(overrides: Record<string, unknown> = {}) {
  return {
    user_id: 'user-1',
    session_id: SESSION_ID,
    task_id: TASK_ID,
    finding_id: 'finding-1',
    geometry_sha256: GEOMETRY,
    rule_version: HIGH_RISK_VERSION,
    scope: SCOPE,
    ...overrides,
  }
}

describe('evaluation delivery bridge', () => {
  it('maps a complete verified verdict into a gate record that releases only with complete evidence', () => {
    const proof = proofFor(passSpec(), 'released')
    const { record, reasons } = convert(proof)
    expect(reasons).toEqual([])
    expect(record).not.toBeNull()
    if (!record) return
    expect(record).toMatchObject({
      evidenceId: 'eval-task-1-verdict',
      taskId: TASK_ID,
      acceptanceVersion: 1,
      ruleVersion: packToken(PACK),
      highRiskRuleVersion: APPROVED_HIGH_RISK_V1.ruleVersion,
      geometrySha256: GEOMETRY,
      verdict: 'pass',
      requiredRules: ['coverage-required', 'evaluated-view-required'],
      requiredCoverage: ['evaluated-shading', 'evaluated-topology'],
    })
    expect(record.resources).toHaveLength(2)
    expect(record.results.map((item) => item.ruleId)).toEqual([
      'evaluated-view-required',
      'coverage-required',
    ])
    const gate = aggregateDeliveryGate(gateInput(record))
    expect(gate).toMatchObject({ status: 'released', clean: true, verdictState: 'pass' })
    expect(gate.reasons).toEqual([])
    expect(gate.findings).toEqual([])
    expect(gate.evidence.usedIds).toEqual(['eval-task-1-verdict'])
    expect(gate.evidence.staleIds).toEqual([])
  })

  it('keeps degraded coverage gaps and fail findings traceable while blocking', () => {
    const degraded = convert(proofFor(degradedSpec(), 'blocked'))
    expect(degraded.reasons).toEqual([])
    expect(degraded.record).not.toBeNull()
    if (!degraded.record) return
    expect(degraded.record.coverage).toMatchObject({
      status: 'partial',
      covered: ['evaluated-topology'],
    })
    const degradedGate = aggregateDeliveryGate(gateInput(degraded.record))
    expect(degradedGate.status).toBe('blocked')
    expect(degradedGate.clean).toBe(false)
    expect(degradedGate.verdictState).toBe('degraded')
    expect(degradedGate.reasons).toContain('coverage-incomplete')
    expect(degradedGate.reasons).toContain('coverage-degraded')
    expect(degradedGate.coverageGaps.map((gap) => gap.domain + ':' + gap.reason)).toEqual([
      'budget:budget-requirement-missing',
      'self-intersection:not-implemented',
    ])

    const failed = convert(proofFor(failSpec(), 'blocked'))
    expect(failed.record).not.toBeNull()
    if (!failed.record) return
    const failGate = aggregateDeliveryGate(gateInput(failed.record))
    expect(failGate.status).toBe('blocked')
    expect(failGate.clean).toBe(false)
    expect(failGate.verdictState).toBe('fail')
    expect(failGate.findings).toHaveLength(1)
    expect(failGate.findings[0]).toMatchObject({
      findingId: 'finding-1',
      code: 'non-finite-coordinates',
      risk: 'high_risk',
      accepted: false,
      blocked: true,
    })
    expect(failGate.findings[0]!.riskDisclosure).toContain('original-high-risk-finding-retained')
    expect(failGate.reasons).toContain('high-risk-unaccepted')
  })

  it('fails closed when geometry digest, results, required rules or payload are missing', () => {
    const baseProof = proofFor(passSpec(), 'released')
    const missingGeometry = structuredClone(baseProof)
    const geometryPayload = JSON.parse(missingGeometry.geometry.payload_json) as Record<
      string,
      unknown
    >
    delete geometryPayload.digest
    missingGeometry.geometry = {
      ...missingGeometry.geometry,
      payload_json: JSON.stringify(geometryPayload),
    }
    expect(convert(missingGeometry)).toEqual({
      record: null,
      reasons: ['evaluation-source-missing'],
    })

    for (const mutate of [
      (payload: Record<string, unknown>) => {
        payload.results = []
      },
      (payload: Record<string, unknown>) => {
        payload.required_rules = []
      },
      (payload: Record<string, unknown>) => {
        payload.findings = [{ finding_id: 'broken' }]
      },
    ]) {
      const proof = structuredClone(baseProof)
      const payload = JSON.parse(proof.verdict.payload_json) as Record<string, unknown>
      mutate(payload)
      proof.verdict = { ...proof.verdict, payload_json: JSON.stringify(payload) }
      const outcome = convert(proof)
      expect(outcome.record).toBeNull()
      expect(outcome.reasons).toEqual(['evaluation-invalid'])
    }

    const malformed = structuredClone(baseProof)
    malformed.verdict = { ...malformed.verdict, payload_json: '{not-json' }
    expect(convert(malformed)).toEqual({ record: null, reasons: ['evaluation-source-missing'] })

    const emptyGate = aggregateDeliveryGate(gateInput(null))
    expect(emptyGate.status).toBe('blocked')
    expect(emptyGate.clean).toBe(false)
    expect(emptyGate.verdictState).toBe('unavailable')
    expect(emptyGate.reasons).toEqual(
      expect.arrayContaining(['delivery-context-missing', 'delivery-evidence-missing']),
    )
  })

  it.each(['source', 'invalid', 'exception'] as const)(
    'blocks a mixed delivery when one assessment loses its %s proof',
    (kind) => {
      const good = proofFor(passSpec(), 'released')
      const bad = structuredClone(good)
      if (kind === 'source') bad.geometry = { ...bad.geometry, payload_json: '{}' }
      if (kind === 'invalid') bad.verdict = { ...bad.verdict, payload_json: '{}' }
      if (kind === 'exception') {
        Object.defineProperty(bad, 'geometry', {
          get() {
            throw new Error('unavailable evidence')
          },
        })
      }
      const context = buildDeliveryContext({
        entries: [
          { taskId: TASK_ID, proof: good },
          { taskId: TASK_ID, proof: bad },
        ],
        currentResources: resourcesFor(),
      })
      const records = context?.evaluationsByTask?.[TASK_ID] ?? []
      expect(records).toHaveLength(1)
      const gate = aggregateDeliveryGate(
        gateInput(records[0], {
          evaluations: records,
          evaluationBlockers: context?.evaluationBlockersByTask?.[TASK_ID],
        }),
      )
      expect(gate).toMatchObject({ status: 'blocked', clean: false })
      expect(gate.reasons).toContain(
        kind === 'invalid' ? 'evaluation-invalid' : 'evaluation-source-missing',
      )
    },
  )

  it('does not let a blocked or deferred assessment become clean even if its payload looks complete', () => {
    const blocked = proofFor(passSpec(), 'blocked')
    expect(evaluationDeliveryBlocker(blocked)).toBe('evaluation-delivery-blocked')
    expect(evaluationDeliveryBlocker(proofFor(passSpec(), 'deferred'))).toBe(
      'evaluation-delivery-deferred',
    )
    expect(evaluationDeliveryBlocker(proofFor(passSpec(), 'released'))).toBeNull()
    const context = buildDeliveryContext({
      entries: [{ taskId: TASK_ID, proof: blocked }],
      currentResources: resourcesFor(),
    })
    expect(context).toBeDefined()
    if (!context) return
    expect(context.evaluationBlockersByTask).toEqual({
      [TASK_ID]: ['evaluation-delivery-blocked'],
    })
    const record = context.evaluationsByTask?.[TASK_ID]?.[0] ?? null
    expect(record).not.toBeNull()
    const gate = aggregateDeliveryGate(
      gateInput(record, { evaluationBlockers: context.evaluationBlockersByTask?.[TASK_ID] }),
    )
    expect(gate.status).toBe('blocked')
    expect(gate.clean).toBe(false)
    expect(gate.verdictState).toBe('degraded')
    expect(gate.reasons).toContain('evaluation-delivery-blocked')
  })

  it('rejects old acceptance version, wrong task, stale resources and rule mismatch', () => {
    const record = convert(proofFor(passSpec(), 'released')).record
    expect(record).not.toBeNull()
    if (!record) return
    const oldVersion = aggregateDeliveryGate(
      gateInput(record, {
        task: { ...gateInput(record).task, acceptanceVersion: 2 },
      }),
    )
    expect(oldVersion.status).toBe('blocked')
    expect(oldVersion.reasons).toContain('acceptance-version-mismatch')

    const wrongTask = aggregateDeliveryGate(
      gateInput(record, { task: { ...gateInput(record).task, taskId: 'task-other' } }),
    )
    expect(wrongTask.status).toBe('blocked')
    expect(wrongTask.reasons).toContain('task-mismatch')

    const wrongRule = aggregateDeliveryGate(
      gateInput(record, { expectedRuleVersion: 'rules:v2:deadbeef' }),
    )
    expect(wrongRule.status).toBe('blocked')
    expect(wrongRule.reasons).toContain('rule-version-mismatch')

    const movedResource = aggregateDeliveryGate(
      gateInput(record, { currentResources: resourcesFor(2) }),
    )
    expect(movedResource.status).toBe('blocked')
    expect(movedResource.reasons).toContain('resource-revision-mismatch')

    const staleLedger = aggregateDeliveryGate(
      gateInput(record, {
        ledgerEvidence: [
          ledgerFor(record, { fresh: false, staleReasons: ['resource-revision', 'rule-version'] }),
        ],
      }),
    )
    expect(staleLedger.status).toBe('blocked')
    expect(staleLedger.clean).toBe(false)
    expect(staleLedger.reasons).toEqual(
      expect.arrayContaining(['evidence-stale', 'resource-revision', 'rule-version']),
    )
    expect(staleLedger.evidence.staleIds).toEqual(['eval-task-1-verdict'])
  })

  it('accepts a high-risk finding only with a verified user decision and keeps disclosure', () => {
    const record = convert(proofFor(failSpec(), 'released')).record
    expect(record).not.toBeNull()
    if (!record) return
    const source = makeSource('web')
    const service = createHumanDecisionService({ source, now: () => NOW })
    services.push(service)
    source.emit(decisionEvent())
    const verified = service.verifyReference({
      decision_id: 'decision-finding-1',
      observation: decisionBinding(),
      now: NOW,
    })
    expect(verified.ok).toBe(true)
    if (!verified.ok) return
    const accepted = aggregateDeliveryGate(
      gateInput(record, {
        decisions: {
          source: { status: 'available', target: 'web', reason: 'verified-host-source' },
          now: NOW,
          verifiedReferences: [verified.verified],
        },
      }),
    )
    expect(accepted.status).toBe('released')
    expect(accepted.clean).toBe(false)
    expect(accepted.verdictState).toBe('fail')
    expect(accepted.reasons).toContain('high-risk-accepted')
    expect(accepted.findings[0]).toMatchObject({
      findingId: 'finding-1',
      risk: 'high_risk',
      accepted: true,
      blocked: false,
    })
    expect(accepted.findings[0]!.acceptance).toMatchObject({
      decisionId: 'decision-finding-1',
      userId: 'user-1',
      geometrySha256: GEOMETRY,
      ruleVersion: HIGH_RISK_VERSION,
      verifiedBy: 'verified-reference',
    })
    expect(accepted.findings[0]!.riskDisclosure).toContain(
      'high-risk accepted by verified decision decision-finding-1',
    )

    const forged = aggregateDeliveryGate(
      gateInput(record, {
        decisions: {
          source: { status: 'available', target: 'web', reason: 'verified-host-source' },
          now: NOW,
          verifiedReferences: [{ reference: decisionEvent() }],
        },
      }),
    )
    expect(forged.status).toBe('blocked')
    expect(forged.reasons).toContain('decision-untrusted')
    expect(forged.reasons).toContain('high-risk-unaccepted')
    expect(forged.findings[0]!.accepted).toBe(false)

    const expired = aggregateDeliveryGate(
      gateInput(record, {
        decisions: {
          source: { status: 'available', target: 'web', reason: 'verified-host-source' },
          now: NOW + 7200,
          verifiedReferences: [verified.verified],
        },
      }),
    )
    expect(expired.status).toBe('blocked')
    expect(expired.reasons).toContain('decision-expired')

    const mismatched = aggregateDeliveryGate(
      gateInput(record, {
        decisions: {
          source: { status: 'available', target: 'web', reason: 'verified-host-source' },
          now: NOW,
          verifiedReferences: [verified.verified],
        },
        task: {
          ...gateInput(record).task,
          requirements: { ...gateInput(record).task.requirements, scope: 'delivery:other' },
        },
      }),
    )
    expect(mismatched.status).toBe('blocked')
    expect(mismatched.reasons).toContain('decision-binding-mismatch')
  })

  it('keeps geometry observation distinct from a final quality pass', () => {
    const degraded = proofFor(degradedSpec(), 'blocked')
    const { record } = convert(degraded)
    expect(record).not.toBeNull()
    if (!record) return
    expect(record.verdict).toBe('degraded')
    const gate = aggregateDeliveryGate(gateInput(record))
    expect(gate.status).not.toBe('released')
    expect(gate.clean).toBe(false)
    expect(gate.verdictState).toBe('degraded')
    expect(buildDeliveryContext({ entries: [], currentResources: resourcesFor() })).toBeUndefined()
    const context: DeliveryProjectionContext | undefined = buildDeliveryContext({
      entries: [{ taskId: TASK_ID, proof: proofFor(passSpec(), 'released') }],
    })
    expect(context?.expectedRuleVersion).toBe(packToken(PACK))
    expect(context?.currentResources).toEqual({})
    expect(context?.evaluationsByTask?.[TASK_ID]).toHaveLength(1)
  })
})
