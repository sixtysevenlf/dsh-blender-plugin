import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  EVALUATION_EVIDENCE_TYPE,
  EVALUATION_EVIDENCE_VERSION,
  EvaluationEvidenceError,
  evaluationEvidenceRef,
  type EvaluationEvidenceBinding,
  type EvaluationEvidenceBundle,
  type EvaluationEvidenceRole,
  type EvaluationRevisionSource,
} from '../../../../src/modeling/tasks/evaluation-evidence.js'
import {
  createEvaluationProviderResolver,
  type EvaluationProviderResolver,
} from '../../../../src/modeling/tasks/evaluation-provider-resolver.js'
import type {
  EvidenceRecord,
  ResourceKind,
  ResourceStamp,
} from '../../../../src/modeling/tasks/types.js'

const RID_OBJ = '00000000-0000-4000-8000-000000000001'
const RID_MESH = '00000000-0000-4000-8000-000000000002'
const PACK = { pack_id: 'evaluation-rules', version: 'v1', digest: 'b'.repeat(64) }
const PACK2 = { pack_id: 'evaluation-rules', version: 'v2', digest: 'e'.repeat(64) }
const WEB_A = { profile: 'web', sessionId: 'root-a', rootId: 'root-a' } as const
const WEB_B = { profile: 'web', sessionId: 'root-b', rootId: 'root-b' } as const
const WEB_OTHER_SESSION = { profile: 'web', sessionId: 'root-b', rootId: 'root-a' } as const
const DESKTOP_A = { profile: 'desktop', sessionId: 'root-a', rootId: 'root-a' } as const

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

