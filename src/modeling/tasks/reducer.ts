import { LEDGER_SCHEMA_VERSION } from './types.js'
import type {
  AcceptanceVersion,
  Actor,
  DerivedEvidence,
  DerivedLedger,
  DerivedTask,
  EvidenceIssue,
  EvidenceRecord,
  StaleReason,
  TaskBudget,
  TaskEvent,
  TaskRequirements,
} from './types.js'

/** 证据提交时的内部上下文；只在回放派生中使用，不进入对外输出。 */
interface EvidenceEntry {
  record: EvidenceRecord
  seq: number
  acceptanceVersion: number
}

/** 事件应用期间的可变工作状态；派生结束后不对外暴露。 */
interface TaskState {
  id: string
  parentId: string | null
  rootId: string
  order: number
  title: string
  required: boolean
  acceptance: AcceptanceVersion
  acceptanceHistory: AcceptanceVersion[]
  assignee: Actor | null
  progress: DerivedTask['progress']
  blocked: boolean
  needsRecovery: boolean
  recovery: RecoveryHistory
  evidence: EvidenceEntry[]
  completion: DerivedTask['completion']
  reopenedSeq: number | null
  history: TaskEvent[]
}

interface RecoveryHistory {
  required: string[]
  used: Set<string>
}

function applyRecovery(state: RecoveryHistory, event: TaskEvent) {
  if (event.type === 'task/needs-recovery') state.required.push(event.id)
  // Preserve replay of pre-receipt manual-only ledgers. New reports and kernel faults require proofs.
  const tracked = state.required.some((id) => id.startsWith('kernel.') || id.startsWith('manual.'))
  if (event.type === 'task/accepted' && !tracked) state.required.length = 0
  if (event.type !== 'task/reopened' || event.actor.role !== 'main' || !event.recovery) return
  const { recovery } = event
  if (state.required.at(-1) !== recovery.failureEventId) return
  const proofs = [...(recovery.prior ?? []), recovery]
  if (recovery.prior || tracked) {
    if (
      proofs.length !== state.required.length ||
      proofs.some((proof, index) => proof.failureEventId !== state.required[index])
    )
      return
  }
  if (proofs.some((proof) => state.used.has(proof.receiptId))) return
  for (const proof of proofs) state.used.add(proof.receiptId)
  state.required.length = 0
}

export function recoveryHistory(events: readonly TaskEvent[]): RecoveryHistory {
  const state: RecoveryHistory = { required: [], used: new Set() }
  for (const event of events) applyRecovery(state, event)
  return state
}

interface LedgerState {
  resources: Map<string, number>
  tasks: Map<string, TaskState>
}

/** 过期原因输出的固定顺序。 */
const REASON_ORDER: readonly StaleReason[] = [
  'acceptance-version',
  'resource-revision',
  'resource-unavailable',
  'rule-version',
  'evidence-missing',
  'coverage-incomplete',
  'reopened',
  'blocked',
  'needs-recovery',
  'children-not-fresh',
]

function cloneActor(actor: Actor): Actor {
  return { id: actor.id, role: actor.role }
}

function cloneBudget(budget: TaskBudget): TaskBudget {
  return {
    kind: budget.kind,
    metric: budget.metric,
    unit: budget.unit,
    scope: budget.scope,
    limit: budget.limit,
    source: budget.source,
  }
}

function cloneRequirements(requirements: TaskRequirements): TaskRequirements {
  return {
    goal: requirements.goal,
    constraints: requirements.constraints,
    delivery: requirements.delivery,
    acceptance: requirements.acceptance,
    parameters: requirements.parameters,
    budgets: requirements.budgets.map(cloneBudget),
  }
}

function cloneAcceptance(acceptance: AcceptanceVersion): AcceptanceVersion {
  return {
    version: acceptance.version,
    criteria: [...acceptance.criteria],
    source: acceptance.source,
    reason: acceptance.reason,
    parentVersion: acceptance.parentVersion,
    ...(acceptance.requirements === undefined
      ? {}
      : { requirements: cloneRequirements(acceptance.requirements) }),
    ...(acceptance.sourceText === undefined ? {} : { sourceText: acceptance.sourceText }),
  }
}

function cloneEvent(event: TaskEvent): TaskEvent {
  if (event.type === 'task/reopened' && event.recovery) return structuredClone(event)
  if (event.type === 'task/created') {
    return { ...event, acceptance: cloneAcceptance(event.acceptance) }
  }
  if (event.type === 'acceptance/revised') {
    return { ...event, acceptance: cloneAcceptance(event.acceptance) }
  }
  return { ...event }
}

