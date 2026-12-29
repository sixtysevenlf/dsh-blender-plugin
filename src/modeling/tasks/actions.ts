/** 任务账本 host-local 控制动作：先核对绑定/归属再核对版本，同事务写入，错误回滚后映射。 */
import { randomUUID } from 'node:crypto'
import type {
  OperatorArtifact,
  OperatorCaller,
  OperatorContext,
  OperatorDomainResult,
  OperatorHandler,
  OperatorRole,
} from '../operators/types.js'
import { createEvidenceLedger } from './evidence.js'
import { LedgerServiceError, type LedgerCaller, type TaskLedgerService } from './service.js'
import type { RecoveryProvider } from './rollup.js'
import type { LedgerStore } from './store.js'
import type {
  AcceptanceVersion,
  Actor,
  DerivedLedger,
  DerivedTask,
  EvidenceRecord,
  ResourceKind,
  ResourceStamp,
  TaskBudget,
  TaskRequirements,
} from './types.js'

/** 受信调用绑定注入的账本会话；caller 已由宿主按首创建 main 与 sub.parentId 绑定。 */
export interface TaskActionSession {
  store: LedgerStore
  caller: LedgerCaller
  provider: RecoveryProvider
  canAssign: (id: string) => boolean
}

/** 3.7 从真实调用上下文构造 TaskActionSession 的唯一入口；本模块不读取模型身份。 */
export type WithTaskSession = (
  caller: OperatorCaller,
  run: (session: TaskActionSession) => OperatorDomainResult,
) => OperatorDomainResult

/** 面向 Operator 的投影与失败封装由 descriptors.ts 注入，避免循环依赖。 */
export interface TaskActionPresenter {
  read(task: DerivedTask, role: OperatorRole): OperatorDomainResult
  write(
    task: DerivedTask,
    role: OperatorRole,
    targetVersion: number,
    affectedVersion: number,
    artifacts?: OperatorArtifact[],
  ): OperatorDomainResult
  failure(code: string): OperatorDomainResult
  errorCode(op: TaskActionOp, error: unknown): string | null
}

type ActionArgs = Readonly<Record<string, unknown>>
type TaskActionOutcome =
  | { kind: 'read'; task: DerivedTask }
  | {
      kind: 'write'
      task: DerivedTask
      targetVersion: number
      affectedVersion: number
      artifacts?: OperatorArtifact[]
    }
type TaskActionImplementation = (args: ActionArgs, session: TaskActionSession) => TaskActionOutcome

const OPAQUE_ID = /^[A-Za-z0-9._:-]+$/
const RESOURCE_KINDS = new Set<ResourceKind>([
  'object',
  'mesh',
  'material',
  'modifier',
  'node_tree',
  'scene_setting',
])
/** 缺受信源时的显式不可用适配：所有查询返回 undefined，绝不从调用入参建档。 */
const UNAVAILABLE_PROVIDER: RecoveryProvider = Object.freeze({
  resolveEvidence: () => undefined,
  currentResource: () => undefined,
  currentRuleVersion: () => undefined,
})

class ActionRejection extends Error {
  readonly code: string

