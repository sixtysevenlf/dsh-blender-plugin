import type {
  AcceptanceVersion,
  Actor,
  EvidenceCoverage,
  EvidenceRecord,
  HumanDecisionRef,
  RecoveryReceipt,
  ResourceKind,
  ResourceStamp,
  TaskBudget,
  TaskEvent,
  TaskRequirements,
} from './types.js'

const OPAQUE_ID = /^[A-Za-z0-9._:-]+$/
const RESOURCE_KINDS: readonly ResourceKind[] = [
  'object',
  'mesh',
  'material',
  'modifier',
  'node_tree',
  'scene_setting',
]
const EVIDENCE_COVERAGES: readonly EvidenceCoverage[] = ['complete', 'partial', 'unavailable']

/** 账本事件校验错误；code 是稳定的拒绝标识。 */
export class LedgerEventError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'LedgerEventError'
    this.code = code
  }
}

type Raw = Record<string, unknown>

function fail(code: string, path: string, detail: string): never {
  throw new LedgerEventError(code, path + ': ' + detail)
}

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 校验对象形状：必填字段齐全、可选字段合法、未知多余字段一律拒绝。 */
function object(
  value: unknown,
  path: string,
  required: readonly string[],
  optional: readonly string[] = [],
): Raw {
  if (!isRecord(value)) fail('invalid-type', path, 'expected object')
  for (const key of Object.keys(value)) {
    if (!required.includes(key) && !optional.includes(key)) {
      fail('unknown-field', path, 'unknown field ' + key)
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fail('missing-field', path, 'missing field ' + key)
  }
  return value
}

function string(value: unknown, path: string): string {
  if (typeof value !== 'string') fail('invalid-type', path, 'expected string')
  return value
}

function nonEmptyString(value: unknown, path: string): string {
  const text = string(value, path)
  if (text.trim() === '') fail('invalid-value', path, 'expected non-empty string')
  return text
}

function opaqueId(value: unknown, path: string): string {
  const text = string(value, path)
  if (!OPAQUE_ID.test(text)) fail('invalid-opaque-id', path, 'expected non-empty opaque id')
  return text
}

function parseBoolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail('invalid-type', path, 'expected boolean')
  return value
}

function integer(value: unknown, path: string, min = Number.NEGATIVE_INFINITY): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    fail('invalid-type', path, 'expected integer')
  }
  if (value < min) fail('invalid-value', path, 'must be >= ' + min)
  return value
}

function parseTimestamp(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail('invalid-type', path, 'expected finite millisecond number')
  }
  return value
}

function safeInteger(value: unknown, path: string, min = Number.NEGATIVE_INFINITY): number {
  const result = integer(value, path, min)
  if (!Number.isSafeInteger(result)) fail('unsafe-integer', path, 'expected safe integer')
  return result
}

function parseSeq(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    fail('invalid-seq', 'seq', 'expected non-negative integer')
  }
  return value
}

function stringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) fail('invalid-type', path, 'expected array')
  return value.map((item, index) => nonEmptyString(item, path + '[' + index + ']'))
}

function parseActor(value: unknown, path: string): Actor {
  const raw = object(value, path, ['id', 'role'])
  const id = nonEmptyString(raw.id, path + '.id')
  const role = raw.role
  if (role !== 'main' && role !== 'sub') {
    fail('invalid-actor-role', path + '.role', 'expected main or sub')
  }
  return { id, role }
}

function parseBudgetLimit(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail('invalid-type', path, 'expected finite number')
  }
  if (Object.is(value, -0)) fail('invalid-value', path, 'negative zero is not allowed')
  if (value < 0) fail('invalid-value', path, 'must be >= 0')
  return value
}

function parseBudget(value: unknown, path: string): TaskBudget {
  const raw = object(value, path, ['kind', 'metric', 'unit', 'scope', 'limit', 'source'])
  const kind = raw.kind
  if (kind !== 'hard' && kind !== 'planned') {
    fail('invalid-budget-kind', path + '.kind', 'expected hard or planned')
  }
  return {
    kind,
    metric: nonEmptyString(raw.metric, path + '.metric'),
    unit: nonEmptyString(raw.unit, path + '.unit'),
    scope: nonEmptyString(raw.scope, path + '.scope'),
    limit: parseBudgetLimit(raw.limit, path + '.limit'),
    source: nonEmptyString(raw.source, path + '.source'),
  }
}