function cloneEvidence(record: EvidenceRecord): EvidenceRecord {
  return {
    id: record.id,
    kind: record.kind,
    ref: record.ref,
    digest: record.digest,
    resources: record.resources.map((stamp) => ({
      resourceId: stamp.resourceId,
      revision: stamp.revision,
      ...(stamp.kind === undefined ? {} : { kind: stamp.kind }),
      ...(stamp.generation === undefined ? {} : { generation: stamp.generation }),
    })),
    ruleVersion: record.ruleVersion,
    acceptanceVersion: record.acceptanceVersion,
    ...(record.coverage === undefined ? {} : { coverage: record.coverage }),
  }
}

function createTask(state: LedgerState, event: Extract<TaskEvent, { type: 'task/created' }>): void {
  if (state.tasks.has(event.taskId)) throw new Error('ledger: duplicate task ' + event.taskId)
  if (event.acceptance.version !== 1 || event.acceptance.parentVersion !== null) {
    throw new Error('ledger: task ' + event.taskId + ' must start at acceptance version 1')
  }
  const acceptance = cloneAcceptance(event.acceptance)
  state.tasks.set(event.taskId, {
    id: event.taskId,
    parentId: event.parentId,
    rootId: event.rootId,
    order: event.order,
    title: event.title,
    required: event.required,
    acceptance,
    acceptanceHistory: [cloneAcceptance(acceptance)],
    assignee: null,
    progress: null,
    blocked: false,
    needsRecovery: false,
    recovery: recoveryHistory([]),
    evidence: [],
    completion: null,
    reopenedSeq: null,
    history: [cloneEvent(event)],
  })
}

function applyTaskEvent(
  task: TaskState,
  event: Exclude<TaskEvent, { type: 'task/created' | 'resource/revised' }>,
): void {
  switch (event.type) {
    case 'acceptance/revised': {
      const current = task.acceptance.version
      if (event.acceptance.parentVersion !== current || event.acceptance.version !== current + 1) {
        throw new Error(
          'ledger: acceptance revision for ' + task.id + ' must follow version ' + current,
        )
      }
      task.acceptance = cloneAcceptance(event.acceptance)
      task.acceptanceHistory.push(cloneAcceptance(event.acceptance))
      return
    }
    case 'task/assigned':
      task.assignee = cloneActor(event.assignee)
      return
    case 'progress/reported':
      task.progress = {
        note: event.note,
        percent: event.percent ?? null,
        at: event.at,
        actor: cloneActor(event.actor),
        seq: event.seq,
      }
      task.blocked = false
      return
    case 'evidence/submitted':
      task.evidence.push({
        record: cloneEvidence(event.evidence),
        seq: event.seq,
        acceptanceVersion: task.acceptance.version,
      })
      task.blocked = false
      return
    case 'task/blocked':
      task.blocked = true
      return
    case 'task/needs-recovery':
      task.needsRecovery = true
      applyRecovery(task.recovery, event)
      return
    case 'task/accepted':
      task.completion = {
        acceptanceVersion: event.acceptanceVersion,
        evidenceIds: [...event.evidenceIds],
        at: event.at,
        actor: cloneActor(event.actor),
        seq: event.seq,
      }
      task.blocked = false
      applyRecovery(task.recovery, event)
      task.needsRecovery = task.recovery.required.length > 0
      return
    case 'task/reopened':
      task.reopenedSeq = event.seq
      applyRecovery(task.recovery, event)
      task.needsRecovery = task.recovery.required.length > 0
      return
    case 'attempt/rejected':
    case 'decision/referenced':
      return
  }
}

function applyEvent(state: LedgerState, event: TaskEvent): void {
  if (event.type === 'resource/revised') {
    state.resources.set(event.resourceId, event.revision)
    return
  }
  if (event.type === 'task/created') {
    createTask(state, event)
    return
  }
  const task = state.tasks.get(event.taskId)
  if (!task) throw new Error('ledger: unknown task ' + event.taskId + ' at seq ' + event.seq)
  task.history.push(cloneEvent(event))
  applyTaskEvent(task, event)
}