  constructor(code: string) {
    super(code)
    this.name = 'ActionRejection'
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function parseTaskId(value: unknown): string {
  const text = readText(value)
  if (text === null || !OPAQUE_ID.test(text)) throw new ActionRejection('invalid_params')
  return text
}

function parseTaskTarget(args: ActionArgs): { taskId: string; version: number } {
  const taskId = parseTaskId(args.task_id)
  const version = args.acceptance_version
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    throw new ActionRejection('invalid_params')
  }
  return { taskId, version }
}

function isTrustedProvider(provider: unknown): provider is RecoveryProvider {
  return (
    isRecord(provider) &&
    typeof provider.resolveEvidence === 'function' &&
    typeof provider.currentResource === 'function' &&
    typeof provider.currentRuleVersion === 'function'
  )
}

function serviceFor(session: TaskActionSession): TaskLedgerService {
  const provider = isTrustedProvider(session.provider) ? session.provider : UNAVAILABLE_PROVIDER
  return createEvidenceLedger(session.store, provider)
}

function requireTrustedProvider(session: TaskActionSession): void {
  if (!isTrustedProvider(session.provider)) {
    throw new ActionRejection('modeling_evidence_missing')
  }
}

function assertCallerBinding(caller: LedgerCaller, ledger: DerivedLedger): void {
  const first = ledger.events.find((event) => event.type === 'task/created')
  if (!first || first.type !== 'task/created') {
    if (caller.role !== 'main') throw new ActionRejection('scope_forbidden')
    return
  }
  const mainId = first.actor.id
  if (caller.role === 'main') {
    if (caller.id !== mainId) throw new ActionRejection('scope_forbidden')
    return
  }
  if (caller.parentId !== mainId) throw new ActionRejection('scope_forbidden')
}

function loadAuthorizedTask(
  service: TaskLedgerService,
  caller: LedgerCaller,
  taskId: string,
): DerivedTask {
  const ledger = service.read()
  assertCallerBinding(caller, ledger)
  const task = Object.hasOwn(ledger.tasks, taskId) ? ledger.tasks[taskId] : undefined
  if (!task) throw new ActionRejection('modeling_task_missing')
  return task
}

function loadMainTask(
  service: TaskLedgerService,
  caller: LedgerCaller,
  taskId: string,
): DerivedTask {
  if (caller.role !== 'main') throw new ActionRejection('scope_forbidden')
  return loadAuthorizedTask(service, caller, taskId)
}

function requireVersion(task: DerivedTask, version: number): void {
  if (task.acceptance.version !== version) throw new ActionRejection('modeling_task_stale')
}

function isAssignedTo(task: DerivedTask, caller: LedgerCaller): boolean {
  return (
    task.assignee !== null && task.assignee.id === caller.id && task.assignee.role === caller.role
  )
}

function cloneRequirements(requirements: TaskRequirements): TaskRequirements {
  return {
    goal: requirements.goal,
    constraints: requirements.constraints,
    delivery: requirements.delivery,
    acceptance: requirements.acceptance,
    parameters: requirements.parameters,
    budgets: requirements.budgets.map((budget) => ({
      kind: budget.kind,
      metric: budget.metric,
      unit: budget.unit,
      scope: budget.scope,
      limit: budget.limit,
      source: budget.source,
    })),
  }
}

function readBudgets(value: unknown): TaskBudget[] | null {
  if (!Array.isArray(value)) return null
  const budgets: TaskBudget[] = []
  for (const entry of value) {
    if (!isRecord(entry)) return null
    const kind = entry.kind
    const metric = readText(entry.metric)
    const unit = readText(entry.unit)
    const scope = readText(entry.scope)
    const limit = entry.limit
    const source = readText(entry.source)
    if (kind !== 'hard' && kind !== 'planned') return null
    if (!metric || !unit || !scope || !source) return null
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0 || Object.is(limit, -0)) {
      return null
    }
    budgets.push({ kind, metric, unit, scope, limit, source })
  }
  return budgets
}

function readRequirements(value: unknown): TaskRequirements | null {
  if (!isRecord(value)) return null
  const goal = readText(value.goal)
  const constraints = readText(value.constraints)
  const delivery = readText(value.delivery)
  const acceptance = readText(value.acceptance)
  const parameters = readText(value.parameters)
  const budgets = readBudgets(value.budgets)
  if (!goal || !constraints || !delivery || !acceptance || !parameters || !budgets) return null
  return { goal, constraints, delivery, acceptance, parameters, budgets }
}

function isResourceKind(value: unknown): value is ResourceKind {
  return typeof value === 'string' && RESOURCE_KINDS.has(value as ResourceKind)
}

function readRevisionVector(value: unknown): ResourceStamp[] | null {
  if (!Array.isArray(value)) return null
  const stamps: ResourceStamp[] = []
  for (const entry of value) {
    if (!isRecord(entry)) return null
    const resourceId = readText(entry.id)
    const kind = entry.kind
    const revision = entry.revision
    const generation = entry.generation
    if (!resourceId || !isResourceKind(kind)) return null
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
      return null
    }
    if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0) {
      return null
    }
    stamps.push({ resourceId, revision, kind, generation })
  }
  return stamps
}