function parseBudgets(value: unknown, path: string): TaskBudget[] {
  if (!Array.isArray(value)) fail('invalid-type', path, 'expected array')
  if (Object.keys(value).length !== value.length) {
    fail('invalid-budget-array', path, 'expected dense array without extra keys')
  }
  const budgets: TaskBudget[] = []
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index))
      fail('invalid-budget-array', path, 'sparse budget at ' + index)
    budgets.push(parseBudget(value[index], path + '[' + index + ']'))
  }
  return budgets
}

function parseRequirements(value: unknown, path: string): TaskRequirements {
  const raw = object(value, path, [
    'goal',
    'constraints',
    'delivery',
    'acceptance',
    'parameters',
    'budgets',
  ])
  return {
    goal: nonEmptyString(raw.goal, path + '.goal'),
    constraints: nonEmptyString(raw.constraints, path + '.constraints'),
    delivery: nonEmptyString(raw.delivery, path + '.delivery'),
    acceptance: nonEmptyString(raw.acceptance, path + '.acceptance'),
    parameters: nonEmptyString(raw.parameters, path + '.parameters'),
    budgets: parseBudgets(raw.budgets, path + '.budgets'),
  }
}

function parseAcceptance(
  value: unknown,
  path: string,
  mode: 'created' | 'revised',
): AcceptanceVersion {
  const raw = object(
    value,
    path,
    ['version', 'criteria', 'source', 'reason', 'parentVersion'],
    ['requirements', 'sourceText'],
  )
  const version = safeInteger(raw.version, path + '.version', 1)
  if (!Array.isArray(raw.criteria)) fail('invalid-type', path + '.criteria', 'expected array')
  if (raw.criteria.length === 0) {
    fail('empty-criteria', path + '.criteria', 'expected at least one criterion')
  }
  const criteria = raw.criteria.map((item, index) =>
    nonEmptyString(item, path + '.criteria[' + index + ']'),
  )
  const source = raw.source
  if (source !== 'user-request' && source !== 'main-decision') {
    fail('invalid-type', path + '.source', 'expected user-request or main-decision')
  }
  const reason = string(raw.reason, path + '.reason')
  const parentVersion =
    raw.parentVersion === null ? null : safeInteger(raw.parentVersion, path + '.parentVersion', 1)
  if (mode === 'created' && (version !== 1 || parentVersion !== null)) {
    fail(
      'acceptance-version-discontinuous',
      path,
      'created acceptance must be version 1 with null parentVersion',
    )
  }
  if (mode === 'revised' && (parentVersion === null || version !== parentVersion + 1)) {
    fail('acceptance-version-discontinuous', path, 'revised acceptance must be parentVersion + 1')
  }
  return {
    version,
    criteria,
    source,
    reason,
    parentVersion,
    ...(Object.hasOwn(raw, 'requirements')
      ? { requirements: parseRequirements(raw.requirements, path + '.requirements') }
      : {}),
    ...(Object.hasOwn(raw, 'sourceText')
      ? { sourceText: nonEmptyString(raw.sourceText, path + '.sourceText') }
      : {}),
  }
}

function parseResourceKind(value: unknown, path: string): ResourceKind {
  if (typeof value !== 'string' || !(RESOURCE_KINDS as readonly string[]).includes(value)) {
    fail('invalid-resource-kind', path, 'expected resource kind')
  }
  return value as ResourceKind
}

