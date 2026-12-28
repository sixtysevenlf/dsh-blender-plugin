import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createEvidenceLedger } from '../../../../src/modeling/tasks/evidence.js'
import {
  EVALUATION_EVIDENCE_TYPE,
  EVALUATION_EVIDENCE_VERSION,
  EvaluationEvidenceError,
  createEvaluationEvidenceStore,
  evaluationEvidenceRef,
  parseEvaluationEvidenceBundle,
  type EvaluationEvidenceBinding,
  type EvaluationEvidenceBundle,
  type EvaluationEvidenceRole,
  type EvaluationRevisionSource,
} from '../../../../src/modeling/tasks/evaluation-evidence.js'
import { LedgerRejectionError, type LedgerCaller } from '../../../../src/modeling/tasks/service.js'
import { openLedgerStore, type LedgerStore } from '../../../../src/modeling/tasks/store.js'
import type {
  EvidenceCoverage,
  EvidenceRecord,
  ResourceKind,
  ResourceStamp,
} from '../../../../src/modeling/tasks/types.js'

const RID_OBJ = '00000000-0000-4000-8000-000000000001'
const RID_MESH = '00000000-0000-4000-8000-000000000002'
const PACK = { pack_id: 'evaluation-rules', version: 'v1', digest: 'b'.repeat(64) }
const PACK2 = { pack_id: 'evaluation-rules', version: 'v2', digest: 'e'.repeat(64) }
const GEOMETRY = 'c'.repeat(64)
const MAIN: LedgerCaller = { id: 'main-1', role: 'main' }
const SCOPE = { profile: 'web', sessionId: 'session-a', rootId: 'root-a' } as const

const roots: string[] = []
const stores: LedgerStore[] = []

afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.close()
    } catch {
      /* already closed */
    }
  }
  for (const dir of roots.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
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

function stamp(
  resourceId: string,
  revision: number,
  kind: ResourceKind = 'object',
  generation = 0,
): ResourceStamp {
  return { resourceId, revision, kind, generation }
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
  coverage: EvidenceCoverage = 'complete',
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

function makeExceptionsBundle(
  id: string,
  revision = 1,
  pack = PACK,
  verdictDigest = 'f'.repeat(64),
  geometry = GEOMETRY,
): EvaluationEvidenceBundle {
  const entries = entriesFor(revision)
  const locator = { kind: 'edge', data: { boundary_edges: 4 } }
  const finding = {
    finding_id: 'finding-open',
    rule_id: 'topology.manifold',
    code: 'evaluated-boundary-edges-present',
    message: 'open boundary kept for display',
    locator,
  }
  const declaration = {
    finding_id: 'finding-open',
    locator,
    reason: 'open display sheet',
    impact: 'not watertight; not for printing',
    stage: 'intermediate-review',
    revisions: { entries },
    rule_version: pack,
    geometry_sha256: geometry,
  }
  const payload = {
    verdict_state: 'fail',
    verdict_digest: verdictDigest,
    geometry_sha256: geometry,
    findings: [finding],
    exceptions: [
      { declaration, state: 'declared_pending', reason: 'pending_confirmation', finding },
    ],
  }
  return finishBundle('exceptions', id, payload, () => ({
    rule_version: pack,
    revisions: { entries },
    extractor_versions: extractors(),
    coverage: 'complete',
    geometry_sha256: geometry,
    verdict_digest: verdictDigest,
  }))
}

function createSource(initial?: { resources?: ResourceStamp[]; rules?: Record<string, string> }) {
  const resources = new Map<string, ResourceStamp>()
  const rules = new Map<string, string>()
  for (const item of initial?.resources ?? []) resources.set(item.resourceId, { ...item })
  for (const [key, value] of Object.entries(initial?.rules ?? {})) rules.set(key, value)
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
    setResource(value: ResourceStamp) {
      resources.set(value.resourceId, { ...value })
    },
    setRule(taskId: string, kind: string, token: string) {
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

function expectRejectedWithoutWrite(store: LedgerStore, run: () => unknown): void {
  const before = store.read()
  expect(run).toThrow(LedgerRejectionError)
  expect(store.read()).toEqual(before)
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

describe('evaluation evidence ledger bridge', () => {
  it('validates and records Python-format observation, verdict and exceptions evidence', () => {
    const store = createEvaluationEvidenceStore(SCOPE, createSource().source)
    const obs = makeObservationBundle('ev-obs-1')
    const verdict = makeVerdictBundle('ev-verdict-1')
    const exceptions = makeExceptionsBundle('ev-exceptions-1', 1, PACK, verdict.digest, GEOMETRY)
    const obsRecorded = store.recordExecution('task-1', obs)
    expect(obsRecorded.record).toEqual(obs.record)
    expect(obsRecorded.record).toMatchObject({
      id: 'ev-obs-1',
      kind: 'observation',
      ref: evaluationEvidenceRef('observation', obs.digest),
      digest: obs.digest,
      ruleVersion: packToken(PACK),
      acceptanceVersion: 1,
      coverage: 'complete',
    })
    expect(obsRecorded.record.resources).toEqual([
      { resourceId: RID_OBJ, kind: 'object', revision: 1, generation: 0 },
      { resourceId: RID_MESH, kind: 'mesh', revision: 1, generation: 0 },
    ])
    expect(store.recordExecution('task-1', verdict).record.kind).toBe('receipt')
    expect(store.recordExecution('task-1', exceptions).record.kind).toBe('receipt')
    expect(store.provider.resolveEvidence('task-1', 'ev-obs-1')).toEqual(obs.record)
    expect(store.provider.resolveEvidence('task-1', 'ev-verdict-1')).toEqual(verdict.record)
    expect(store.provider.resolveEvidence('task-1', 'ev-exceptions-1')).toEqual(exceptions.record)
    expect(store.recorded('task-1', 'ev-exceptions-1')).toMatchObject({
      role: 'exceptions',
      digest: exceptions.digest,
    })
    expect(parseEvaluationEvidenceBundle(obs)).toEqual(obs)
    const resolved = store.provider.resolveEvidence('task-1', 'ev-obs-1')
    if (!resolved) throw Error('missing resolved evidence')
    resolved.resources[0].revision = 99
    expect(store.provider.resolveEvidence('task-1', 'ev-obs-1')?.resources[0].revision).toBe(1)
  })

  it('rejects tampered bundles, unknown override fields and duplicate replacement', () => {
    const store = createEvaluationEvidenceStore(SCOPE, createSource().source)
    const obs = makeObservationBundle('ev-obs-1')
    const verdict = makeVerdictBundle('ev-verdict-1')
    const mutated = (base: EvaluationEvidenceBundle, change: (copy: any) => void) => {
      const copy = clone(base)
      change(copy)
      return copy
    }
    const cases: Array<[string, unknown, string]> = [
      ['digest changed', mutated(obs, (copy) => (copy.digest = '0'.repeat(64))), 'digest-mismatch'],
      [
        'payload changed',
        mutated(
          obs,
          (copy) =>
            (copy.payload_json = copy.payload_json.replace(
              'boundary_edges":0',
              'boundary_edges":1',
            )),
        ),
        'digest-mismatch',
      ],
      [
        'ref changed',
        mutated(obs, (copy) => (copy.record.ref = 'evaluation:observation:v1:' + '1'.repeat(64))),
        'ref-mismatch',
      ],
      [
        'record revision changed',
        mutated(obs, (copy) => (copy.record.resources[0].revision = 2)),
        'record-mismatch',
      ],
      [
        'record ruleVersion changed',
        mutated(verdict, (copy) => (copy.record.ruleVersion = packToken(PACK2))),
        'record-mismatch',
      ],
      [
        'unknown top-level archive',
        { ...obs, archive: { 'task-1:ev-obs-1': obs.record } },
        'unknown-field',
      ],
      ['unknown top-level provider', { ...obs, provider: 'model' }, 'unknown-field'],
      ['unknown top-level revision', { ...obs, revision: 2 }, 'unknown-field'],
      ['unknown top-level override', { ...verdict, override: { state: 'pass' } }, 'unknown-field'],
      [
        'unknown record field',
        mutated(obs, (copy) => (copy.record.override = true)),
        'unknown-field',
      ],
    ]
    for (const [name, candidate, code] of cases) {
      expectEvidenceError(() => parseEvaluationEvidenceBundle(candidate), code)
      expect(() => store.recordExecution('task-1', candidate), name).toThrow(
        EvaluationEvidenceError,
      )
    }
    store.recordExecution('task-1', obs)
    expectEvidenceError(
      () => store.recordExecution('task-1', makeObservationBundle('ev-obs-1', 2)),
      'duplicate-evidence',
    )
    expect(store.provider.resolveEvidence('task-1', 'ev-obs-1')).toEqual(obs.record)
  })

  it('isolates archived evidence across sessions and profiles and fails closed', () => {
    const trusted = createSource()
    const webA = createEvaluationEvidenceStore(
      { profile: 'web', sessionId: 'session-a', rootId: 'root-a' },
      trusted.source,
    )
    const webB = createEvaluationEvidenceStore(
      { profile: 'web', sessionId: 'session-b', rootId: 'root-b' },
      trusted.source,
    )
    const desktopA = createEvaluationEvidenceStore(
      { profile: 'desktop', sessionId: 'session-a', rootId: 'root-a' },
      trusted.source,
    )
    const bundle = makeObservationBundle('ev-shared-id')
    webA.recordExecution('task-1', bundle)
    expect(webA.provider.resolveEvidence('task-1', 'ev-shared-id')).toEqual(bundle.record)
    expect(webB.provider.resolveEvidence('task-1', 'ev-shared-id')).toBeUndefined()
    expect(desktopA.provider.resolveEvidence('task-1', 'ev-shared-id')).toBeUndefined()
    expect(() =>
      createEvaluationEvidenceStore(
        { profile: 'headless', sessionId: 's', rootId: 'r' } as any,
        trusted.source,
      ),
    ).toThrow(EvaluationEvidenceError)
    expect(() =>
      createEvaluationEvidenceStore(SCOPE, { currentResource: () => undefined } as any),
    ).toThrow(EvaluationEvidenceError)
    const broken = createEvaluationEvidenceStore(SCOPE, {
      currentResource() {
        throw Error('down')
      },
      currentRuleVersion() {
        throw Error('down')
      },
    })
    expect(broken.provider.currentResource(RID_OBJ)).toBeUndefined()
    expect(broken.provider.currentRuleVersion('task-1', 'observation')).toBeUndefined()
  })

  it('drives real SQLite ledger freshness through revision change, rule change, re-evidence and forgery rejection', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dsh-eval-ledger-'))
    roots.push(dir)
    const file = path.join(dir, 'ledger.db')
    const trusted = createSource({
      resources: [stamp(RID_OBJ, 1, 'object'), stamp(RID_MESH, 1, 'mesh')],
      rules: {
        'task-1:observation': packToken(PACK),
        'task-1:receipt': packToken(PACK),
      },
    })
    const evidenceStore = createEvaluationEvidenceStore(SCOPE, trusted.source)
    let ledgerStore = openLedgerStore(file)
    stores.push(ledgerStore)
    let service = createEvidenceLedger(ledgerStore, evidenceStore.provider)
    service.createTask(MAIN, {
      taskId: 'task-1',
      parentTaskId: null,
      order: 0,
      title: 'Evaluation evidence task',
      required: true,
      acceptance: {
        version: 1,
        criteria: ['watertight'],
        source: 'user-request',
        reason: 'user delivery requirement',
        parentVersion: null,
      },
    })
    const obs1 = makeObservationBundle('ev-obs-1', 1)
    const verdict1 = makeVerdictBundle('ev-verdict-1', 1, PACK, 'pass')
    evidenceStore.recordExecution('task-1', obs1)
    evidenceStore.recordExecution('task-1', verdict1)
    service.submitEvidence(MAIN, { taskId: 'task-1', evidence: obs1.record })
    service.submitEvidence(MAIN, { taskId: 'task-1', evidence: verdict1.record })
    expect(service.read().tasks['task-1'].evidence.every((item) => item.fresh)).toBe(true)
    service.recordCompletion(MAIN, {
      taskId: 'task-1',
      acceptanceVersion: 1,
      evidenceIds: ['ev-obs-1', 'ev-verdict-1'],
    })
    expect(service.read().tasks['task-1']).toMatchObject({ done: true, staleDone: false })

    ledgerStore.close()
    ledgerStore = openLedgerStore(file)
    stores.push(ledgerStore)
    service = createEvidenceLedger(ledgerStore, evidenceStore.provider)
    expect(service.read().tasks['task-1']).toMatchObject({ done: true, staleDone: false })

    trusted.setResource(stamp(RID_OBJ, 2, 'object'))
    trusted.setResource(stamp(RID_MESH, 2, 'mesh'))
    let ledger = service.read()
    expect(ledger.tasks['task-1'].evidence.every((item) => !item.fresh)).toBe(true)
    expect(ledger.tasks['task-1'].evidence[0].staleReasons).toContain('resource-revision')
    expect(ledger.tasks['task-1']).toMatchObject({ done: false, staleDone: true })
    expectRejectedWithoutWrite(ledgerStore, () =>
      service.recordCompletion(MAIN, {
        taskId: 'task-1',
        acceptanceVersion: 1,
        evidenceIds: ['ev-obs-1', 'ev-verdict-1'],
      }),
    )

    const obs2 = makeObservationBundle('ev-obs-2', 2)
    const verdict2 = makeVerdictBundle('ev-verdict-2', 2, PACK, 'pass')
    evidenceStore.recordExecution('task-1', obs2)
    evidenceStore.recordExecution('task-1', verdict2)
    service.submitEvidence(MAIN, { taskId: 'task-1', evidence: obs2.record })
    service.submitEvidence(MAIN, { taskId: 'task-1', evidence: verdict2.record })
    expect(
      service
        .read()
        .tasks['task-1'].evidence.filter((item) => item.fresh)
        .map((item) => item.id),
    ).toEqual(['ev-obs-2', 'ev-verdict-2'])
    service.recordCompletion(MAIN, {
      taskId: 'task-1',
      acceptanceVersion: 1,
      evidenceIds: ['ev-obs-2', 'ev-verdict-2'],
    })
    expect(service.read().tasks['task-1']).toMatchObject({ done: true, staleDone: false })

    trusted.setRule('task-1', 'observation', packToken(PACK2))
    trusted.setRule('task-1', 'receipt', packToken(PACK2))
    ledger = service.read()
    expect(ledger.tasks['task-1'].evidence.filter((item) => item.fresh)).toEqual([])
    expect(ledger.tasks['task-1'].evidence[2].staleReasons).toContain('rule-version')
    expectRejectedWithoutWrite(ledgerStore, () =>
      service.recordCompletion(MAIN, {
        taskId: 'task-1',
        acceptanceVersion: 1,
        evidenceIds: ['ev-obs-2', 'ev-verdict-2'],
      }),
    )

    const obs3 = makeObservationBundle('ev-obs-3', 2, PACK2)
    const verdict3 = makeVerdictBundle('ev-verdict-3', 2, PACK2, 'pass')
    evidenceStore.recordExecution('task-1', obs3)
    evidenceStore.recordExecution('task-1', verdict3)
    service.submitEvidence(MAIN, { taskId: 'task-1', evidence: obs3.record })
    service.submitEvidence(MAIN, { taskId: 'task-1', evidence: verdict3.record })
    service.recordCompletion(MAIN, {
      taskId: 'task-1',
      acceptanceVersion: 1,
      evidenceIds: ['ev-obs-3', 'ev-verdict-3'],
    })
    expect(service.read().tasks['task-1']).toMatchObject({ done: true, staleDone: false })

    const forgedRecord = {
      ...makeVerdictBundle('ev-forged-pass', 2, PACK2, 'pass').record,
      id: 'ev-forged-pass',
      ref: 'evaluation:verdict:v1:' + '9'.repeat(64),
      digest: '9'.repeat(64),
    }
    const beforeForged = ledgerStore.read()
    expect(() =>
      service.submitEvidence(MAIN, { taskId: 'task-1', evidence: forgedRecord }),
    ).toThrow(LedgerRejectionError)
    expect(ledgerStore.read()).toEqual(beforeForged)
    const altered = {
      ...obs3.record,
      resources: obs3.record.resources.map((item) => ({ ...item, revision: 99 })),
    }
    expect(() => service.submitEvidence(MAIN, { taskId: 'task-1', evidence: altered })).toThrow(
      LedgerRejectionError,
    )
    expect(ledgerStore.read()).toEqual(beforeForged)
    expectEvidenceError(
      () => evidenceStore.recordExecution('task-1', { ...obs3, override: { state: 'pass' } }),
      'unknown-field',
    )
  })

  it('fails closed when a reopened ledger has no trusted archive entry', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dsh-eval-ledger-'))
    roots.push(dir)
    const file = path.join(dir, 'ledger.db')
    const trusted = createSource({
      resources: [stamp(RID_OBJ, 1, 'object'), stamp(RID_MESH, 1, 'mesh')],
      rules: {
        'task-1:observation': packToken(PACK),
        'task-1:receipt': packToken(PACK),
      },
    })
    const evidenceStore = createEvaluationEvidenceStore(SCOPE, trusted.source)
    let ledgerStore = openLedgerStore(file)
    stores.push(ledgerStore)
    let service = createEvidenceLedger(ledgerStore, evidenceStore.provider)
    service.createTask(MAIN, {
      taskId: 'task-1',
      parentTaskId: null,
      order: 0,
      title: 'Reopen task',
      required: true,
      acceptance: {
        version: 1,
        criteria: ['watertight'],
        source: 'user-request',
        reason: 'user delivery requirement',
        parentVersion: null,
      },
    })
    const obs = makeObservationBundle('ev-obs-1', 1)
    evidenceStore.recordExecution('task-1', obs)
    service.submitEvidence(MAIN, { taskId: 'task-1', evidence: obs.record })
    service.recordCompletion(MAIN, {
      taskId: 'task-1',
      acceptanceVersion: 1,
      evidenceIds: ['ev-obs-1'],
    })
    ledgerStore.close()

    ledgerStore = openLedgerStore(file)
    stores.push(ledgerStore)
    const emptyStore = createEvaluationEvidenceStore(SCOPE, trusted.source)
    service = createEvidenceLedger(ledgerStore, emptyStore.provider)
    const ledger = service.read()
    expect(ledger.tasks['task-1']).toMatchObject({ done: false, staleDone: true })
    expect(ledger.tasks['task-1'].evidence[0].fresh).toBe(false)
    expect(ledger.tasks['task-1'].evidence[0].staleReasons).toContain('evidence-missing')
    expectRejectedWithoutWrite(ledgerStore, () =>
      service.recordCompletion(MAIN, {
        taskId: 'task-1',
        acceptanceVersion: 1,
        evidenceIds: ['ev-obs-1'],
      }),
    )
  })
})
