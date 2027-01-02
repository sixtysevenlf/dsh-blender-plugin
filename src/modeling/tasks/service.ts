/**
 * 任务账本服务：角色/范围门与可选受信 provider 的证据、递归完成汇总及恢复回执校验。
 * 身份只来自 caller；越权尝试在目标节点存在时留下审计事件；未传 provider 仅执行基本门，不代表核验真实资源。
 * read 每次重新派生；提交/受理/重开在事务内快照、校验并写入。
 */
import { randomUUID } from 'node:crypto'
export { syncKernelRecovery } from './recovery-provider.js'
import { validateEvidenceSubmission } from './freshness.js'
import { recordHostDecisionReference } from './human-decisions.js'
import { deriveLedger } from './reducer.js'
import {
  collectCompletionBlockers,
  deriveServiceLedger,
  resolveRecoveryReceipt,
  type RecoveryProvider,
  type TaskBlocker,
} from './rollup.js'
import { parseTaskEvent } from './schema.js'
import type { LedgerStore } from './store.js'
import type {
  AcceptanceVersion,
  Actor,
  DerivedLedger,
  DerivedTask,
  EvidenceRecord,
  TaskEvent,
} from './types.js'

/** 账本服务拒绝错误；code 是稳定的拒绝标识。 */
export class LedgerServiceError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'LedgerServiceError'
    this.code = code
  }
}
/** 证据/完成校验拒绝；携带具体节点原因与 blockers，兼容 LedgerServiceError。 */
export class LedgerRejectionError extends LedgerServiceError {
  readonly taskId: string
  readonly reasons: readonly string[]
  readonly unmetChildren: readonly string[]
  readonly blockers: readonly TaskBlocker[]

  constructor(
    taskId: string,
    reasons: readonly string[],
    unmetChildren: readonly string[] = [],
    blockers: readonly TaskBlocker[] = [],
  ) {
    const unique = [...new Set(reasons)]
    super('evidence-rejected', 'task ' + taskId + ' rejected: ' + (unique.join(', ') || 'rejected'))
    this.name = 'LedgerRejectionError'
    this.taskId = taskId
    this.reasons = unique
    this.unmetChildren = [...unmetChildren]
    this.blockers = blockers.map((blocker) => ({
      taskId: blocker.taskId,
      reasons: [...blocker.reasons],
    }))
  }
}

/** 内部带审计权限拒绝；继承 LedgerServiceError，保持对外 name/code 不变。 */
class AuditedDenial extends LedgerServiceError {}
/** 调用者身份上下文；由宿主可信通道构造，不从输入载荷推断。 */
export interface LedgerCaller {
  id: string
  role: 'main' | 'sub'
  parentId?: string
}

/** 创建任务载荷；任务父节点用 parentTaskId 表达，避免与身份字段 parentId 混淆。 */
export interface CreateTaskInput {
  taskId: string
  parentTaskId?: string | null
  order: number
  title: string
  required: boolean
  acceptance: AcceptanceVersion
}

export interface ReviseAcceptanceInput {
  taskId: string
  acceptance: AcceptanceVersion
}

export interface AssignInput {
  taskId: string
  assignee: Actor
}

export interface ReportProgressInput {
  taskId: string
  note: string
  percent?: number
}

export interface SubmitEvidenceInput {
  taskId: string
  evidence: EvidenceRecord
}

export interface ReportBlockedInput {
  taskId: string
  reason: string
  dependsOn: string[]
}

export interface ReportNeedsRecoveryInput {
  taskId: string
  reason: string
}

export interface RecordCompletionInput {
  taskId: string
  acceptanceVersion: number
  evidenceIds: string[]
}

export interface ReopenInput {
  taskId: string
  reason: string
}

/** 账本服务面；不提供删除、改写或截断历史的方法，也不提供写入 decision/referenced 的方法。 */
export interface TaskLedgerService {
  createTask(caller: LedgerCaller, input: CreateTaskInput): void
  reviseAcceptance(caller: LedgerCaller, input: ReviseAcceptanceInput): void
  assign(caller: LedgerCaller, input: AssignInput): void
  reportProgress(caller: LedgerCaller, input: ReportProgressInput): void
  submitEvidence(caller: LedgerCaller, input: SubmitEvidenceInput): void
  reportBlocked(caller: LedgerCaller, input: ReportBlockedInput): void
  reportNeedsRecovery(caller: LedgerCaller, input: ReportNeedsRecoveryInput): void
  recordCompletion(caller: LedgerCaller, input: RecordCompletionInput): void
  reopen(caller: LedgerCaller, input: ReopenInput): void
  read(): DerivedLedger
}

