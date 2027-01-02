import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { callerFromExec } from '../../host/exec-context.js'
import { readResourceRef } from '../operators/receipt.js'
import { isPlainRecord } from '../operators/registry.js'
import type { EvaluationEvidenceScope } from './evaluation-evidence.js'
import type { VerifiedAssessment } from './evaluation-refresh.js'
import { deriveLedger } from './reducer.js'
import { kernelRecoveryProof, type RecoveryProof, type RecoveryProvider } from './rollup.js'
import type { LedgerStore } from './store.js'
import type {
  Actor,
  DerivedTask,
  EvidenceRecord,
  PendingRecovery,
  RecoveryLedgerLocator,
  ResourceStamp,
  TaskEvent,
} from './types.js'

interface Query {
  task: string
  session: string
  targetId: string
  input: Record<string, unknown>
}

type Caller = Actor & { parentId?: string }
type Hooks = Required<
  Pick<RecoveryProvider, 'recoveryState' | 'verifiedRecovery' | 'pendingRecoveries'>
>
type Data = {
  pending: Map<string, PendingRecovery>
  resolved: Map<string, RecoveryProof>
  unavailable: Set<string>
}
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const uuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)
const owners = new WeakMap<
  Hooks['pendingRecoveries'],
  { scope: EvaluationEvidenceScope; journal: RecoveryJournal }
>()

function stamp(value: unknown): ResourceStamp | undefined {
  const ref = readResourceRef(value)
  if (!ref) return undefined
  return {
    resourceId: ref.id,
    kind: ref.kind as ResourceStamp['kind'],
    generation: ref.generation,
    revision: ref.revision,
  }
}

function compatible(record: EvidenceRecord, source: ResourceStamp, sceneBound: boolean) {
  const known = record.resources.find((s) => s.resourceId === source.resourceId)
  // A new dependency can enter the live closure after the observation. A reused generation cannot.
  return known ? known.kind === source.kind && known.generation === source.generation : sceneBound
}

function incidentId(
  scope: EvaluationEvidenceScope,
  query: Query,
  source: ResourceStamp,
  scene: unknown,
  failure: string,
  legacyTarget?: string,
) {
  // Legacy files have no persistent scene identity and stay bound to their original session.
  const origin = scene === undefined ? query.session : ['scene', scene]
  const key = [
    scope.profile,
    scope.rootId,
    origin,
    query.task,
    ...(legacyTarget ? [legacyTarget] : []),
    source.resourceId,
    source.kind,
    source.generation,
    source.revision,
    failure,
  ]
  return 'kernel.' + createHash('sha256').update(JSON.stringify(key)).digest('hex')
}

function collectPending(
  data: Data,
  scope: EvaluationEvidenceScope,
  query: Query,
  scene: unknown,
  entries: unknown[],
) {
  const target = stamp(query.input.target)
  if (!target || target.kind !== 'object') return false
  const sceneBound = scene !== undefined
  for (const entry of entries) {
    if (!isPlainRecord(entry) || !uuid(entry.failure_id) || entry.receipt_id !== undefined) continue
    const source = stamp(entry.source)
    if (!source) continue
    const eventId = incidentId(scope, query, source, scene, entry.failure_id)
    const previous = incidentId(scope, query, source, scene, entry.failure_id, query.targetId)
    const item: PendingRecovery = data.pending.get(eventId) ?? {
      taskId: query.task,
      eventId,
      source,
      targets: [],
      previousIds: [],
      sceneBound,
    }
    if (!item.previousIds.includes(previous)) {
      item.previousIds.push(previous)
      item.targets.push(target)
    }
    data.pending.set(eventId, item)
  }
  data.unavailable.add(query.targetId)
  return false
}

function collectProofs(
  data: Data,
  scope: EvaluationEvidenceScope,
  query: Query,
  scene: unknown,
  entries: unknown[],
) {
  const proofs = new Map<string, RecoveryProof>()
  const receipts = new Set<string>()
  for (const entry of entries) {
    if (!isPlainRecord(entry) || !uuid(entry.failure_id) || !uuid(entry.receipt_id)) return false
    const source = stamp(entry.source)
    if (!source || receipts.has(entry.receipt_id) || entry.receipt_id === entry.failure_id)
      return false
    const id = incidentId(scope, query, source, scene, entry.failure_id)
    if (proofs.has(id)) return false
    receipts.add(entry.receipt_id)
    const oldId = incidentId(scope, query, source, scene, entry.failure_id, query.targetId)
    const proof = { taskId: query.task, receiptId: entry.receipt_id, incidentId: id }
    proofs.set(id, { ...proof, failureEventId: id })
    proofs.set(oldId, { ...proof, failureEventId: oldId })
  }
  for (const [id, proof] of proofs) data.resolved.set(id, proof)
  return true
}