function readEvidenceInput(value: unknown, version: number): EvidenceRecord | null {
  if (!isRecord(value)) return null
  const id = readText(value.id)
  const kind = value.kind
  const reference = readText(value.reference)
  const digest = readText(value.content_sha256)
  const ruleVersion = readText(value.rule_version)
  const coverage = value.coverage
  const resources = readRevisionVector(value.revision_vector)
  if (!id || !reference || !digest || !ruleVersion || !resources) return null
  if (kind !== 'observation' && kind !== 'artifact' && kind !== 'receipt' && kind !== 'image') {
    return null
  }
  if (coverage !== 'complete' && coverage !== 'partial' && coverage !== 'unavailable') return null
  return {
    id,
    kind,
    ref: reference,
    digest,
    resources,
    ruleVersion,
    acceptanceVersion: version,
    coverage,
  }
}

function readEvidenceIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const ids: string[] = []
  for (const entry of value) {
    const id = readText(entry)
    if (id === null || !OPAQUE_ID.test(id)) return null
    ids.push(id)
  }
  return ids
}

function nextSiblingOrder(ledger: DerivedLedger, parentId: string | null): number {
  let max = -1
  for (const task of Object.values(ledger.tasks)) {
    if (task.parentId === parentId && task.order > max) max = task.order
  }
  return max + 1
}

function resolveAssignee(session: TaskActionSession, id: string): Actor {
  if (session.caller.role === 'main' && id === session.caller.id) return { id, role: 'main' }
  try {
    if (session.canAssign(id) === true) return { id, role: 'sub' }
  } catch {
    /* 受信判定异常按拒绝处理 */
  }
  throw new ActionRejection('scope_forbidden')
}

function writeOutcome(
  service: TaskLedgerService,
  taskId: string,
  targetVersion: number,
  affectedVersion: number,
  artifacts?: OperatorArtifact[],
): TaskActionOutcome {
  const ledger = service.read()
  const task = Object.hasOwn(ledger.tasks, taskId) ? ledger.tasks[taskId] : undefined
  if (!task) throw new ActionRejection('modeling_task_missing')
  return {
    kind: 'write',
    task,
    targetVersion,
    affectedVersion,
    ...(artifacts ? { artifacts } : {}),
  }
}

function executeRead(args: ActionArgs, session: TaskActionSession): TaskActionOutcome {
  const taskId = parseTaskId(args.task_id)
  const service = serviceFor(session)
  const ledger = service.read()
  assertCallerBinding(session.caller, ledger)
  const task = Object.hasOwn(ledger.tasks, taskId) ? ledger.tasks[taskId] : undefined
  if (!task) throw new ActionRejection('modeling_task_missing')
  if (session.caller.role === 'sub' && !isAssignedTo(task, session.caller)) {
    throw new ActionRejection('scope_forbidden')
  }
  return { kind: 'read', task }
}

function executeCreate(args: ActionArgs, session: TaskActionSession): TaskActionOutcome {
  const requirements = readRequirements(args.requirements)
  if (!requirements) throw new ActionRejection('invalid_params')
  const parentId = args.parent_id === undefined ? null : parseTaskId(args.parent_id)
  const mandatory = args.mandatory
  if (mandatory !== undefined && typeof mandatory !== 'boolean') {
    throw new ActionRejection('invalid_params')
  }
  const required = mandatory === undefined ? true : mandatory
  const service = serviceFor(session)
  const ledger = service.read()
  const taskId = randomUUID()
  const acceptance: AcceptanceVersion = {
    version: 1,
    criteria: [requirements.acceptance],
    source: 'main-decision',
    reason: requirements.acceptance,
    parentVersion: null,
    requirements: cloneRequirements(requirements),
  }
  service.createTask(session.caller, {
    taskId,
    parentTaskId: parentId,
    order: nextSiblingOrder(ledger, parentId),
    title: requirements.goal,
    required,
    acceptance,
  })
  return writeOutcome(service, taskId, 1, 1)
}

function executeAssign(args: ActionArgs, session: TaskActionSession): TaskActionOutcome {
  const { taskId, version } = parseTaskTarget(args)
  const assigneeId = parseTaskId(args.assignee)
  const service = serviceFor(session)
  const task = loadMainTask(service, session.caller, taskId)
  requireVersion(task, version)
  const assignee = resolveAssignee(session, assigneeId)
  service.assign(session.caller, { taskId, assignee })
  return writeOutcome(service, taskId, version, version)
}