function parseResources(value: unknown, path: string): ResourceStamp[] {
  if (!Array.isArray(value)) fail('invalid-type', path, 'expected array')
  return value.map((item, index) => {
    const itemPath = path + '[' + index + ']'
    const raw = object(item, itemPath, ['resourceId', 'revision'], ['kind', 'generation'])
    const hasKind = Object.hasOwn(raw, 'kind')
    const hasGeneration = Object.hasOwn(raw, 'generation')
    if (hasKind !== hasGeneration) {
      fail('invalid-resource-pair', itemPath, 'kind and generation must be paired')
    }
    const stamp: ResourceStamp = {
      resourceId: nonEmptyString(raw.resourceId, itemPath + '.resourceId'),
      revision: safeInteger(raw.revision, itemPath + '.revision', 0),
    }
    if (hasKind) {
      stamp.kind = parseResourceKind(raw.kind, itemPath + '.kind')
      stamp.generation = safeInteger(raw.generation, itemPath + '.generation', 0)
    }
    return stamp
  })
}

function parseCoverage(value: unknown, path: string): EvidenceCoverage {
  if (typeof value !== 'string' || !(EVIDENCE_COVERAGES as readonly string[]).includes(value)) {
    fail('invalid-evidence-coverage', path, 'expected evidence coverage')
  }
  return value as EvidenceCoverage
}

function parseEvidence(value: unknown, path: string): EvidenceRecord {
  const raw = object(
    value,
    path,
    ['id', 'kind', 'ref', 'digest', 'resources', 'ruleVersion', 'acceptanceVersion'],
    ['coverage'],
  )
  return {
    id: nonEmptyString(raw.id, path + '.id'),
    kind: nonEmptyString(raw.kind, path + '.kind'),
    ref: nonEmptyString(raw.ref, path + '.ref'),
    digest: raw.digest === null ? null : string(raw.digest, path + '.digest'),
    resources: parseResources(raw.resources, path + '.resources'),
    ruleVersion: nonEmptyString(raw.ruleVersion, path + '.ruleVersion'),
    acceptanceVersion: safeInteger(raw.acceptanceVersion, path + '.acceptanceVersion', 1),
    ...(Object.hasOwn(raw, 'coverage')
      ? { coverage: parseCoverage(raw.coverage, path + '.coverage') }
      : {}),
  }
}

function parseDecision(value: unknown, path: string): HumanDecisionRef {
  const raw = object(value, path, ['decisionId', 'scope', 'sessionId', 'taskId', 'fingerprint'])
  return {
    decisionId: nonEmptyString(raw.decisionId, path + '.decisionId'),
    scope: nonEmptyString(raw.scope, path + '.scope'),
    sessionId: nonEmptyString(raw.sessionId, path + '.sessionId'),
    taskId: nonEmptyString(raw.taskId, path + '.taskId'),
    fingerprint: nonEmptyString(raw.fingerprint, path + '.fingerprint'),
  }
}

function parsePercent(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    fail('invalid-type', 'percent', 'expected integer')
  }
  if (value < 0 || value > 100) fail('percent-out-of-range', 'percent', 'expected 0-100')
  return value
}

function parseEvidenceIds(value: unknown): string[] {
  if (!Array.isArray(value)) fail('invalid-type', 'evidenceIds', 'expected array')
  if (value.length === 0) {
    fail('empty-evidence-ids', 'evidenceIds', 'expected at least one evidence id')
  }
  return value.map((item, index) => nonEmptyString(item, 'evidenceIds[' + index + ']'))
}

const EVENT_TYPES = [
  'task/created',
  'acceptance/revised',
  'task/assigned',
  'progress/reported',
  'evidence/submitted',
  'resource/revised',
  'task/blocked',
  'task/needs-recovery',
  'task/accepted',
  'task/reopened',
  'attempt/rejected',
  'decision/referenced',
] as const

type EventType = (typeof EVENT_TYPES)[number]

interface FieldSpec {
  required: readonly string[]
  optional: readonly string[]
}

const BASE_KEYS = ['seq', 'id', 'at', 'actor', 'taskId', 'type']

