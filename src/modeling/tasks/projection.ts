/**
 * 3.8 只读任务投影：把权威派生账本转成稳定、可序列化的展示快照。
 * 纯函数，不读写存储；所有对外文本去除密钥、服务器绝对路径与大附件内容。
 */
import { createHash } from 'node:crypto'
import type {
  AcceptanceVersion,
  Actor,
  DerivedEvidence,
  DerivedLedger,
  DerivedTask,
  EvidenceCoverage,
  ResourceStamp,
  StaleReason,
  TaskEvent,
  TaskRequirements,
} from './types.js'
import { projectTaskDelivery, summarizeDeliveryGate } from './delivery-gate.js'
import type { DeliveryProjectionContext } from './delivery-gate.js'
export const PROJECTION_SCHEMA_VERSION = 1 as const
const DEFAULT_MAX_TEXT = 240
const ID_MAX = 96
const REF_MAX = 200
const SHORT_MAX = 120
const REVISION_RE = /^[0-9a-f]{64}$/
export type ProjectionCursor = { version: 1; seq: number; revision: string }
export type TaskProjectionScope = {
  profile: string
  sessionId: string
  rootId: string
  taskId?: string
}
export type ProjectionActor = { id: string; role: 'main' | 'sub' }
export type ProjectionStatus =
  'done' | 'stale_done' | 'blocked' | 'needs_recovery' | 'in_progress' | 'pending'
export type ProjectionEvidence = {
  id: string
  kind: string
  ref: string
  digest: string | null
  resources: ResourceStamp[]
  ruleVersion: string
  acceptanceVersion: number
  coverage: EvidenceCoverage | null
  fresh: boolean
  staleReasons: StaleReason[]
  submittedBy: ProjectionActor | null
  submittedAt: number | null
  seq: number | null
}
export type ProjectionAcceptance = {
  version: number
  source: 'user-request' | 'main-decision'
  reason: string
  parentVersion: number | null
  criteria: string[]
  requirements: TaskRequirements | null
  sourceText: string | null
  historyVersions: number[]
}
export type ProjectionTaskNode = {
  id: string
  parentId: string | null
  rootId: string
  order: number
  title: string
  required: boolean
  status: ProjectionStatus
  done: boolean
  staleDone: boolean
  blocked: boolean
  needsRecovery: boolean
  staleReasons: StaleReason[]
  unmetChildren: string[]
  assignee: ProjectionActor | null
  acceptance: ProjectionAcceptance
  progress: {
    note: string
    percent: number | null
    at: number
    actor: ProjectionActor
    seq: number
  } | null
  blockers: {
    blocked: boolean
    blockedReason: string | null
    dependsOn: string[]
    needsRecovery: boolean
    recoveryReason: string | null
    unmetChildren: string[]
    staleReasons: StaleReason[]
  }
  evidence: ProjectionEvidence[]
  completion: {
    acceptanceVersion: number
    evidenceIds: string[]
    at: number
    actor: ProjectionActor
    seq: number
  } | null
  reopened: { seq: number; at: number; actor: ProjectionActor; reason: string } | null
  delivery: ReturnType<typeof projectTaskDelivery>
  children: ProjectionTaskNode[]
}
export type ProjectionEvent = {
  seq: number
  id: string
  type: TaskEvent['type']
  at: number
  actor: ProjectionActor
  taskId: string | null
  [detail: string]: unknown
}
export type TaskProjectionSnapshot = {
  schemaVersion: typeof PROJECTION_SCHEMA_VERSION
  scope: { profile: string; sessionId: string; rootId: string; taskId: string | null }
  cursor: ProjectionCursor
  roots: string[]
  tree: ProjectionTaskNode[]
  events: ProjectionEvent[]
  resourceRevisions: Record<string, number>
  summary: Record<string, number>
  deliveryGate: ReturnType<typeof summarizeDeliveryGate>
}
export type ProjectionBuildOptions = { delivery?: DeliveryProjectionContext }
export type SnapshotRelation =
  'initial' | 'newer' | 'freshness-changed' | 'same' | 'stale' | 'scope-mismatch'
