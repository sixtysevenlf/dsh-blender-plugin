import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createEvidenceLedger } from '../../../../src/modeling/tasks/evidence.js'
import {
  LedgerRejectionError,
  type LedgerCaller,
  type TaskLedgerService,
} from '../../../../src/modeling/tasks/service.js'
import { openLedgerStore, type LedgerStore } from '../../../../src/modeling/tasks/store.js'
import type {
  AcceptanceVersion,
  EvidenceRecord,
  ResourceStamp,
} from '../../../../src/modeling/tasks/types.js'

const main: LedgerCaller = { id: 'main-1', role: 'main' }
const R = {
  car: '00000000-0000-4000-8000-000000000001',
  wheel: '00000000-0000-4000-8000-000000000002',
}
const dirs: string[] = []
const stores: LedgerStore[] = []

interface RecoveryFact {
  resourceId?: string
  status: string
  affected?: string[]
}

interface VerifiedProof {
  taskId: string
  failureEventId: string
  receiptId: string
}

interface ProviderState {
  archive: Map<string, EvidenceRecord>
  resources: Map<string, ResourceStamp>
  rules: Map<string, string>
  taintFile: string
  throwRecovery: boolean
  invalidRecovery: boolean
  verifiedRecovery?: (taskId: string, failureEventId: string) => VerifiedProof | undefined
}

const archiveKey = (taskId: string, evidenceId: string) => taskId + ':' + evidenceId
const ruleKey = (taskId: string, kind: string) => taskId + ':' + kind
const sha = (ch: string) => ch.repeat(64)

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-recovery-ledger-'))
  dirs.push(dir)
  return dir
}

function acceptance(version = 1): AcceptanceVersion {
  return {
    version,
    criteria: ['水密闭合'],
    source: version === 1 ? 'user-request' : 'main-decision',
    reason: version === 1 ? '用户交付要求' : '按新条件重验',
    parentVersion: version === 1 ? null : version - 1,
  }
}

function makeState(taintFile: string): ProviderState {
  return {
    archive: new Map(),
    resources: new Map(),
    rules: new Map(),
    taintFile,
    throwRecovery: false,
    invalidRecovery: false,
  }
}

function writeTaints(file: string, ids: string[]): void {
  const table: Record<string, RecoveryFact> = {}
  for (const id of ids) table[id] = { resourceId: id, status: 'needs_recovery', affected: [...ids] }
  writeFileSync(file, JSON.stringify(table), 'utf8')
}

function makeProvider(state: ProviderState) {
  return {
    resolveEvidence: (taskId: string, evidenceId: string) => {
      const found = state.archive.get(archiveKey(taskId, evidenceId))
      return found
        ? { ...found, resources: found.resources.map((stamp) => ({ ...stamp })) }
        : undefined
    },
    currentResource: (resourceId: string) => {
      const found = state.resources.get(resourceId)
      return found ? { ...found } : undefined
    },
    currentRuleVersion: (taskId: string, kind: string) => state.rules.get(ruleKey(taskId, kind)),
    recoveryState: (resourceId: string): RecoveryFact | undefined => {
      if (state.throwRecovery) throw new Error('persistent recovery state unavailable')
      if (state.invalidRecovery) return { status: 'unknown' } as RecoveryFact
      let table: Record<string, RecoveryFact>
      try {
        table = JSON.parse(readFileSync(state.taintFile, 'utf8')) as Record<string, RecoveryFact>
      } catch {
        table = {}
      }
      const fact = table[resourceId]
      if (fact === undefined) return undefined
      return {
        resourceId: typeof fact.resourceId === 'string' ? fact.resourceId : resourceId,
        status: String(fact.status),
        affected: Array.isArray(fact.affected) ? fact.affected.map(String) : undefined,
      }
    },
    ...(state.verifiedRecovery
      ? {
          verifiedRecovery: (taskId: string, failureEventId: string) =>
            state.verifiedRecovery?.(taskId, failureEventId),
        }
      : {}),
  }
}