/** 载荷中禁止出现的身份与恢复证明字段；身份只能来自 caller，恢复证明只能来自受信提供者。 */
const IDENTITY_PAYLOAD_KEYS = new Set([
  'actor',
  'caller',
  'agentId',
  'agent_id',
  'role',
  'parentId',
  'parent_id',
  'recovery',
  'failureEventId',
  'receiptId',
])

interface EventEnvelope {
  seq: number
  id: string
  at: number
  actor: Actor
}
function fail(code: string, message: string): never {
  throw new LedgerServiceError(code, message)
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 解析并快照事件；畸形事件统一包装为 LedgerServiceError。 */
function parseServiceEvent(value: unknown): TaskEvent {
  try {
    return parseTaskEvent(value)
  } catch (error) {
    fail('invalid-input', error instanceof Error ? error.message : String(error))
  }
}

/** 载荷不得携带任何身份字段；发现即拒绝且不写事件。 */
function assertNoIdentityPayload(input: unknown): void {
  if (!isRecord(input)) fail('invalid-input', 'input must be an object')
  for (const key of Object.keys(input)) {
    if (IDENTITY_PAYLOAD_KEYS.has(key)) {
      fail('identity-in-payload', 'identity field is not allowed in payload: ' + key)
    }
  }
}

/** 调用者形状校验；非法角色或空 id 视为未知身份。 */
function assertCaller(caller: LedgerCaller): void {
  if (!isRecord(caller)) fail('unknown-actor', 'caller must be an object')
  if (typeof caller.id !== 'string' || caller.id.trim() === '') {
    fail('unknown-actor', 'caller id must be a non-empty string')
  }
  if (caller.role !== 'main' && caller.role !== 'sub') {
    fail('unknown-actor', 'caller role must be main or sub')
  }
}

/** 账本 main 由第一条 task/created 事件的执行者确定，必须是 main 角色。 */
function findLedgerMain(events: readonly TaskEvent[]): Actor | null {
  const first = events.find((event) => event.type === 'task/created')
  if (!first || first.type !== 'task/created') return null
  if (first.actor.role !== 'main') {
    fail('invalid-ledger', 'first task/created actor must have role main')
  }
  return first.actor
}

/** 校验调用者与账本 main 的绑定关系；空账本只允许 main 初始化。 */
function assertBinding(caller: LedgerCaller, ledgerMain: Actor | null): void {
  if (ledgerMain === null) {
    if (caller.role !== 'main') {
      fail('parent-mismatch', 'sub caller requires an existing ledger main')
    }
    return
  }
  if (caller.role === 'main') {
    if (caller.id !== ledgerMain.id) {
      fail('parent-mismatch', 'main caller id does not match ledger main ' + ledgerMain.id)
    }
    return
  }
  if (caller.parentId !== ledgerMain.id) {
    fail('parent-mismatch', 'sub caller parentId must equal ledger main ' + ledgerMain.id)
  }
}
function hasTask(ledger: DerivedLedger, taskId: unknown): taskId is string {
  return typeof taskId === 'string' && taskId.trim() !== '' && Object.hasOwn(ledger.tasks, taskId)
}
function requireTask(ledger: DerivedLedger, taskId: string): DerivedTask {
  if (!hasTask(ledger, taskId)) {
    fail('task-not-found', 'task does not exist: ' + String(taskId))
  }
  return ledger.tasks[taskId]
}

/** 沿父链向上查找祖先；用于在创建前拒绝成环的父子关系。 */
function hasAncestor(ledger: DerivedLedger, startId: string, ancestorId: string): boolean {
  const seen = new Set<string>()
  let current: string | null = startId
  while (current !== null && !seen.has(current)) {
    if (current === ancestorId) return true
    seen.add(current)
    const task: DerivedTask | undefined = Object.hasOwn(ledger.tasks, current)
      ? ledger.tasks[current]
      : undefined
    current = task ? task.parentId : null
  }
  return false
}

/** 事件信封由服务生成：seq 取当前事件数，id 与 at 由服务生成。 */
function envelope(events: readonly TaskEvent[], caller: LedgerCaller): EventEnvelope {
  return {
    seq: events.length,
    id: randomUUID(),
    at: Date.now(),
    actor: { id: caller.id, role: caller.role },
  }
}

/** 校验载荷身份、调用者形状与 main/sub 绑定；事务调用可传入已读取的 events。 */
function prepare(
  store: LedgerStore,
  caller: LedgerCaller,
  input: unknown,
  events: TaskEvent[] = store.read(),
): { events: TaskEvent[]; ledger: DerivedLedger } {
  assertNoIdentityPayload(input)
  assertCaller(caller)
  const ledger = deriveLedger(events)
  assertBinding(caller, findLedgerMain(events))
  return { events, ledger }
}

/** 追加一条拒绝审计事件并抛出带 code 的拒绝错误；只用于已存在的目标节点。 */
function rejectWithAudit(
  store: LedgerStore,
  events: readonly TaskEvent[],
  caller: LedgerCaller,
  taskId: string,
  attempted: string,
  code: string,
  reason: string,
): never {
  store.append({
    ...envelope(events, caller),
    type: 'attempt/rejected',
    taskId,
    attempted,
    reason,
  })
  throw new AuditedDenial(code, reason)
}

/** 事务内捕获带审计拒绝并作为返回值提交审计，事务结束后再抛出；其他错误原样回滚。 */
function runAuditedTransaction<T>(store: LedgerStore, run: () => T): T {
  const outcome = store.transaction((): T | AuditedDenial => {
    try {
      return run()
    } catch (error) {
      if (error instanceof AuditedDenial) return error
      throw error
    }
  })
  if (outcome instanceof AuditedDenial) throw outcome
  return outcome
}

/** main 专属操作门：sub 发起时拒绝，目标节点存在则追加审计事件。 */
function requireMain(
  store: LedgerStore,
  events: readonly TaskEvent[],
  ledger: DerivedLedger,
  caller: LedgerCaller,
  taskId: string,
  attempted: string,
): void {
  if (caller.role === 'main') return
  const reason = 'main-only operation ' + attempted + ' rejected for sub ' + caller.id
  if (hasTask(ledger, taskId)) {
    rejectWithAudit(store, events, caller, taskId, attempted, 'forbidden', reason)
  }
  fail('forbidden', reason)
}

/** sub 只能写当前指派给自己的节点；越权时追加审计事件。 */
function requireScope(
  store: LedgerStore,
  events: readonly TaskEvent[],
  task: DerivedTask,
  caller: LedgerCaller,
  attempted: string,
): void {
  if (caller.role === 'main') return
  if (task.assignee?.id === caller.id && task.assignee.role === caller.role) return
  const reason = 'task ' + task.id + ' is not assigned to sub ' + caller.id
  rejectWithAudit(store, events, caller, task.id, attempted, 'not-assigned', reason)
}

/** 越权创建时把审计挂到已存在的节点：优先父任务，其次第一个根任务；空账本无可挂节点。 */
function createAuditTarget(ledger: DerivedLedger, parentTaskId: string | null | undefined): string {
  if (typeof parentTaskId === 'string' && hasTask(ledger, parentTaskId)) return parentTaskId
  return ledger.roots[0] ?? ''
}
function createTask(store: LedgerStore, caller: LedgerCaller, input: CreateTaskInput): void {
  const { events, ledger } = prepare(store, caller, input)
  requireMain(
    store,
    events,
    ledger,
    caller,
    createAuditTarget(ledger, input.parentTaskId),
    'createTask',
  )
  const taskId = input.taskId
  if (typeof taskId !== 'string' || taskId.trim() === '') {
    fail('invalid-input', 'taskId must be a non-empty string')
  }
  const parentId = input.parentTaskId ?? null
  if (parentId !== null && (typeof parentId !== 'string' || parentId.trim() === '')) {
    fail('invalid-input', 'parentTaskId must be a non-empty string or null')
  }
  if (parentId !== null) {
    if (!hasTask(ledger, parentId)) {
      fail('parent-not-found', 'parent task does not exist: ' + parentId)
    }
    if (hasAncestor(ledger, parentId, taskId)) {
      fail('cycle', 'task ' + taskId + ' would create a parent cycle')
    }
  }
  if (hasTask(ledger, taskId)) fail('task-exists', 'task already exists: ' + taskId)
  const rootId = parentId === null ? taskId : ledger.tasks[parentId].rootId
  store.append({
    ...envelope(events, caller),
    type: 'task/created',
    taskId,
    parentId,
    rootId,
    order: input.order,
    title: input.title,
    required: input.required,
    acceptance: input.acceptance,
  })
}
function reviseAcceptance(
  store: LedgerStore,
  caller: LedgerCaller,
  input: ReviseAcceptanceInput,
): void {
  const { events, ledger } = prepare(store, caller, input)
  requireMain(store, events, ledger, caller, input.taskId, 'reviseAcceptance')
  const task = requireTask(ledger, input.taskId)
  const next = input.acceptance
  if (
    !isRecord(next) ||
    typeof next.version !== 'number' ||
    typeof next.parentVersion !== 'number' ||
    next.version !== task.acceptance.version + 1 ||
    next.parentVersion !== task.acceptance.version
  ) {
    fail('invalid-acceptance', 'acceptance revision must follow version ' + task.acceptance.version)
  }
  if (typeof next.reason !== 'string' || next.reason.trim() === '') {
    fail('invalid-acceptance', 'acceptance revision reason must be a non-empty string')
  }
  store.append({
    ...envelope(events, caller),
    type: 'acceptance/revised',
    taskId: task.id,
    acceptance: input.acceptance,
  })
}
function assign(store: LedgerStore, caller: LedgerCaller, input: AssignInput): void {
  const { events, ledger } = prepare(store, caller, input)
  requireMain(store, events, ledger, caller, input.taskId, 'assign')
  const task = requireTask(ledger, input.taskId)
  store.append({
    ...envelope(events, caller),
    type: 'task/assigned',
    taskId: task.id,
    assignee: input.assignee,
  })
}
function reportProgress(
  store: LedgerStore,
  caller: LedgerCaller,
  input: ReportProgressInput,
): void {
  const { events, ledger } = prepare(store, caller, input)
  const task = requireTask(ledger, input.taskId)
  requireScope(store, events, task, caller, 'reportProgress')
  const base = {
    ...envelope(events, caller),
    type: 'progress/reported' as const,
    taskId: task.id,
    note: input.note,
  }
  store.append(input.percent === undefined ? base : { ...base, percent: input.percent })
}
function submitEvidence(
  store: LedgerStore,
  caller: LedgerCaller,
  input: SubmitEvidenceInput,
  provider?: RecoveryProvider,
): void {
  runAuditedTransaction(store, () => {
    const current = store.read()
    const { events, ledger } = prepare(store, caller, input, current)
    const task = requireTask(ledger, input.taskId)
    requireScope(store, events, task, caller, 'submitEvidence')
    // 提交证据只登记证据，绝不自动追加完成事件。
    const event = parseServiceEvent({
      ...envelope(events, caller),
      type: 'evidence/submitted',
      taskId: task.id,
      evidence: input.evidence,
    }) as Extract<TaskEvent, { type: 'evidence/submitted' }>
    if (provider) {
      const check = validateEvidenceSubmission(current, event, provider)
      if (!check.ok) {
        throw new LedgerRejectionError(
          task.id,
          check.reasons,
          [],
          [{ taskId: task.id, reasons: check.reasons }],
        )
      }
    } else {
      const currentTask = requireTask(deriveLedger(current), task.id)
      if (event.evidence.acceptanceVersion !== currentTask.acceptance.version) {
        throw new LedgerRejectionError(
          task.id,
          ['acceptance-version'],
          [],
          [{ taskId: task.id, reasons: ['acceptance-version'] }],
        )
      }
    }
    store.append(event)
    return event
  })
}
function reportBlocked(store: LedgerStore, caller: LedgerCaller, input: ReportBlockedInput): void {
  const { events, ledger } = prepare(store, caller, input)
  const task = requireTask(ledger, input.taskId)
  requireScope(store, events, task, caller, 'reportBlocked')
  store.append({
    ...envelope(events, caller),
    type: 'task/blocked',
    taskId: task.id,
    reason: input.reason,
    dependsOn: input.dependsOn,
  })
}
function reportNeedsRecovery(
  store: LedgerStore,
  caller: LedgerCaller,
  input: ReportNeedsRecoveryInput,
): void {
  const { events, ledger } = prepare(store, caller, input)
  const task = requireTask(ledger, input.taskId)
  requireScope(store, events, task, caller, 'reportNeedsRecovery')
  const base = envelope(events, caller)
  store.append({
    ...base,
    id: 'manual.' + base.id,
    type: 'task/needs-recovery',
    taskId: task.id,
    reason: input.reason,
  })
}
function recordCompletion(
  store: LedgerStore,
  caller: LedgerCaller,
  input: RecordCompletionInput,
  provider?: RecoveryProvider,
): void {
  runAuditedTransaction(store, () => {
    const current = store.read()
    const { events, ledger } = prepare(store, caller, input, current)
    requireMain(store, events, ledger, caller, input.taskId, 'recordCompletion')
    const task = requireTask(ledger, input.taskId)
    const event = parseServiceEvent({
      ...envelope(events, caller),
      type: 'task/accepted',
      taskId: task.id,
      acceptanceVersion: input.acceptanceVersion,
      evidenceIds: input.evidenceIds,
    }) as Extract<TaskEvent, { type: 'task/accepted' }>
    const currentLedger = deriveServiceLedger(current, provider)
    const result = collectCompletionBlockers(
      currentLedger,
      task.id,
      event.acceptanceVersion,
      event.evidenceIds,
    )
    if (!result.ok) {
      throw new LedgerRejectionError(task.id, result.reasons, result.unmetChildren, result.blockers)
    }
    store.append(event)
    return event
  })
}
function reopen(
  store: LedgerStore,
  caller: LedgerCaller,
  input: ReopenInput,
  provider?: RecoveryProvider,
): void {
  runAuditedTransaction(store, () => {
    const current = store.read()
    const { events, ledger } = prepare(store, caller, input, current)
    requireMain(store, events, ledger, caller, input.taskId, 'reopen')
    const task = requireTask(ledger, input.taskId)
    if (typeof input.reason !== 'string' || input.reason.trim() === '') {
      fail('invalid-input', 'reopen reason must be a non-empty string')
    }
    const base = {
      ...envelope(events, caller),
      type: 'task/reopened' as const,
      taskId: task.id,
      reason: input.reason,
    }
    const recovery = resolveRecoveryReceipt(provider, task)
    const event = parseServiceEvent(recovery ? { ...base, recovery } : base)
    store.append(event)
    return event
  })
}

/** 仅宿主决定服务可调用的引用落账入口；不加入模型可调用的十方法服务面。 */
export function recordHumanDecisionReference(
  store: LedgerStore,
  caller: LedgerCaller,
  input: unknown,
  errorFactory: (code: string, message: string) => Error,
): void {
  recordHostDecisionReference(store, caller, input, errorFactory)
}

/** 创建绑定到指定存储的账本服务；服务对象只暴露规定的十个方法。 */
export function createTaskLedgerService(
  store: LedgerStore,
  provider?: RecoveryProvider,
): TaskLedgerService {
  return {
    createTask: (caller, input) => createTask(store, caller, input),
    reviseAcceptance: (caller, input) => reviseAcceptance(store, caller, input),
    assign: (caller, input) => assign(store, caller, input),
    reportProgress: (caller, input) => reportProgress(store, caller, input),
    submitEvidence: (caller, input) => submitEvidence(store, caller, input, provider),
    reportBlocked: (caller, input) => reportBlocked(store, caller, input),
    reportNeedsRecovery: (caller, input) => reportNeedsRecovery(store, caller, input),
    recordCompletion: (caller, input) => recordCompletion(store, caller, input, provider),
    reopen: (caller, input) => reopen(store, caller, input, provider),
    read: () => deriveServiceLedger(store.read(), provider),
  }
}