function entriesFor(revision: number) {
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

function makeObservationBundle(
  id: string,
  revision = 1,
  pack = PACK,
  coverage: 'complete' | 'partial' | 'unavailable' = 'complete',
): EvaluationEvidenceBundle {
  const entries = entriesFor(revision)
  const payload = {
    observation_id: 'obs-' + revision,
    target: { id: RID_OBJ, kind: 'object', revision, generation: 0 },
    view: 'evaluated',
    revisions: { entries },
    digest: 'd'.repeat(64),
    extractor: extractors()[0],
    coverage: { status: coverage, covered: ['geometry'], gaps: [] },
    data: { counts: { vertices: 8, faces: 6, boundary_edges: 0 }, empty: false },
  }
  return finishBundle('observation', id, payload, () => ({
    rule_version: pack,
    revisions: { entries },
    extractor_versions: extractors(),
    coverage,
    geometry_sha256: null,
    verdict_digest: null,
  }))
}

function makeVerdictBundle(
  id: string,
  revision = 1,
  pack = PACK,
  state = 'pass',
): EvaluationEvidenceBundle {
  const entries = entriesFor(revision)
  const payload = {
    state,
    rule_version: pack,
    extractor_versions: extractors(),
    revisions: { entries },
    coverage: { status: 'complete', covered: ['geometry'], gaps: [] },
    results: [],
    findings: [],
    evidence: [],
    required_rules: ['topology.manifold'],
    required_coverage: ['geometry'],
  }
  return finishBundle('verdict', id, payload, (digest) => ({
    rule_version: pack,
    revisions: { entries },
    extractor_versions: extractors(),
    coverage: 'complete',
    geometry_sha256: null,
    verdict_digest: digest,
  }))
}

interface SourceFixture {
  source: EvaluationRevisionSource
  resources: Map<string, ResourceStamp>
  rules: Map<string, string>
  setRevision(revision: number): void
  setRule(taskId: string, kind: string, token: string): void
}

function createSource(revision = 1): SourceFixture {
  const resources = new Map<string, ResourceStamp>([
    [
      RID_OBJ,
      {
        resourceId: RID_OBJ,
        revision,
        kind: 'object' as ResourceKind,
        generation: 0,
      },
    ],
    [
      RID_MESH,
      {
        resourceId: RID_MESH,
        revision,
        kind: 'mesh' as ResourceKind,
        generation: 0,
      },
    ],
  ])
  const rules = new Map<string, string>()
  const source: EvaluationRevisionSource = {
    currentResource: (resourceId) => {
      const found = resources.get(resourceId)
      return found ? { ...found } : undefined
    },
    currentRuleVersion: (taskId, kind) => rules.get(taskId + ':' + kind),
  }
  return {
    source,
    resources,
    rules,
    setRevision(next: number) {
      resources.set(RID_OBJ, {
        resourceId: RID_OBJ,
        revision: next,
        kind: 'object',
        generation: 0,
      })
      resources.set(RID_MESH, {
        resourceId: RID_MESH,
        revision: next,
        kind: 'mesh',
        generation: 0,
      })
    },
    setRule(taskId, kind, token) {
      rules.set(taskId + ':' + kind, token)
    },
  }
}

function expectEvidenceError(run: () => unknown, code: string): void {
  let caught: unknown
  try {
    run()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(EvaluationEvidenceError)
  expect((caught as EvaluationEvidenceError).code).toBe(code)
}

describe('evaluation provider resolver', () => {
  it('dispatches recorded evidence by trusted scope and never creates empty archives', () => {
    const fixture = createSource(1)
    fixture.setRule('task-a', 'observation', packToken(PACK))
    fixture.setRule('task-a', 'receipt', packToken(PACK))
    const queried: unknown[] = []
    const resolver: EvaluationProviderResolver = createEvaluationProviderResolver((scope) => {
      queried.push(scope)
      return fixture.source
    })

    expect(resolver.providerFor(WEB_A)).toBeUndefined()
    expect(queried).toEqual([])

    const obs1 = makeObservationBundle('ev-shared', 1)
    const recorded = resolver.recordExecution(WEB_A, 'task-a', obs1)
    expect(recorded).toMatchObject({
      taskId: 'task-a',
      scope: WEB_A,
      role: 'observation',
      digest: obs1.digest,
      record: obs1.record,
    })
    expect(recorded.binding).toEqual(obs1.binding)
    expect(queried).toEqual([WEB_A])

    const provider = resolver.providerFor(WEB_A)
    expect(provider).toBeDefined()
    expect(provider?.resolveEvidence('task-a', 'ev-shared')).toEqual(obs1.record)
    expect(provider?.resolveEvidence('task-a', 'missing')).toBeUndefined()
    expect(provider?.currentResource(RID_OBJ)).toEqual({
      resourceId: RID_OBJ,
      revision: 1,
      kind: 'object',
      generation: 0,
    })
    expect(provider?.currentRuleVersion('task-a', 'observation')).toBe(packToken(PACK))
    expect(provider?.currentRuleVersion('task-a', 'receipt')).toBe(packToken(PACK))

    expect(resolver.providerFor(WEB_B)).toBeUndefined()
    expect(resolver.providerFor(WEB_OTHER_SESSION)).toBeUndefined()
    expect(resolver.providerFor(DESKTOP_A)).toBeUndefined()

    const obs2 = makeObservationBundle('ev-shared', 2)
    resolver.recordExecution(WEB_B, 'task-a', obs2)
    expect(resolver.providerFor(WEB_A)?.resolveEvidence('task-a', 'ev-shared')).toEqual(obs1.record)
    expect(resolver.providerFor(WEB_B)?.resolveEvidence('task-a', 'ev-shared')).toEqual(obs2.record)

    const obsDesktop = makeObservationBundle('ev-shared', 3)
    resolver.recordExecution(DESKTOP_A, 'task-a', obsDesktop)
    expect(resolver.providerFor(DESKTOP_A)?.resolveEvidence('task-a', 'ev-shared')).toEqual(
      obsDesktop.record,
    )
    expect(resolver.providerFor(WEB_A)?.resolveEvidence('task-a', 'ev-shared')).toEqual(obs1.record)

    expectEvidenceError(() => resolver.recordExecution(WEB_A, 'task-a', obs2), 'duplicate-evidence')
    expect(resolver.providerFor(WEB_A)?.resolveEvidence('task-a', 'ev-shared')).toEqual(obs1.record)
  })

  it('re-queries sourceFor and fails closed when the source changes, disappears or throws', () => {
    const first = createSource(1)
    first.setRule('task-a', 'observation', packToken(PACK))
    first.setRule('task-a', 'receipt', packToken(PACK))
    const second = createSource(3)
    second.setRule('task-a', 'observation', packToken(PACK2))
    second.setRule('task-a', 'receipt', packToken(PACK2))
    let current: EvaluationRevisionSource | undefined = first.source
    let throwSource = false
    const resolver = createEvaluationProviderResolver(() => {
      if (throwSource) throw new Error('source down')
      return current
    })
    const obs = makeObservationBundle('ev-obs-1', 1)
    resolver.recordExecution(WEB_A, 'task-a', obs)
    const held = resolver.providerFor(WEB_A)
    expect(held?.currentResource(RID_OBJ)?.revision).toBe(1)

    first.setRevision(2)
    expect(held?.currentResource(RID_OBJ)?.revision).toBe(2)
    expect(held?.currentResource(RID_MESH)?.revision).toBe(2)

    current = second.source
    expect(resolver.providerFor(WEB_A)?.currentResource(RID_OBJ)?.revision).toBe(3)
    expect(held?.currentResource(RID_OBJ)?.revision).toBe(3)
    expect(held?.currentRuleVersion('task-a', 'observation')).toBe(packToken(PACK2))
    expect(held?.resolveEvidence('task-a', 'ev-obs-1')).toEqual(obs.record)

    current = undefined
    expect(resolver.providerFor(WEB_A)).toBeUndefined()
    expect(held?.resolveEvidence('task-a', 'ev-obs-1')).toBeUndefined()
    expect(held?.currentResource(RID_OBJ)).toBeUndefined()
    expect(held?.currentRuleVersion('task-a', 'observation')).toBeUndefined()
    expect(
      held?.isEquivalent?.(
        { resourceId: RID_OBJ, revision: 1, kind: 'object', generation: 0 },
        { resourceId: RID_OBJ, revision: 3, kind: 'object', generation: 0 },
      ),
    ).toBe(false)

    current = { currentResource: () => undefined } as unknown as EvaluationRevisionSource
    expect(resolver.providerFor(WEB_A)).toBeUndefined()
    expect(held?.currentResource(RID_OBJ)).toBeUndefined()

    current = second.source
    expect(resolver.providerFor(WEB_A)?.currentResource(RID_OBJ)?.revision).toBe(3)
    throwSource = true
    expect(resolver.providerFor(WEB_A)).toBeUndefined()
    expect(held?.currentResource(RID_OBJ)).toBeUndefined()
    throwSource = false
    expect(resolver.providerFor(WEB_A)?.currentResource(RID_OBJ)?.revision).toBe(3)
  })

  it('forwards equivalence checks from the current source', () => {
    let allow = true
    const base = createSource(1)
    base.setRule('task-a', 'observation', packToken(PACK))
    const source: EvaluationRevisionSource = {
      ...base.source,
      isEquivalent: (observed, current) =>
        allow && observed.revision === 1 && current.revision === 2,
    }
    const resolver = createEvaluationProviderResolver(() => source)
    resolver.recordExecution(WEB_A, 'task-a', makeObservationBundle('ev-obs-1', 1))
    const provider = resolver.providerFor(WEB_A)
    const observed = {
      resourceId: RID_OBJ,
      revision: 1,
      kind: 'object' as const,
      generation: 0,
    }
    const live = { resourceId: RID_OBJ, revision: 2, kind: 'object' as const, generation: 0 }
    expect(provider?.isEquivalent?.(observed, live)).toBe(true)
    allow = false
    expect(provider?.isEquivalent?.(observed, live)).toBe(false)
  })

  it('rejects missing sources and malformed bundles without leaving an empty archive', () => {
    const fixture = createSource(1)
    fixture.setRule('task-a', 'observation', packToken(PACK))
    let current: EvaluationRevisionSource | undefined
    const resolver = createEvaluationProviderResolver(() => current)
    const obs = makeObservationBundle('ev-obs-1', 1)

    expectEvidenceError(() => resolver.recordExecution(WEB_A, 'task-a', obs), 'invalid-source')
    expect(resolver.providerFor(WEB_A)).toBeUndefined()

    current = fixture.source
    expect(resolver.providerFor(WEB_A)).toBeUndefined()

    const tampered = { ...obs, digest: '0'.repeat(64) }
    expectEvidenceError(
      () => resolver.recordExecution(WEB_A, 'task-a', tampered),
      'digest-mismatch',
    )
    expect(resolver.providerFor(WEB_A)).toBeUndefined()

    expectEvidenceError(
      () => resolver.recordExecution(WEB_A, 'task-a', { ...obs, override: { state: 'pass' } }),
      'unknown-field',
    )
    expect(resolver.providerFor(WEB_A)).toBeUndefined()

    const recorded = resolver.recordExecution(WEB_A, 'task-a', obs)
    expect(recorded.digest).toBe(obs.digest)
    expect(resolver.providerFor(WEB_A)?.resolveEvidence('task-a', 'ev-obs-1')).toEqual(obs.record)

    current = undefined
    expectEvidenceError(
      () => resolver.recordExecution(WEB_A, 'task-a', makeObservationBundle('ev-obs-2', 1)),
      'invalid-source',
    )
    expect(resolver.providerFor(WEB_A)).toBeUndefined()

    current = fixture.source
    expect(resolver.providerFor(WEB_A)?.resolveEvidence('task-a', 'ev-obs-2')).toBeUndefined()
    expect(resolver.providerFor(WEB_A)?.resolveEvidence('task-a', 'ev-obs-1')).toEqual(obs.record)
  })

  it('rejects invalid scopes and clear invalidates every scope and held provider', () => {
    const fixture = createSource(1)
    fixture.setRule('task-a', 'observation', packToken(PACK))
    let sourceCalls = 0
    const resolver = createEvaluationProviderResolver(() => {
      sourceCalls += 1
      return fixture.source
    })
    const obs = makeObservationBundle('ev-obs-1', 1)
    const badScopes = [
      { profile: 'headless', sessionId: 'root-a', rootId: 'root-a' },
      { profile: 'web', sessionId: '', rootId: 'root-a' },
      { profile: 'web', sessionId: 'unknown-session', rootId: 'root-a' },
      { profile: 'web', sessionId: 'root/a', rootId: 'root-a' },
      { profile: 'web', sessionId: 'root-a', rootId: 'root-a', extra: true },
      null,
    ]
    for (const bad of badScopes) {
      expect(resolver.providerFor(bad as never)).toBeUndefined()
      expect(() => resolver.recordExecution(bad as never, 'task-a', obs)).toThrow(
        EvaluationEvidenceError,
      )
    }
    expect(sourceCalls).toBe(0)

    resolver.recordExecution(WEB_A, 'task-a', obs)
    resolver.recordExecution(WEB_B, 'task-a', makeObservationBundle('ev-obs-1', 2))
    const heldA = resolver.providerFor(WEB_A)
    const heldB = resolver.providerFor(WEB_B)
    expect(heldA?.resolveEvidence('task-a', 'ev-obs-1')).toEqual(obs.record)
    expect(heldB?.resolveEvidence('task-a', 'ev-obs-1')).toBeDefined()

    const beforeClear = sourceCalls
    resolver.clear()
    expect(resolver.providerFor(WEB_A)).toBeUndefined()
    expect(resolver.providerFor(WEB_B)).toBeUndefined()
    expect(sourceCalls).toBe(beforeClear)
    expect(heldA?.resolveEvidence('task-a', 'ev-obs-1')).toBeUndefined()
    expect(heldA?.currentResource(RID_OBJ)).toBeUndefined()
    expect(heldA?.currentRuleVersion('task-a', 'observation')).toBeUndefined()
    expect(heldB?.resolveEvidence('task-a', 'ev-obs-1')).toBeUndefined()

    const again = resolver.recordExecution(WEB_A, 'task-a', obs)
    expect(again.taskId).toBe('task-a')
    expect(resolver.providerFor(WEB_A)?.resolveEvidence('task-a', 'ev-obs-1')).toEqual(obs.record)
    expect(heldA?.resolveEvidence('task-a', 'ev-obs-1')).toBeUndefined()
  })

  it('dispatches observation and verdict archives independently per root', () => {
    const fixture = createSource(1)
    fixture.setRule('task-a', 'observation', packToken(PACK))
    fixture.setRule('task-a', 'receipt', packToken(PACK))
    const resolver = createEvaluationProviderResolver(() => fixture.source)
    const obs = makeObservationBundle('ev-obs-1', 1)
    const verdict = makeVerdictBundle('ev-verdict-1', 1)
    expect(resolver.recordExecution(WEB_A, 'task-a', obs).role).toBe('observation')
    expect(resolver.recordExecution(WEB_A, 'task-a', verdict).role).toBe('verdict')
    expect(resolver.providerFor(WEB_A)?.resolveEvidence('task-a', 'ev-obs-1')).toEqual(obs.record)
    expect(resolver.providerFor(WEB_A)?.resolveEvidence('task-a', 'ev-verdict-1')).toEqual(
      verdict.record,
    )
    expect(resolver.providerFor(WEB_B)).toBeUndefined()
  })
})