function collect(
  data: Data,
  scope: EvaluationEvidenceScope,
  result: unknown,
  query: Query,
  current: VerifiedAssessment | null,
) {
  if (!isPlainRecord(result) || !isPlainRecord(result.domain)) return false
  const domain = result.domain
  const state = domain.recovery_state
  if (state === undefined) return true
  if (
    result.version !== 1 ||
    result.op !== 'modeling_evaluate' ||
    domain.committed !== false ||
    !isPlainRecord(state) ||
    state.session_id !== query.session ||
    (state.scene_id !== undefined && !uuid(state.scene_id)) ||
    !isDeepStrictEqual(state.target, query.input.target) ||
    !Array.isArray(state.pending) ||
    !Array.isArray(state.resolved)
  )
    return false
  if (!state.pending.length)
    return !!current && collectProofs(data, scope, query, state.scene_id, state.resolved)
  if (
    result.ok !== false ||
    domain.ok !== false ||
    domain.complete !== false ||
    !isPlainRecord(result.failure) ||
    result.failure.recovery !== 'needs_recovery' ||
    !isPlainRecord(domain.failure) ||
    domain.failure.recovery !== 'needs_recovery' ||
    !isDeepStrictEqual(domain.targets, [query.input.target])
  )
    return false
  return collectPending(data, scope, query, state.scene_id, state.pending)
}

/** Only a fresh supervised result can supply the matching resolution. */
export function recoverySnapshot(
  scope: EvaluationEvidenceScope,
  live: () => boolean,
  journal: RecoveryJournal,
) {
  const data: Data = { pending: new Map(), resolved: new Map(), unavailable: new Set() }
  const hooks: Hooks = {
    pendingRecoveries: () => (live() ? structuredClone([...data.pending.values()]) : []),
    recoveryState(resourceId, taskId, record) {
      if (!live()) return undefined
      for (const incident of data.pending.values()) {
        if (taskId !== undefined && taskId !== incident.taskId) continue
        if (record && !compatible(record, incident.source, incident.sceneBound)) continue
        const affected = [
          ...new Set([
            incident.source.resourceId,
            ...incident.targets.map((target) => target.resourceId),
          ]),
        ]
        if (affected.includes(resourceId)) return { status: 'needs_recovery', resourceId, affected }
      }
      return data.unavailable.has(resourceId) ? { status: 'unavailable', resourceId } : undefined
    },
    verifiedRecovery(taskId, failureEventId) {
      const proof = data.resolved.get(failureEventId)
      if (
        !live() ||
        proof?.taskId !== taskId ||
        data.pending.has(proof.incidentId ?? failureEventId)
      )
        return undefined
      return kernelRecoveryProof(proof)
    },
  }
  owners.set(hooks.pendingRecoveries, { scope, journal })
  return {
    hooks,
    collect: (result: unknown, query: Query, current: VerifiedAssessment | null) =>
      collect(data, scope, result, query, current),
    hasFacts: () => data.pending.size > 0 || data.resolved.size > 0,
    persist: (exec: unknown, authorized: () => boolean) =>
      journal.persist(scope, exec, structuredClone([...data.pending.values()]), authorized),
  }
}

function evaluationRecord(record: EvidenceRecord) {
  return (
    (record.kind === 'observation' &&
      record.ref === `evaluation:observation:v1:${record.digest}`) ||
    (record.kind === 'receipt' && record.ref === `evaluation:verdict:v1:${record.digest}`)
  )
}