/** 证据新鲜度：验收版本与提交上下文一致、晚于最近重开，且资源与覆盖有效。 */
function deriveEvidence(
  entry: EvidenceEntry,
  acceptanceVersion: number,
  resources: Map<string, number>,
  reopenedSeq: number | null,
  checks: ReadonlyMap<number, readonly EvidenceIssue[]> | undefined,
): DerivedEvidence {
  const reasons = new Set<StaleReason>()
  const versionStale =
    entry.record.acceptanceVersion !== acceptanceVersion ||
    entry.acceptanceVersion !== acceptanceVersion
  if (versionStale) reasons.add('acceptance-version')
  if (entry.record.coverage === 'partial' || entry.record.coverage === 'unavailable') {
    reasons.add('coverage-incomplete')
  }
  if (checks) {
    const issues = checks.get(entry.seq)
    if (issues === undefined) reasons.add('resource-unavailable')
    else {
      for (const issue of issues) reasons.add(issue)
    }
  } else {
    const resourceStale = entry.record.resources.some((stamp) => {
      const current = resources.get(stamp.resourceId)
      return current !== undefined && current !== stamp.revision
    })
    if (resourceStale) reasons.add('resource-revision')
  }
  if (!versionStale && reopenedSeq !== null && entry.seq <= reopenedSeq) {
    reasons.add('reopened')
  }
  const staleReasons = REASON_ORDER.filter((reason) => reasons.has(reason))
  return { ...cloneEvidence(entry.record), fresh: staleReasons.length === 0, staleReasons }
}

/** 汇总 done 不成立的原因；completion 不存在本身没有固定标识，不算过期原因。 */
function computeStaleReasons(
  state: TaskState,
  evidence: DerivedEvidence[],
  hasUnmetChildren: boolean,
): StaleReason[] {
  const reasons = new Set<StaleReason>()
  const completion = state.completion
  if (completion) {
    if (completion.acceptanceVersion !== state.acceptance.version) {
      reasons.add('acceptance-version')
    }
    for (const evidenceId of completion.evidenceIds) {
      const index = evidence.findIndex((item) => item.id === evidenceId)
      const entry = index === -1 ? undefined : state.evidence[index]
      if (!entry || entry.seq >= completion.seq) {
        reasons.add('evidence-missing')
        continue
      }
      for (const reason of evidence[index].staleReasons) reasons.add(reason)
    }
    if (state.reopenedSeq !== null && completion.seq <= state.reopenedSeq) {
      reasons.add('reopened')
    }
  }
  if (state.blocked) reasons.add('blocked')
  if (state.needsRecovery) reasons.add('needs-recovery')
  if (hasUnmetChildren) reasons.add('children-not-fresh')
  return REASON_ORDER.filter((reason) => reasons.has(reason))
}

interface DeriveContext {
  tasks: Map<string, TaskState>
  children: Map<string, TaskState[]>
  resources: Map<string, number>
  checks: ReadonlyMap<number, readonly EvidenceIssue[]> | undefined
  memo: Map<string, DerivedTask>
  visiting: Set<string>
}

function deriveTask(ctx: DeriveContext, id: string): DerivedTask {
  const cached = ctx.memo.get(id)
  if (cached) return cached
  const state = ctx.tasks.get(id)
  if (!state) throw new Error('ledger: unknown task ' + id)
  if (ctx.visiting.has(id)) throw new Error('ledger: task parent cycle at ' + id)
  ctx.visiting.add(id)
  const derivedChildren = (ctx.children.get(id) ?? []).map((child) => ({
    state: child,
    task: deriveTask(ctx, child.id),
  }))
  const unmetChildren = derivedChildren
    .filter((entry) => entry.state.required && !entry.task.done)
    .map((entry) => entry.state.id)
  const evidence = state.evidence.map((entry) =>
    deriveEvidence(entry, state.acceptance.version, ctx.resources, state.reopenedSeq, ctx.checks),
  )
  const staleReasons = computeStaleReasons(state, evidence, unmetChildren.length > 0)
  const done = state.completion !== null && staleReasons.length === 0
  ctx.visiting.delete(id)
  const completion = state.completion
  const derived: DerivedTask = {
    id: state.id,
    parentId: state.parentId,
    rootId: state.rootId,
    order: state.order,
    title: state.title,
    required: state.required,
    acceptance: cloneAcceptance(state.acceptance),
    acceptanceHistory: state.acceptanceHistory.map(cloneAcceptance),
    assignee: state.assignee ? cloneActor(state.assignee) : null,
    progress: state.progress
      ? { ...state.progress, actor: cloneActor(state.progress.actor) }
      : null,
    blocked: state.blocked,
    needsRecovery: state.needsRecovery,
    evidence,
    completion: completion
      ? {
          ...completion,
          evidenceIds: [...completion.evidenceIds],
          actor: cloneActor(completion.actor),
        }
      : null,
    done,
    staleDone: completion !== null && !done,
    staleReasons,
    unmetChildren,
    history: state.history.map(cloneEvent),
  }
  ctx.memo.set(id, derived)
  return derived
}