function executeProgress(args: ActionArgs, session: TaskActionSession): TaskActionOutcome {
  const { taskId, version } = parseTaskTarget(args)
  const state = args.state
  const note = readText(args.note)
  if (state !== 'in_progress' && state !== 'blocked' && state !== 'needs_recovery') {
    throw new ActionRejection('invalid_params')
  }
  if (note === null) throw new ActionRejection('invalid_params')
  const service = serviceFor(session)
  const task = loadAuthorizedTask(service, session.caller, taskId)
  const run = (): void => {
    if (state === 'in_progress') service.reportProgress(session.caller, { taskId, note })
    else if (state === 'blocked') {
      service.reportBlocked(session.caller, { taskId, reason: note, dependsOn: [] })
    } else service.reportNeedsRecovery(session.caller, { taskId, reason: note })
  }
  if (session.caller.role === 'sub' && !isAssignedTo(task, session.caller)) {
    run()
    throw new ActionRejection('scope_forbidden')
  }
  requireVersion(task, version)
  run()
  return writeOutcome(service, taskId, version, version)
}

function executeEvidence(args: ActionArgs, session: TaskActionSession): TaskActionOutcome {
  const { taskId, version } = parseTaskTarget(args)
  const evidence = readEvidenceInput(args.evidence, version)
  if (!evidence) throw new ActionRejection('invalid_params')
  const service = serviceFor(session)
  const task = loadAuthorizedTask(service, session.caller, taskId)
  if (session.caller.role === 'sub' && !isAssignedTo(task, session.caller)) {
    service.submitEvidence(session.caller, { taskId, evidence })
    throw new ActionRejection('scope_forbidden')
  }
  requireVersion(task, version)
  requireTrustedProvider(session)
  service.submitEvidence(session.caller, { taskId, evidence })
  const artifact: OperatorArtifact = {
    id: evidence.id,
    kind: evidence.kind,
    reference: evidence.ref,
  }
  return writeOutcome(service, taskId, version, version, [artifact])
}

function executeComplete(args: ActionArgs, session: TaskActionSession): TaskActionOutcome {
  const { taskId, version } = parseTaskTarget(args)
  const evidenceIds = readEvidenceIds(args.evidence_ids)
  if (!evidenceIds) throw new ActionRejection('invalid_params')
  const service = serviceFor(session)
  const task = loadMainTask(service, session.caller, taskId)
  requireVersion(task, version)
  requireTrustedProvider(session)
  service.recordCompletion(session.caller, { taskId, acceptanceVersion: version, evidenceIds })
  return writeOutcome(service, taskId, version, version)
}

function executeReopen(args: ActionArgs, session: TaskActionSession): TaskActionOutcome {
  const { taskId, version } = parseTaskTarget(args)
  const reason = readText(args.reason)
  if (reason === null) throw new ActionRejection('invalid_params')
  const service = serviceFor(session)
  const task = loadMainTask(service, session.caller, taskId)
  requireVersion(task, version)
  service.reopen(session.caller, { taskId, reason })
  return writeOutcome(service, taskId, version, version)
}

function executeRevise(args: ActionArgs, session: TaskActionSession): TaskActionOutcome {
  const { taskId, version } = parseTaskTarget(args)
  const requirements = readRequirements(args.requirements)
  const reason = readText(args.reason)
  const sourceText = readText(args.source)
  if (!requirements || reason === null || sourceText === null) {
    throw new ActionRejection('invalid_params')
  }
  const service = serviceFor(session)
  const task = loadMainTask(service, session.caller, taskId)
  requireVersion(task, version)
  const nextVersion = task.acceptance.version + 1
  if (!Number.isSafeInteger(nextVersion)) throw new ActionRejection('invalid_params')
  const acceptance: AcceptanceVersion = {
    version: nextVersion,
    criteria: [requirements.acceptance],
    source: 'main-decision',
    reason,
    parentVersion: task.acceptance.version,
    requirements: cloneRequirements(requirements),
    sourceText,
  }
  service.reviseAcceptance(session.caller, { taskId, acceptance })
  return writeOutcome(service, taskId, version, nextVersion)
}