/** Only a current SQLite binding can link a negative fact. Never rebuild a positive proof from storage. */
function affectedTargets(task: DerivedTask, incident: PendingRecovery) {
  const reopened = task.history.findLast((event) => event.type === 'task/reopened')?.seq ?? -1
  const affected = new Set<string>()
  for (const event of task.history) {
    if (
      event.type !== 'evidence/submitted' ||
      event.seq <= reopened ||
      event.evidence.acceptanceVersion !== task.acceptance.version
    )
      continue
    const record = event.evidence
    if (
      task.completion &&
      event.seq <= task.completion.seq &&
      !task.completion.evidenceIds.includes(record.id)
    )
      continue
    if (!evaluationRecord(record) || !compatible(record, incident.source, incident.sceneBound))
      continue
    const objects = record.resources.filter((ref) => ref.kind === 'object')
    for (const ref of objects) {
      const observed = incident.targets.some(
        (target) => target.resourceId === ref.resourceId && target.generation === ref.generation,
      )
      // Other observations on this card can reference the same failed mesh. A single object identifies their owner.
      const shared =
        objects.length === 1 &&
        incident.source.kind === 'mesh' &&
        compatible(record, incident.source, false)
      if (observed || shared) affected.add(ref.resourceId)
    }
  }
  return [...affected].sort()
}

function appendPending(
  store: LedgerStore,
  caller: Caller,
  scope: EvaluationEvidenceScope,
  pending: PendingRecovery[],
  journal: RecoveryJournal,
) {
  const root = caller.role === 'main' ? caller.id : caller.parentId
  if (root !== scope.rootId || (!pending.length && journal.locate)) return
  store.transaction(() => {
    const events = store.read()
    const main = events.find((event) => event.type === 'task/created')?.actor
    if (!main || main.role !== 'main' || main.id !== root) return
    if (!journal.locate && caller.role === 'main') journal.remember(root, store.file)
    if (!pending.length) return
    const { tasks } = deriveLedger(events)
    const seen = new Set(events.map((event) => event.id))
    for (const incident of pending) {
      const { taskId, eventId, source, previousIds } = incident
      if (
        seen.has(eventId) ||
        previousIds.some((id) => seen.has(id)) ||
        !Object.hasOwn(tasks, taskId)
      )
        continue
      const task = tasks[taskId]
      if (
        caller.role === 'sub' &&
        (task.assignee?.id !== caller.id || task.assignee.role !== 'sub')
      )
        continue
      const affected = affectedTargets(task, incident)
      if (!affected.length) continue
      const event: TaskEvent = {
        seq: events.length,
        id: eventId,
        at: Date.now(),
        actor: { id: caller.id, role: caller.role },
        taskId,
        type: 'task/needs-recovery',
        reason: `内核资源 ${source.resourceId} 影响 ${affected.join('、')}，须核验恢复`,
      }
      store.append(event)
      events.push(event)
      seen.add(eventId)
    }
  })
}

export function syncKernelRecovery(
  store: LedgerStore,
  caller: Caller,
  provider: Pick<RecoveryProvider, 'pendingRecoveries'>,
) {
  const get = provider.pendingRecoveries
  const owner = get && owners.get(get)
  if (get && owner) appendPending(store, caller, owner.scope, get(), owner.journal)
}

/** The bridge supplies the authoritative path and rechecks identity after asynchronous loading. */
export class RecoveryJournal {
  locate?: RecoveryLedgerLocator
  private readonly files = new Map<string, string>()
  remember(root: string, file: string) {
    this.files.set(root, file)
  }
  clear() {
    this.generation++
    this.files.clear()
  }
  private generation = 0
  private readonly queues = new Map<string, Promise<void>>()
  async persist(
    scope: EvaluationEvidenceScope,
    exec: unknown,
    pending: PendingRecovery[],
    authorized: () => boolean,
  ) {
    if (!pending.length) return
    const root = scope.rootId,
      generation = this.generation
    const write = async () => {
      const { openLedgerStore } = await import('./store.js')
      if (generation !== this.generation || !authorized()) return
      const owner = this.locate ? this.locate(exec, scope.profile) : this.registered(root, exec)
      if (!owner || !existsSync(owner.file)) return
      const store = openLedgerStore(owner.file)
      try {
        appendPending(store, owner.caller, scope, pending, this)
      } finally {
        store.close()
      }
    }
    const prior = this.queues.get(root) ?? Promise.resolve()
    const next = prior.then(write, write)
    this.queues.set(root, next)
    try {
      await next
    } finally {
      if (this.queues.get(root) === next) this.queues.delete(root)
    }
  }
  private registered(root: string, exec: unknown) {
    const file = this.files.get(root)
    const caller = callerFromExec(exec)
    if (!file || caller.role !== 'main' || caller.agentId !== root || caller.dshSessionId !== root)
      return undefined
    return { file, caller: { id: root, role: 'main' as const } }
  }
}