function compareTasks(a: TaskState, b: TaskState): number {
  if (a.order !== b.order) return a.order - b.order
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

function finalize(
  state: LedgerState,
  events: readonly TaskEvent[],
  checks: ReadonlyMap<number, readonly EvidenceIssue[]> | undefined,
): DerivedLedger {
  const children = new Map<string, TaskState[]>()
  const roots: TaskState[] = []
  for (const task of state.tasks.values()) {
    if (task.parentId === null) {
      roots.push(task)
      continue
    }
    if (!state.tasks.has(task.parentId)) {
      throw new Error('ledger: unknown parent ' + task.parentId + ' for ' + task.id)
    }
    const siblings = children.get(task.parentId)
    if (siblings) siblings.push(task)
    else children.set(task.parentId, [task])
  }
  roots.sort(compareTasks)
  for (const siblings of children.values()) siblings.sort(compareTasks)
  const ctx: DeriveContext = {
    tasks: state.tasks,
    children,
    resources: state.resources,
    checks,
    memo: new Map(),
    visiting: new Set(),
  }
  const derived = new Map<string, DerivedTask>()
  for (const task of state.tasks.values()) derived.set(task.id, deriveTask(ctx, task.id))
  return {
    schemaVersion: LEDGER_SCHEMA_VERSION,
    events: events.map(cloneEvent),
    resources: Object.fromEntries(state.resources),
    roots: roots.map((task) => task.id),
    tasks: Object.fromEntries(derived),
  }
}

/**
 * 纯状态派生：按 seq 从 0 起连续递增应用追加事件，不修改入参，也不以当前状态覆盖历史。
 * 重复、跳号、倒退或非法 seq 直接抛错。
 */
export function deriveLedger(
  events: readonly TaskEvent[],
  checks?: ReadonlyMap<number, readonly EvidenceIssue[]>,
  pending?: ReadonlySet<number>,
): DerivedLedger {
  const state: LedgerState = { resources: new Map(), tasks: new Map() }
  let expected = 0
  for (const event of events) {
    if (!Number.isInteger(event.seq) || event.seq < 0) {
      throw new Error('ledger: seq must be a non-negative integer, got ' + String(event.seq))
    }
    if (event.seq !== expected) {
      throw new Error(
        'ledger: seq must be contiguous from 0; expected ' + expected + ', got ' + event.seq,
      )
    }
    applyEvent(state, event)
    expected += 1
  }
  if (pending?.size) {
    for (const task of state.tasks.values()) {
      if (
        task.evidence.some(
          ({ seq, record }) =>
            pending.has(seq) &&
            record.acceptanceVersion === task.acceptance.version &&
            (task.reopenedSeq === null || task.reopenedSeq < seq) &&
            (!task.completion ||
              task.completion.seq < seq ||
              task.completion.evidenceIds.includes(record.id)),
        )
      ) {
        task.needsRecovery = true
      }
    }
  }
  return finalize(state, events, checks)
}

/**
 * 受理前置检查：只看与受理载荷无关的结构条件（未阻塞、未待恢复、必需子卡递归新鲜完成）。
 * 受理载荷里的验收版本与证据绑定在派生时核对，不在这里预判。
 */
export function canAccept(
  ledger: DerivedLedger,
  taskId: string,
): { ok: true } | { ok: false; reasons: StaleReason[]; unmetChildren: string[] } {
  const task = Object.hasOwn(ledger.tasks, taskId) ? ledger.tasks[taskId] : undefined
  if (!task) throw new Error('ledger: unknown task ' + taskId)
  const reasons: StaleReason[] = []
  if (task.blocked) reasons.push('blocked')
  if (task.needsRecovery) reasons.push('needs-recovery')
  if (task.unmetChildren.length > 0) reasons.push('children-not-fresh')
  return reasons.length === 0
    ? { ok: true }
    : { ok: false, reasons, unmetChildren: [...task.unmetChildren] }
}