const SPECS: Record<EventType, FieldSpec> = {
  'task/created': {
    required: ['parentId', 'rootId', 'order', 'title', 'required', 'acceptance'],
    optional: [],
  },
  'acceptance/revised': { required: ['acceptance'], optional: [] },
  'task/assigned': { required: ['assignee'], optional: [] },
  'progress/reported': { required: ['note'], optional: ['percent'] },
  'evidence/submitted': { required: ['evidence'], optional: [] },
  'resource/revised': { required: ['resourceId', 'revision'], optional: [] },
  'task/blocked': { required: ['reason', 'dependsOn'], optional: [] },
  'task/needs-recovery': { required: ['reason'], optional: [] },
  'task/accepted': { required: ['acceptanceVersion', 'evidenceIds'], optional: [] },
  'task/reopened': { required: ['reason'], optional: ['recovery'] },
  'attempt/rejected': { required: ['attempted', 'reason'], optional: [] },
  'decision/referenced': { required: ['decision'], optional: [] },
}

interface EventBase {
  seq: number
  id: string
  at: number
  actor: Actor
}

type TaskBuilder = (base: EventBase, taskId: string, raw: Raw) => TaskEvent

function buildCreated(base: EventBase, taskId: string, raw: Raw): TaskEvent {
  return {
    ...base,
    type: 'task/created',
    taskId,
    parentId: raw.parentId === null ? null : nonEmptyString(raw.parentId, 'parentId'),
    rootId: nonEmptyString(raw.rootId, 'rootId'),
    order: integer(raw.order, 'order'),
    title: string(raw.title, 'title'),
    required: parseBoolean(raw.required, 'required'),
    acceptance: parseAcceptance(raw.acceptance, 'acceptance', 'created'),
  }
}

function buildRevised(base: EventBase, taskId: string, raw: Raw): TaskEvent {
  return {
    ...base,
    type: 'acceptance/revised',
    taskId,
    acceptance: parseAcceptance(raw.acceptance, 'acceptance', 'revised'),
  }
}

function buildAssigned(base: EventBase, taskId: string, raw: Raw): TaskEvent {
  return { ...base, type: 'task/assigned', taskId, assignee: parseActor(raw.assignee, 'assignee') }
}

function buildProgress(base: EventBase, taskId: string, raw: Raw): TaskEvent {
  const note = nonEmptyString(raw.note, 'note')
  if (!Object.hasOwn(raw, 'percent')) {
    return { ...base, type: 'progress/reported', taskId, note }
  }
  return { ...base, type: 'progress/reported', taskId, note, percent: parsePercent(raw.percent) }
}

function buildEvidence(base: EventBase, taskId: string, raw: Raw): TaskEvent {
  return {
    ...base,
    type: 'evidence/submitted',
    taskId,
    evidence: parseEvidence(raw.evidence, 'evidence'),
  }
}

function buildBlocked(base: EventBase, taskId: string, raw: Raw): TaskEvent {
  return {
    ...base,
    type: 'task/blocked',
    taskId,
    reason: string(raw.reason, 'reason'),
    dependsOn: stringArray(raw.dependsOn, 'dependsOn'),
  }
}

function buildNeedsRecovery(base: EventBase, taskId: string, raw: Raw): TaskEvent {
  return { ...base, type: 'task/needs-recovery', taskId, reason: string(raw.reason, 'reason') }
}

function buildAccepted(base: EventBase, taskId: string, raw: Raw): TaskEvent {
  return {
    ...base,
    type: 'task/accepted',
    taskId,
    acceptanceVersion: safeInteger(raw.acceptanceVersion, 'acceptanceVersion', 1),
    evidenceIds: parseEvidenceIds(raw.evidenceIds),
  }
}