/** 单一 op→实现表：TaskActionOp 由此派生，避免类型枚举、switch 与 handler 表重复。 */
const TASK_ACTION_IMPLEMENTATIONS = {
  modeling_task_read: executeRead,
  modeling_task_create: executeCreate,
  modeling_task_assign: executeAssign,
  modeling_task_progress: executeProgress,
  modeling_task_evidence: executeEvidence,
  modeling_task_complete: executeComplete,
  modeling_task_reopen: executeReopen,
  modeling_task_revise: executeRevise,
} satisfies Record<string, TaskActionImplementation>

export type TaskActionOp = keyof typeof TASK_ACTION_IMPLEMENTATIONS

function readCaller(context: OperatorContext): OperatorCaller | null {
  const raw: unknown = context.caller
  if (!isRecord(raw)) return null
  const id = raw.id
  const role = raw.role
  if (typeof id !== 'string' || id.trim() === '') return null
  if (role !== 'main' && role !== 'sub') return null
  return { id, role }
}

function errorCodeFor(
  op: TaskActionOp,
  error: unknown,
  presenter: TaskActionPresenter,
): string | null {
  if (error instanceof ActionRejection) return error.code
  return presenter.errorCode(op, error)
}

function isAuditedRejection(store: LedgerStore, before: number, error: unknown): boolean {
  if (!(error instanceof LedgerServiceError)) return false
  const events = store.read()
  if (events.length <= before) return false
  return events.slice(before).some((event) => event.type === 'attempt/rejected')
}

function presentOutcome(
  outcome: TaskActionOutcome,
  presenter: TaskActionPresenter,
  role: OperatorRole,
): OperatorDomainResult {
  if (outcome.kind === 'read') return presenter.read(outcome.task, role)
  return presenter.write(
    outcome.task,
    role,
    outcome.targetVersion,
    outcome.affectedVersion,
    outcome.artifacts,
  )
}

function runInSession(
  op: TaskActionOp,
  implementation: TaskActionImplementation,
  args: ActionArgs,
  caller: OperatorCaller,
  session: TaskActionSession,
  presenter: TaskActionPresenter,
): OperatorDomainResult {
  if (session.caller.id !== caller.id || session.caller.role !== caller.role) {
    return presenter.failure('scope_forbidden')
  }
  try {
    return session.store.transaction(() => {
      const before = session.store.read().length
      try {
        return presentOutcome(implementation(args, session), presenter, caller.role)
      } catch (error) {
        if (isAuditedRejection(session.store, before, error)) {
          const code = errorCodeFor(op, error, presenter)
          if (code !== null) return presenter.failure(code)
        }
        throw error
      }
    })
  } catch (error) {
    const code = errorCodeFor(op, error, presenter)
    return presenter.failure(code ?? 'invalid_params')
  }
}

function runTaskAction(
  op: TaskActionOp,
  implementation: TaskActionImplementation,
  args: ActionArgs,
  context: OperatorContext,
  withSession: WithTaskSession,
  presenter: TaskActionPresenter,
): OperatorDomainResult {
  const caller = readCaller(context)
  if (!caller) return presenter.failure('caller_identity_required')
  try {
    return withSession(caller, (session) =>
      runInSession(op, implementation, args, caller, session, presenter),
    )
  } catch {
    return presenter.failure('caller_identity_required')
  }
}

/** 已实现的 handler 集合；注册表只按生成描述与这里的交集暴露动作。 */
export function createTaskActionHandlers(
  withSession: WithTaskSession,
  presenter: TaskActionPresenter,
): Record<TaskActionOp, OperatorHandler> {
  const handlers = {} as Record<TaskActionOp, OperatorHandler>
  for (const op of Object.keys(TASK_ACTION_IMPLEMENTATIONS) as TaskActionOp[]) {
    const implementation = TASK_ACTION_IMPLEMENTATIONS[op]
    handlers[op] = (args, context) =>
      runTaskAction(op, implementation, args, context, withSession, presenter)
  }
  return handlers
}