const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bdata:[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;[a-z0-9=._-]+)*,[^\s"'<>]+/gi, '[attachment]'],
  [/\bfile:\/\/[^\s"'<>|]*/gi, '[path]'],
  [/[A-Za-z0-9+/=_-]{120,}/g, '[content]'],
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[secret]@'],
  [
    /([?&][a-z0-9_-]*(?:key|token|secret|password|passwd|pwd|sig|signature|credential|session|policy|expires)=)[^&#\s"'<>]*/gi,
    '$1[secret]',
  ],
  [
    /((?:[a-z0-9_-]*(?:api[_-]?key|token|secret|password|passwd|pwd|signature)[a-z0-9_-]*)\s*[:=]\s*)[^\s&,;]+/gi,
    '$1[secret]',
  ],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[secret]'],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[secret]'],
  [/(?:\.\.[\\/]){2,}[^\s"'<>|]*/g, '[path]'],
]
const PATH_START = /[A-Za-z]:[\\/]|\\\\|\//g
const PATH_BEFORE = /[\s([{'=`，。；：、（]/
const PATH_DELIMITERS = new Set('\n\r\t"\'<>|,;，；。：！？!?、')
const PATH_PLACEHOLDERS = ['[secret]', '[path]', '[attachment]', '[content]']
const PATH_EXTENSION = /^[^\s/\\]*\.[A-Za-z0-9]{1,8}$/
function scanPathTokenEnd(text: string, index: number, driveColon: number): number {
  let cursor = index
  while (cursor < text.length) {
    const ch = text[cursor] as string
    if (ch === ' ' || ch === '\t' || PATH_DELIMITERS.has(ch)) break
    if (ch === ':' && cursor !== driveColon) break
    if (ch === '[' && PATH_PLACEHOLDERS.some((token) => text.startsWith(token, cursor))) break
    cursor += 1
  }
  return cursor
}
function readPathToken(text: string, index: number): { start: number; end: number } | null {
  let cursor = index
  while (cursor < text.length && (text[cursor] === ' ' || text[cursor] === '\t')) cursor += 1
  if (cursor >= text.length || PATH_DELIMITERS.has(text[cursor] as string)) return null
  if (PATH_PLACEHOLDERS.some((token) => text.startsWith(token, cursor))) return null
  const end = scanPathTokenEnd(text, cursor, -1)
  return end > cursor ? { start: cursor, end } : null
}
function findPathEnd(text: string, start: number): number {
  const drive = /^[A-Za-z]:[\\/]/.test(text.slice(start, start + 3))
  let end = scanPathTokenEnd(text, start, drive ? start + 1 : -1)
  let last = end
  while (end > start && end < text.length) {
    const token = readPathToken(text, end)
    if (!token) break
    const value = text.slice(token.start, token.end)
    if (value.includes('/') || value.includes('\\') || PATH_EXTENSION.test(value)) {
      last = token.end
    }
    end = token.end
  }
  return last
}
function redactPaths(text: string): string {
  let out = ''
  let kept = 0
  let search = 0
  while (search < text.length) {
    PATH_START.lastIndex = search
    const match = PATH_START.exec(text)
    if (!match) break
    const start = match.index
    search = start + 1
    if (start > 0 && !PATH_BEFORE.test(text[start - 1] ?? '')) continue
    if (match[0] === '/' && (start + 1 >= text.length || /\s/.test(text[start + 1] as string))) {
      continue
    }
    const end = findPathEnd(text, start)
    if (end <= start) continue
    out += text.slice(kept, start) + '[path]'
    kept = end
    search = end
  }
  return out + text.slice(kept)
}
/** 去除密钥、URL 凭据/查询密钥、绝对路径与大段附件内容后按上限截断。 */
export function redactProjectionText(value: string, max = DEFAULT_MAX_TEXT): string {
  let text = value
  for (const [pattern, replacement] of SECRET_PATTERNS) text = text.replace(pattern, replacement)
  text = redactPaths(text)
  return text.length > max ? text.slice(0, max) + '…' : text
}
function makeIdSanitizer(): (value: string) => string {
  const cache = new Map<string, string>()
  return (value: string): string => {
    const cached = cache.get(value)
    if (cached !== undefined) return cached
    const redacted = redactProjectionText(value, ID_MAX)
    const safe =
      redacted === value && value.length <= ID_MAX
        ? value
        : redacted + '~' + createHash('sha256').update(value).digest('hex').slice(0, 8)
    cache.set(value, safe)
    return safe
  }
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
type IdFn = (value: string) => string
type TextFn = (value: string, max?: number) => string
function projectActor(actor: Actor, id: IdFn): ProjectionActor {
  return { id: id(actor.id), role: actor.role }
}
function projectAcceptance(
  acceptance: AcceptanceVersion,
  history: readonly AcceptanceVersion[],
  text: TextFn,
): ProjectionAcceptance {
  const requirements = acceptance.requirements
  return {
    version: acceptance.version,
    source: acceptance.source,
    reason: text(acceptance.reason),
    parentVersion: acceptance.parentVersion,
    criteria: acceptance.criteria.map((item) => text(item, REF_MAX)),
    requirements: requirements
      ? {
          goal: text(requirements.goal),
          constraints: text(requirements.constraints),
          delivery: text(requirements.delivery),
          acceptance: text(requirements.acceptance),
          parameters: text(requirements.parameters),
          budgets: requirements.budgets.map((budget) => ({
            kind: budget.kind,
            metric: text(budget.metric, SHORT_MAX),
            unit: text(budget.unit, SHORT_MAX),
            scope: text(budget.scope, SHORT_MAX),
            limit: budget.limit,
            source: text(budget.source, SHORT_MAX),
          })),
        }
      : null,
    sourceText: acceptance.sourceText === undefined ? null : text(acceptance.sourceText),
    historyVersions: history.map((item) => item.version),
  }
}
function projectStatus(task: DerivedTask): ProjectionStatus {
  if (task.needsRecovery) return 'needs_recovery'
  if (task.blocked) return 'blocked'
  if (task.done) return 'done'
  if (task.staleDone) return 'stale_done'
  if (task.progress !== null || task.evidence.length > 0) return 'in_progress'
  return 'pending'
}
function lastEventOfType<T extends TaskEvent['type']>(
  history: readonly TaskEvent[],
  type: T,
): Extract<TaskEvent, { type: T }> | null {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const event = history[index]
    if (event.type === type) return event as Extract<TaskEvent, { type: T }>
  }
  return null
}
function projectBlockers(
  task: DerivedTask,
  id: IdFn,
  text: TextFn,
): ProjectionTaskNode['blockers'] {
  const blocked = task.blocked ? lastEventOfType(task.history, 'task/blocked') : null
  const recovery = task.needsRecovery ? lastEventOfType(task.history, 'task/needs-recovery') : null
  return {
    blocked: task.blocked,
    blockedReason: blocked ? text(blocked.reason) : null,
    dependsOn: blocked ? blocked.dependsOn.map(id) : [],
    needsRecovery: task.needsRecovery,
    recoveryReason: recovery ? text(recovery.reason) : null,
    unmetChildren: task.unmetChildren.map(id),
    staleReasons: [...task.staleReasons],
  }
}
function projectProgress(
  task: DerivedTask,
  id: IdFn,
  text: TextFn,
): ProjectionTaskNode['progress'] {
  const progress = task.progress
  if (!progress) return null
  return {
    note: text(progress.note),
    percent: progress.percent,
    at: progress.at,
    actor: projectActor(progress.actor, id),
    seq: progress.seq,
  }
}
function projectEvidence(
  task: DerivedTask,
  record: DerivedEvidence,
  id: IdFn,
  text: TextFn,
): ProjectionEvidence {
  let submission: Extract<TaskEvent, { type: 'evidence/submitted' }> | null = null
  for (let index = task.history.length - 1; index >= 0 && !submission; index -= 1) {
    const event = task.history[index]
    if (event.type === 'evidence/submitted' && event.evidence.id === record.id) {
      submission = event
    }
  }
  return {
    id: id(record.id),
    kind: text(record.kind, SHORT_MAX),
    ref: text(record.ref, REF_MAX),
    digest: record.digest === null ? null : text(record.digest, SHORT_MAX),
    resources: record.resources.map((stamp) => ({
      resourceId: id(stamp.resourceId),
      revision: stamp.revision,
      ...(stamp.kind === undefined ? {} : { kind: stamp.kind }),
      ...(stamp.generation === undefined ? {} : { generation: stamp.generation }),
    })),
    ruleVersion: text(record.ruleVersion, SHORT_MAX),
    acceptanceVersion: record.acceptanceVersion,
    coverage: record.coverage ?? null,
    fresh: record.fresh,
    staleReasons: [...record.staleReasons],
    submittedBy: submission ? projectActor(submission.actor, id) : null,
    submittedAt: submission ? submission.at : null,
    seq: submission ? submission.seq : null,
  }
}
function projectCompletion(task: DerivedTask, id: IdFn): ProjectionTaskNode['completion'] {
  const completion = task.completion
  if (!completion) return null
  return {
    acceptanceVersion: completion.acceptanceVersion,
    evidenceIds: completion.evidenceIds.map(id),
    at: completion.at,
    actor: projectActor(completion.actor, id),
    seq: completion.seq,
  }
}
function projectReopened(
  task: DerivedTask,
  id: IdFn,
  text: TextFn,
): ProjectionTaskNode['reopened'] {
  const event = lastEventOfType(task.history, 'task/reopened')
  if (!event) return null
  return {
    seq: event.seq,
    at: event.at,
    actor: projectActor(event.actor, id),
    reason: text(event.reason),
  }
}
function projectEvent(event: TaskEvent, id: IdFn, text: TextFn): ProjectionEvent {
  const base: ProjectionEvent = {
    seq: event.seq,
    id: id(event.id),
    type: event.type,
    at: event.at,
    actor: projectActor(event.actor, id),
    taskId: event.taskId === null ? null : id(event.taskId),
  }
  switch (event.type) {
    case 'task/created':
      return { ...base, title: text(event.title, 160), acceptanceVersion: event.acceptance.version }
    case 'acceptance/revised':
      return {
        ...base,
        reason: text(event.acceptance.reason),
        acceptanceVersion: event.acceptance.version,
      }
    case 'progress/reported':
      return event.percent === undefined
        ? { ...base, note: text(event.note) }
        : { ...base, note: text(event.note), percent: event.percent }
    case 'evidence/submitted':
      return { ...base, evidenceId: id(event.evidence.id) }
    case 'resource/revised':
      return { ...base, resourceId: id(event.resourceId), revision: event.revision }
    case 'task/blocked':
      return { ...base, reason: text(event.reason), dependsOn: event.dependsOn.map(id) }
    case 'task/needs-recovery':
      return { ...base, reason: text(event.reason) }
    case 'task/accepted':
      return { ...base, acceptanceVersion: event.acceptanceVersion }
    case 'task/reopened':
      return { ...base, reason: text(event.reason) }
    case 'attempt/rejected':
      return { ...base, attempted: text(event.attempted, SHORT_MAX), reason: text(event.reason) }
    case 'task/assigned':
    case 'decision/referenced':
      return base
  }
}
function compareTasks(left: DerivedTask, right: DerivedTask): number {
  if (left.order !== right.order) return left.order - right.order
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}
function childrenByParent(derived: DerivedLedger): Map<string, DerivedTask[]> {
  const map = new Map<string, DerivedTask[]>()
  for (const task of Object.values(derived.tasks)) {
    if (task.parentId === null) continue
    const list = map.get(task.parentId)
    if (list) list.push(task)
    else map.set(task.parentId, [task])
  }
  for (const list of map.values()) list.sort(compareTasks)
  return map
}
interface NodeContext {
  id: IdFn
  text: TextFn
  children: Map<string, DerivedTask[]>
  ledger: DerivedLedger
  scope: TaskProjectionScope
  delivery?: DeliveryProjectionContext
}

function projectNode(ctx: NodeContext, task: DerivedTask): ProjectionTaskNode {
  const { id, text } = ctx
  const children = (ctx.children.get(task.id) ?? []).map((child) => projectNode(ctx, child))
  return {
    id: id(task.id),
    parentId: task.parentId === null ? null : id(task.parentId),
    rootId: id(task.rootId),
    order: task.order,
    title: text(task.title, 160),
    required: task.required,
    status: projectStatus(task),
    done: task.done,
    staleDone: task.staleDone,
    blocked: task.blocked,
    needsRecovery: task.needsRecovery,
    staleReasons: [...task.staleReasons],
    unmetChildren: task.unmetChildren.map(id),
    assignee: task.assignee ? projectActor(task.assignee, id) : null,
    acceptance: projectAcceptance(task.acceptance, task.acceptanceHistory, text),
    progress: projectProgress(task, id, text),
    blockers: projectBlockers(task, id, text),
    evidence: task.evidence.map((record) => projectEvidence(task, record, id, text)),
    completion: projectCompletion(task, id),
    reopened: projectReopened(task, id, text),
    delivery: projectTaskDelivery(task, ctx.ledger, ctx.scope, ctx.delivery, ctx.text),
    children,
  }
}

function projectTree(ctx: NodeContext, derived: DerivedLedger): ProjectionTaskNode[] {
  return derived.roots
    .map((rootId) => derived.tasks[rootId])
    .filter((task): task is DerivedTask => task !== undefined)
    .sort(compareTasks)
    .map((task) => projectNode(ctx, task))
}

function summarize(
  tree: readonly ProjectionTaskNode[],
  events: readonly ProjectionEvent[],
): TaskProjectionSnapshot['summary'] {
  const nodes: ProjectionTaskNode[] = []
  const walk = (node: ProjectionTaskNode): void => {
    nodes.push(node)
    node.children.forEach(walk)
  }
  tree.forEach(walk)
  return {
    taskCount: nodes.length,
    doneCount: nodes.filter((node) => node.done).length,
    staleDoneCount: nodes.filter((node) => node.staleDone).length,
    blockedCount: nodes.filter((node) => node.blocked).length,
    needsRecoveryCount: nodes.filter((node) => node.needsRecovery).length,
    reopenCount: events.filter((event) => event.type === 'task/reopened').length,
  }
}

/** 从权威派生账本构建只读快照；同账本与同派生状态产生相同快照与游标。 */
export function buildProjectionSnapshot(
  derived: DerivedLedger,
  scope: TaskProjectionScope,
  options: ProjectionBuildOptions = {},
): TaskProjectionSnapshot {
  if (scope.taskId !== undefined && !Object.hasOwn(derived.tasks, scope.taskId)) {
    throw new Error('projection: task not found')
  }
  const id = makeIdSanitizer()
  const text: TextFn = (value, max = DEFAULT_MAX_TEXT) => redactProjectionText(value, max)
  const tree = projectTree(
    {
      id,
      text,
      children: childrenByParent(derived),
      ledger: derived,
      scope,
      delivery: options.delivery,
    },
    derived,
  )
  const events = derived.events.map((event) => projectEvent(event, id, text))
  const resourceRevisions = Object.fromEntries(
    Object.entries(derived.resources).map(([resourceId, revision]) => [id(resourceId), revision]),
  )
  const summary = summarize(tree, events)
  const seq = derived.events.length === 0 ? -1 : derived.events[derived.events.length - 1].seq
  const payload = {
    schemaVersion: PROJECTION_SCHEMA_VERSION,
    roots: tree.map((node) => node.id),
    tree,
    events,
    resourceRevisions,
    summary,
    deliveryGate: summarizeDeliveryGate(tree),
  }
  const revision = createHash('sha256').update(JSON.stringify({ seq, payload })).digest('hex')
  return {
    ...payload,
    scope: {
      profile: text(scope.profile, SHORT_MAX),
      sessionId: id(scope.sessionId),
      rootId: id(scope.rootId),
      taskId: scope.taskId === undefined ? null : id(scope.taskId),
    },
    cursor: { version: 1, seq, revision },
  }
}

export function isProjectionCursor(value: unknown): value is ProjectionCursor {
  if (!isRecord(value)) return false
  if (value.version !== 1) return false
  if (typeof value.seq !== 'number' || !Number.isSafeInteger(value.seq) || value.seq < -1) {
    return false
  }
  return typeof value.revision === 'string' && REVISION_RE.test(value.revision)
}
export function encodeProjectionCursor(cursor: ProjectionCursor): string {
  return 'v1.' + String(cursor.seq) + '.' + cursor.revision
}
export function decodeProjectionCursor(value: unknown): ProjectionCursor | null {
  if (typeof value !== 'string') return null
  const match = /^v1\.(-?\d+)\.([0-9a-f]{64})$/.exec(value)
  if (!match) return null
  const cursor: ProjectionCursor = { version: 1, seq: Number(match[1]), revision: match[2] }
  if (!isProjectionCursor(cursor)) return null
  return encodeProjectionCursor(cursor) === value ? cursor : null
}

function sameScope(
  left: TaskProjectionSnapshot['scope'],
  right: TaskProjectionSnapshot['scope'],
): boolean {
  return (
    left.profile === right.profile &&
    left.sessionId === right.sessionId &&
    left.rootId === right.rootId &&
    left.taskId === right.taskId
  )
}

/** 判断新快照与当前快照的关系：旧序号拒绝、同 revision 不抖动、新鲜度变化需替换、跨 scope 拒绝。 */
export function classifyProjectionUpdate(
  current: TaskProjectionSnapshot | null,
  incoming: TaskProjectionSnapshot,
): SnapshotRelation {
  if (current === null) return 'initial'
  if (!sameScope(current.scope, incoming.scope)) return 'scope-mismatch'
  if (incoming.cursor.seq < current.cursor.seq) return 'stale'
  if (incoming.cursor.seq > current.cursor.seq) return 'newer'
  return incoming.cursor.revision === current.cursor.revision ? 'same' : 'freshness-changed'
}

export function shouldAcceptProjectionUpdate(
  current: TaskProjectionSnapshot | null,
  incoming: TaskProjectionSnapshot,
): boolean {
  const relation = classifyProjectionUpdate(current, incoming)
  return relation === 'initial' || relation === 'newer' || relation === 'freshness-changed'
}