/** 解析恢复回执：精确字段形状与不透明 id，拒绝空白、路径或多余字段。 */
function parseRecovery(value: unknown, path: string): RecoveryReceipt {
  const keys = ['failureEventId', 'receiptId']
  const raw = object(value, path, keys, ['prior', 'incidentId'])
  const match = (item: Raw, at: string) => {
    const failureEventId = opaqueId(item.failureEventId, at + '.failureEventId')
    const receiptId = opaqueId(item.receiptId, at + '.receiptId')
    if (!Object.hasOwn(item, 'incidentId')) return { failureEventId, receiptId }
    const incidentId = opaqueId(item.incidentId, at + '.incidentId')
    if (![failureEventId, incidentId].every((id) => /^kernel\.[a-f0-9]{64}$/.test(id)))
      fail('invalid-value', at, 'invalid kernel incident')
    return { failureEventId, receiptId, incidentId }
  }
  const current = match(raw, path)
  if (!Object.hasOwn(raw, 'prior')) return current
  if (!Array.isArray(raw.prior) || !raw.prior.length)
    fail('invalid-value', path, 'missing prior proofs')
  const prior = raw.prior.map((item, index) => {
    const at = path + '.prior[' + index + ']'
    return match(object(item, at, keys, ['incidentId']), at)
  })
  const proofs = [...prior, current]
  const claims = new Map<string, string>()
  if (new Set(proofs.map((p) => p.failureEventId)).size !== proofs.length)
    fail('invalid-value', path, 'duplicate failure event')
  for (const proof of proofs) {
    const incident = proof.incidentId ?? proof.failureEventId
    if (claims.has(proof.receiptId) && claims.get(proof.receiptId) !== incident)
      fail('invalid-value', path, 'duplicate recovery proof')
    claims.set(proof.receiptId, incident)
  }
  return { ...current, prior }
}

function buildReopened(base: EventBase, taskId: string, raw: Raw): TaskEvent {
  return {
    ...base,
    type: 'task/reopened',
    taskId,
    reason: string(raw.reason, 'reason'),
    ...(Object.hasOwn(raw, 'recovery')
      ? { recovery: parseRecovery(raw.recovery, 'recovery') }
      : {}),
  }
}

function buildRejected(base: EventBase, taskId: string, raw: Raw): TaskEvent {
  return {
    ...base,
    type: 'attempt/rejected',
    taskId,
    attempted: nonEmptyString(raw.attempted, 'attempted'),
    reason: string(raw.reason, 'reason'),
  }
}

function buildDecision(base: EventBase, taskId: string, raw: Raw): TaskEvent {
  return {
    ...base,
    type: 'decision/referenced',
    taskId,
    decision: parseDecision(raw.decision, 'decision'),
  }
}

const BUILDERS: Record<Exclude<EventType, 'resource/revised'>, TaskBuilder> = {
  'task/created': buildCreated,
  'acceptance/revised': buildRevised,
  'task/assigned': buildAssigned,
  'progress/reported': buildProgress,
  'evidence/submitted': buildEvidence,
  'task/blocked': buildBlocked,
  'task/needs-recovery': buildNeedsRecovery,
  'task/accepted': buildAccepted,
  'task/reopened': buildReopened,
  'attempt/rejected': buildRejected,
  'decision/referenced': buildDecision,
}

function isEventType(value: unknown): value is EventType {
  return typeof value === 'string' && (EVENT_TYPES as readonly string[]).includes(value)
}

/** 解析并校验单条账本事件；畸形事件抛出 LedgerEventError。事件列表的 seq 连续性由 deriveLedger 检查。 */
export function parseTaskEvent(value: unknown): TaskEvent {
  if (!isRecord(value)) fail('invalid-event', 'event', 'expected object')
  if (!Object.hasOwn(value, 'type')) fail('missing-field', 'event', 'missing field type')
  const type = value.type
  if (!isEventType(type)) fail('unknown-type', 'type', 'unknown event type ' + String(type))
  const spec = SPECS[type]
  const raw = object(value, 'event', [...BASE_KEYS, ...spec.required], spec.optional)
  const base: EventBase = {
    seq: parseSeq(raw.seq),
    id: nonEmptyString(raw.id, 'id'),
    at: parseTimestamp(raw.at, 'at'),
    actor: parseActor(raw.actor, 'actor'),
  }
  if (type === 'resource/revised') {
    if (raw.taskId !== null) fail('invalid-type', 'taskId', 'resource/revised requires null taskId')
    return {
      ...base,
      type,
      taskId: null,
      resourceId: nonEmptyString(raw.resourceId, 'resourceId'),
      revision: safeInteger(raw.revision, 'revision', 0),
    }
  }
  return BUILDERS[type](base, nonEmptyString(raw.taskId, 'taskId'), raw)
}