function createTask(
  service: TaskLedgerService,
  taskId: string,
  parentTaskId: string | null,
  order: number,
): void {
  service.createTask(main, {
    taskId,
    parentTaskId,
    order,
    title: taskId,
    required: true,
    acceptance: acceptance(1),
  })
}

function evidenceRecord(id: string, resourceId: string, revision = 1): EvidenceRecord {
  return {
    id,
    kind: 'observation',
    ref: 'observation:' + id,
    digest: sha('a'),
    resources: [{ resourceId, revision, kind: 'mesh', generation: 0 }],
    ruleVersion: 'rules-v1',
    acceptanceVersion: 1,
    coverage: 'complete',
  }
}

function give(
  service: TaskLedgerService,
  state: ProviderState,
  taskId: string,
  record: EvidenceRecord,
): void {
  state.resources.set(record.resources[0].resourceId, { ...record.resources[0] })
  state.rules.set(ruleKey(taskId, 'observation'), 'rules-v1')
  state.archive.set(archiveKey(taskId, record.id), {
    ...record,
    resources: record.resources.map((stamp) => ({ ...stamp })),
  })
  service.submitEvidence(main, { taskId, evidence: record })
}

function setup(dir: string): {
  db: string
  taintFile: string
  store: LedgerStore
  state: ProviderState
  service: TaskLedgerService
} {
  const db = path.join(dir, 'recovery-ledger.db')
  const taintFile = path.join(dir, 'recovery-taint.json')
  const store = openLedgerStore(db)
  stores.push(store)
  const state = makeState(taintFile)
  const service = createEvidenceLedger(store, makeProvider(state))
  return { db, taintFile, store, state, service }
}

function reopen(
  db: string,
  taintFile: string,
  state: ProviderState,
): { store: LedgerStore; service: TaskLedgerService } {
  const store = openLedgerStore(db)
  stores.push(store)
  const service = createEvidenceLedger(store, makeProvider(state))
  return { store, service }
}

afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.close()
    } catch {
      /* already closed */
    }
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe('persistent recovery taint in the SQLite task ledger', () => {
  it('marks old evidence unavailable, keeps a stale done child from completing its parent, and survives reopen', () => {
    const dir = tempDir()
    const ctx = setup(dir)
    createTask(ctx.service, 'car', null, 0)
    createTask(ctx.service, 'wheel', 'car', 1)
    give(ctx.service, ctx.state, 'wheel', evidenceRecord('ev-wheel', R.wheel))
    give(ctx.service, ctx.state, 'car', evidenceRecord('ev-car', R.car))
    ctx.service.recordCompletion(main, {
      taskId: 'wheel',
      acceptanceVersion: 1,
      evidenceIds: ['ev-wheel'],
    })
    ctx.service.recordCompletion(main, {
      taskId: 'car',
      acceptanceVersion: 1,
      evidenceIds: ['ev-car'],
    })
    let ledger = ctx.service.read()
    expect(ledger.tasks.wheel).toMatchObject({ done: true, staleDone: false })
    expect(ledger.tasks.car).toMatchObject({ done: true, staleDone: false })

    writeTaints(ctx.taintFile, [R.wheel])
    ledger = ctx.service.read()
    expect(ledger.tasks.wheel).toMatchObject({
      done: false,
      staleDone: true,
      needsRecovery: true,
    })
    expect(ledger.tasks.wheel.staleReasons).toContain('needs-recovery')
    expect(ledger.tasks.car.needsRecovery).toBe(false)
    expect(ledger.tasks.wheel.completion).not.toBeNull()
    expect(ledger.tasks.wheel.evidence.find((item) => item.id === 'ev-wheel')).toMatchObject({
      fresh: false,
      staleReasons: ['resource-unavailable'],
    })
    expect(ledger.tasks.car).toMatchObject({ done: false, staleDone: true })
    expect(ledger.tasks.car.completion).not.toBeNull()
    expect(ledger.tasks.car.unmetChildren).toEqual(['wheel'])
    expect(ledger.tasks.car.staleReasons).toContain('children-not-fresh')

    const beforeRejectedSubmit = ctx.store.read()
    ctx.state.archive.set(archiveKey('wheel', 'ev-wheel-2'), evidenceRecord('ev-wheel-2', R.wheel))
    expect(() =>
      ctx.service.submitEvidence(main, {
        taskId: 'wheel',
        evidence: evidenceRecord('ev-wheel-2', R.wheel),
      }),
    ).toThrow(LedgerRejectionError)
    expect(ctx.store.read()).toEqual(beforeRejectedSubmit)

    ctx.service.reportNeedsRecovery(main, { taskId: 'wheel', reason: 'compensation failed' })
    ledger = ctx.service.read()
    expect(ledger.tasks.wheel).toMatchObject({
      needsRecovery: true,
      done: false,
      staleDone: true,
    })
    expect(ledger.tasks.wheel.completion).not.toBeNull()

    const beforeRejectedComplete = ctx.store.read()
    let caught: unknown
    try {
      ctx.service.recordCompletion(main, {
        taskId: 'car',
        acceptanceVersion: 1,
        evidenceIds: ['ev-car'],
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(LedgerRejectionError)
    const rejection = caught as LedgerRejectionError
    expect(rejection.reasons).toContain('children-not-fresh')
    expect(
      rejection.blockers.some(
        (blocker) => blocker.taskId === 'wheel' && blocker.reasons.includes('needs-recovery'),
      ),
    ).toBe(true)
    expect(ctx.store.read()).toEqual(beforeRejectedComplete)

    const eventsBeforeClose = ctx.store.read()
    const failureEvent = eventsBeforeClose.find((event) => event.type === 'task/needs-recovery')
    expect(failureEvent).toBeDefined()
    ctx.store.close()
    stores.splice(stores.indexOf(ctx.store), 1)

    const state2 = makeState(ctx.taintFile)
    for (const [key, value] of ctx.state.archive) state2.archive.set(key, value)
    for (const [key, value] of ctx.state.resources) state2.resources.set(key, value)
    for (const [key, value] of ctx.state.rules) state2.rules.set(key, value)
    state2.verifiedRecovery = (taskId, failureEventId) =>
      taskId === 'wheel' && failureEvent && failureEventId === failureEvent.id
        ? { taskId: 'wheel', failureEventId, receiptId: 'receipt-1' }
        : undefined
    const reopened = reopen(ctx.db, ctx.taintFile, state2)
    let persisted = reopened.service.read()
    expect(persisted.events).toEqual(eventsBeforeClose)
    expect(persisted.tasks.wheel).toMatchObject({
      needsRecovery: true,
      done: false,
      staleDone: true,
    })
    expect(persisted.tasks.wheel.completion).not.toBeNull()
    expect(
      persisted.tasks.wheel.history.some((event) => event.type === 'task/needs-recovery'),
    ).toBe(true)
    expect(persisted.tasks.car).toMatchObject({ done: false, staleDone: true })
    expect(persisted.tasks.car.unmetChildren).toEqual(['wheel'])

    reopened.service.reopen(main, { taskId: 'wheel', reason: 'explicit recovery' })
    writeTaints(ctx.taintFile, [])
    persisted = reopened.service.read()
    expect(persisted.tasks.wheel).toMatchObject({
      needsRecovery: false,
      done: false,
      staleDone: true,
    })
    expect(persisted.tasks.wheel.completion).not.toBeNull()
    expect(
      persisted.tasks.wheel.history.filter((event) => event.type === 'task/accepted'),
    ).toHaveLength(1)
    expect(
      persisted.tasks.wheel.history.some((event) => event.type === 'task/needs-recovery'),
    ).toBe(true)

    give(reopened.service, state2, 'wheel', evidenceRecord('ev-wheel-3', R.wheel))
    reopened.service.recordCompletion(main, {
      taskId: 'wheel',
      acceptanceVersion: 1,
      evidenceIds: ['ev-wheel-3'],
    })
    reopened.service.recordCompletion(main, {
      taskId: 'car',
      acceptanceVersion: 1,
      evidenceIds: ['ev-car'],
    })
    persisted = reopened.service.read()
    expect(persisted.tasks.wheel.done).toBe(true)
    expect(persisted.tasks.car.done).toBe(true)
    expect(
      persisted.tasks.wheel.history.filter((event) => event.type === 'task/accepted'),
    ).toHaveLength(2)
    expect(persisted.events.some((event) => event.type === 'task/needs-recovery')).toBe(true)
  })

  it('does not accept provider-declared aliases for two independent incidents', () => {
    const { service, store, state } = setup(tempDir())
    createTask(service, 'car', null, 0)
    for (const suffix of ['1', '2'])
      store.append({
        type: 'task/needs-recovery',
        actor: main,
        taskId: 'car',
        at: 1,
        seq: store.read().length,
        id: 'kernel.' + suffix.repeat(64),
        reason: 'independent incident',
      })
    state.verifiedRecovery = (taskId, failureEventId) => ({
      taskId,
      failureEventId,
      receiptId: 'same-proof',
      incidentId: 'kernel.' + 'a'.repeat(64),
    })
    const current = createEvidenceLedger(store, makeProvider(state))
    current.reopen(main, { taskId: 'car', reason: 'untrusted alias' })
    expect(current.read().tasks.car.needsRecovery).toBe(true)
    expect(store.read().at(-1)).not.toHaveProperty('recovery')
    current.reportNeedsRecovery(main, { taskId: 'car', reason: 'manual incident' })
    state.verifiedRecovery = (taskId, failureEventId) => ({
      taskId,
      failureEventId,
      receiptId: 'proof.' + failureEventId,
    })
    current.reopen(main, { taskId: 'car', reason: 'three independent proofs' })
    expect(current.read().tasks.car.needsRecovery).toBe(false)
    expect(store.read().at(-1)).toMatchObject({
      recovery: {
        prior: [
          { receiptId: 'proof.kernel.' + '1'.repeat(64) },
          { receiptId: 'proof.kernel.' + '2'.repeat(64) },
        ],
      },
    })
  })

  it('fails closed when persistent recovery state is unavailable or malformed', () => {
    const dir = tempDir()
    const ctx = setup(dir)
    createTask(ctx.service, 'car', null, 0)
    createTask(ctx.service, 'wheel', 'car', 1)
    give(ctx.service, ctx.state, 'wheel', evidenceRecord('ev-wheel', R.wheel))
    ctx.service.recordCompletion(main, {
      taskId: 'wheel',
      acceptanceVersion: 1,
      evidenceIds: ['ev-wheel'],
    })
    expect(ctx.service.read().tasks.wheel.done).toBe(true)

    ctx.state.throwRecovery = true
    let ledger = ctx.service.read()
    expect(ledger.tasks.wheel).toMatchObject({ done: false, staleDone: true })
    expect(ledger.tasks.wheel.evidence[0]).toMatchObject({
      fresh: false,
      staleReasons: ['resource-unavailable'],
    })
    const before = ctx.store.read()
    expect(() =>
      ctx.service.submitEvidence(main, {
        taskId: 'wheel',
        evidence: evidenceRecord('ev-wheel-2', R.wheel),
      }),
    ).toThrow(LedgerRejectionError)
    expect(ctx.store.read()).toEqual(before)

    ctx.state.throwRecovery = false
    ctx.state.invalidRecovery = true
    ledger = ctx.service.read()
    expect(ledger.tasks.wheel).toMatchObject({ done: false, staleDone: true })
    expect(ledger.tasks.wheel.evidence[0]).toMatchObject({
      fresh: false,
      staleReasons: ['resource-unavailable'],
    })
  })
})
