import { isDeepStrictEqual } from 'node:util'
import { canAccept, deriveLedger } from './reducer.js'
import { parseTaskEvent } from './schema.js'
import type {
  DerivedLedger,
  EvidenceCoverage,
  EvidenceIssue,
  EvidenceRecord,
  ResourceKind,
  ResourceStamp,
  TaskEvent,
} from './types.js'

/** 宿主报告的持久恢复状态；资源处于待恢复时旧证据不可用。 */
export interface ResourceRecoveryState {
  resourceId?: string
  status: string
  affected?: string[]
}

/** 受信宿主提供的证据存档、当前资源戳与规则版本查询。 */
export interface RevisionProvider {
  resolveEvidence(taskId: string, evidenceId: string): EvidenceRecord | undefined
  isEvidenceCurrent?(taskId: string, evidenceId: string): boolean
  currentResource(resourceId: string): ResourceStamp | undefined
  currentRuleVersion(taskId: string, kind: string): string | undefined
  isEquivalent?(observed: ResourceStamp, current: ResourceStamp): boolean
  recoveryState?(
    resourceId: string,
    taskId?: string,
    record?: EvidenceRecord,
  ): ResourceRecoveryState | undefined
}

export interface CompletionCheck {
  ok: boolean
  reasons: string[]
  unmetChildren: string[]
}

export interface SubmissionCheck {
  ok: boolean
  reasons: string[]
}

interface FullStamp {
  resourceId: string
  revision: number
  kind: ResourceKind
  generation: number
}

interface StrictEvidence {
  id: string
  kind: string
  ref: string
  digest: string
  resources: FullStamp[]
  ruleVersion: string
  acceptanceVersion: number
  coverage: EvidenceCoverage
}

interface ShapeResult {
  strict: StrictEvidence | null
  issues: EvidenceIssue[]
  reasons: string[]
}

interface Snapshot {
  provider: RevisionProvider
  resources: Map<string, FullStamp | null>
  rules: Map<string, string | null>
  archives: Map<string, unknown>
  recovery: Map<string, 'clean' | 'pending' | 'unavailable'>
}

interface EvidenceEntry {
  taskId: string
  seq: number
  record: EvidenceRecord
}

const OPAQUE_ID_RE = /^[A-Za-z0-9._:-]+$/
const DIGEST_RE = /^[0-9a-f]{64}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isOpaqueId(value: unknown): value is string {
  return typeof value === 'string' && OPAQUE_ID_RE.test(value)
}

function parseOpaqueId(value: unknown): string | null {
  return isOpaqueId(value) ? value : null
}

function isPositiveSafe(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function isNonNegativeSafe(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function parsePositiveSafe(value: unknown): number | null {
  return isPositiveSafe(value) ? value : null
}

function parseEvidenceKind(value: unknown): string | null {
  if (value === 'observation' || value === 'artifact' || value === 'receipt' || value === 'image') {
    return value
  }
  return null
}

function parseCoverage(value: unknown): EvidenceCoverage | null {
  if (value === 'complete' || value === 'partial' || value === 'unavailable') return value
  return null
}

function parseResourceKind(value: unknown): ResourceKind | null {
  switch (value) {
    case 'object':
    case 'mesh':
    case 'material':
    case 'modifier':
    case 'node_tree':
    case 'scene_setting':
      return value
    default:
      return null
  }
}

function isFullStamp(value: unknown): value is FullStamp {
  if (!isRecord(value)) return false
  return (
    typeof value.resourceId === 'string' &&
    UUID_RE.test(value.resourceId) &&
    parseResourceKind(value.kind) !== null &&
    isPositiveSafe(value.revision) &&
    isNonNegativeSafe(value.generation)
  )
}

function createSnapshot(provider: RevisionProvider): Snapshot {
  return {
    provider,
    resources: new Map(),
    rules: new Map(),
    archives: new Map(),
    recovery: new Map(),
  }
}

function readResource(snapshot: Snapshot, resourceId: string): FullStamp | null {
  if (snapshot.resources.has(resourceId)) return snapshot.resources.get(resourceId) ?? null
  let stamp: FullStamp | null = null
  try {
    const value: unknown = snapshot.provider.currentResource(resourceId)
    if (isFullStamp(value)) {
      stamp = {
        resourceId: value.resourceId,
        revision: value.revision,
        kind: value.kind,
        generation: value.generation,
      }
    }
  } catch {
    /* 提供者异常封闭为不可用 */
  }
  snapshot.resources.set(resourceId, stamp)
  return stamp
}

function readRule(snapshot: Snapshot, taskId: string, kind: string): string | null {
  const key = taskId + '\0' + kind
  if (snapshot.rules.has(key)) return snapshot.rules.get(key) ?? null
  let version: string | null = null
  try {
    const value: unknown = snapshot.provider.currentRuleVersion(taskId, kind)
    if (isOpaqueId(value)) version = value
  } catch {
    /* 提供者异常封闭为不匹配 */
  }
  snapshot.rules.set(key, version)
  return version
}

function readArchive(snapshot: Snapshot, taskId: string, evidenceId: string): unknown {
  const key = taskId + '\0' + evidenceId
  if (snapshot.archives.has(key)) return snapshot.archives.get(key)
  let record: unknown
  try {
    record = snapshot.provider.resolveEvidence(taskId, evidenceId)
  } catch {
    record = undefined
  }
  snapshot.archives.set(key, record)
  return record
}

function matchesArchive(stored: unknown, archived: unknown): boolean {
  try {
    return isDeepStrictEqual(stored, archived)
  } catch {
    return false
  }
}

/** 只有明确的 undefined/null 表示健康；其余返回值、畸形状态或抛错一律失败关闭。 */
function recoveryStatus(
  snapshot: Snapshot,
  resourceId: string,
  taskId: string,
  record: EvidenceRecord,
) {
  if (typeof snapshot.provider.recoveryState !== 'function') return 'clean'
  const key = JSON.stringify([resourceId, taskId, record.id])
  const known = snapshot.recovery.get(key)
  if (known) return known
  let status: 'clean' | 'pending' | 'unavailable' = 'unavailable'
  try {
    const value = snapshot.provider.recoveryState(resourceId, taskId, record)
    if (value === undefined || value === null) status = 'clean'
    else if (
      value.status === 'needs_recovery' &&
      (value.resourceId === undefined || value.resourceId === resourceId)
    )
      status = 'pending'
  } catch {
    // An unavailable source invalidates evidence without fabricating a failure event.
  }
  snapshot.recovery.set(key, status)
  return status
}

function parseResourceVector(
  value: unknown,
  reasons: string[],
  issues: Set<EvidenceIssue>,
): FullStamp[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    reasons.push('empty-resources')
    issues.add('resource-unavailable')
    return null
  }
  const seen = new Set<string>()
  const stamps: FullStamp[] = []
  let valid = true
  for (const item of value) {
    if (!isFullStamp(item)) {
      reasons.push('invalid-resource-stamp')
      issues.add('resource-unavailable')
      valid = false
      continue
    }
    if (seen.has(item.resourceId)) {
      reasons.push('duplicate-resource')
      issues.add('resource-unavailable')
      valid = false
      continue
    }
    seen.add(item.resourceId)
    stamps.push({
      resourceId: item.resourceId,
      revision: item.revision,
      kind: item.kind,
      generation: item.generation,
    })
  }
  return valid ? stamps : null
}

/** 按冻结契约核对证据形状；旧格式记录返回 issue 供只读派生标过期，不抛错。 */
export function inspectEvidenceShape(value: unknown): ShapeResult {
  if (!isRecord(value)) {
    return { strict: null, issues: ['evidence-missing'], reasons: ['invalid-evidence'] }
  }
  const reasons: string[] = []
  const issues = new Set<EvidenceIssue>()
  const id = parseOpaqueId(value.id)
  if (id === null) {
    reasons.push('invalid-id')
    issues.add('evidence-missing')
  }
  const kind = parseEvidenceKind(value.kind)
  if (kind === null) {
    reasons.push('invalid-kind')
    issues.add('evidence-missing')
  }
  const ref = parseOpaqueId(value.ref)
  if (ref === null) {
    reasons.push('invalid-ref')
    issues.add('evidence-missing')
  }
  const digest =
    typeof value.digest === 'string' && DIGEST_RE.test(value.digest) ? value.digest : null
  if (digest === null) {
    reasons.push('invalid-digest')
    issues.add('evidence-missing')
  }
  const ruleVersion = parseOpaqueId(value.ruleVersion)
  if (ruleVersion === null) {
    reasons.push('invalid-rule-version')
    issues.add('evidence-missing')
  }
  const acceptanceVersion = parsePositiveSafe(value.acceptanceVersion)
  if (acceptanceVersion === null) {
    reasons.push('invalid-acceptance-version')
    issues.add('evidence-missing')
  }
  const coverage = parseCoverage(value.coverage)
  if (coverage === null) {
    reasons.push('invalid-coverage')
    issues.add('coverage-incomplete')
  }
  const resources = parseResourceVector(value.resources, reasons, issues)
  if (
    id === null ||
    kind === null ||
    ref === null ||
    digest === null ||
    ruleVersion === null ||
    acceptanceVersion === null ||
    coverage === null ||
    resources === null
  ) {
    return { strict: null, issues: [...issues], reasons }
  }
  return {
    strict: { id, kind, ref, digest, resources, ruleVersion, acceptanceVersion, coverage },
    issues: [],
    reasons: [],
  }
}

function checkResource(
  snapshot: Snapshot,
  stamp: FullStamp,
  taskId: string,
  record: EvidenceRecord,
): EvidenceIssue | null {
  if (recoveryStatus(snapshot, stamp.resourceId, taskId, record) !== 'clean')
    return 'resource-unavailable'
  const live = readResource(snapshot, stamp.resourceId)
  if (!live) return 'resource-unavailable'
  if (
    live.resourceId !== stamp.resourceId ||
    live.kind !== stamp.kind ||
    live.generation !== stamp.generation
  ) {
    return 'resource-revision'
  }
  if (live.revision === stamp.revision) return null
  if (typeof snapshot.provider.isEquivalent !== 'function') return 'resource-revision'
  try {
    const equivalent = snapshot.provider.isEquivalent({ ...stamp }, { ...live })
    return equivalent === true ? null : 'resource-revision'
  } catch {
    return 'resource-unavailable'
  }
}

function currentEvidence(snapshot: Snapshot, taskId: string, evidenceId: string): boolean {
  try {
    const provider = snapshot.provider
    return (
      provider.isEvidenceCurrent === undefined ||
      provider.isEvidenceCurrent(taskId, evidenceId) === true
    )
  } catch {
    return false
  }
}

function checkEntry(entry: EvidenceEntry, duplicate: boolean, snapshot: Snapshot): EvidenceIssue[] {
  const issues = new Set<EvidenceIssue>()
  const shape = inspectEvidenceShape(entry.record)
  for (const issue of shape.issues) issues.add(issue)
  if (duplicate) issues.add('evidence-missing')
  if (isOpaqueId(entry.record.id)) {
    const archive = readArchive(snapshot, entry.taskId, entry.record.id)
    if (!matchesArchive(entry.record, archive)) issues.add('evidence-missing')
    else if (!currentEvidence(snapshot, entry.taskId, entry.record.id))
      issues.add('resource-unavailable')
  }
  if (shape.strict) {
    const rule = readRule(snapshot, entry.taskId, shape.strict.kind)
    if (rule !== shape.strict.ruleVersion) issues.add('rule-version')
    for (const stamp of shape.strict.resources) {
      const issue = checkResource(snapshot, stamp, entry.taskId, entry.record)
      if (issue) issues.add(issue)
    }
    if (shape.strict.coverage !== 'complete') issues.add('coverage-incomplete')
  }
  return [...issues]
}

/** 按提交 seq 映射的按次读取核对；每次调用创建新快照，不跨读取缓存。 */
export function checkEvidenceFreshness(
  events: readonly TaskEvent[],
  provider: RevisionProvider,
  pending?: Set<number>,
): Map<number, EvidenceIssue[]> {
  const snapshot = createSnapshot(provider)
  const entries: EvidenceEntry[] = []
  const counts = new Map<string, number>()
  for (const event of events) {
    if (event.type !== 'evidence/submitted') continue
    const key = event.taskId + '\0' + event.evidence.id
    counts.set(key, (counts.get(key) ?? 0) + 1)
    entries.push({ taskId: event.taskId, seq: event.seq, record: event.evidence })
  }
  const checks = new Map<number, EvidenceIssue[]>()
  for (const entry of entries) {
    const key = entry.taskId + '\0' + entry.record.id
    checks.set(entry.seq, checkEntry(entry, (counts.get(key) ?? 0) > 1, snapshot))
    if (
      pending &&
      entry.record.resources.some(
        (stamp) =>
          recoveryStatus(snapshot, stamp.resourceId, entry.taskId, entry.record) === 'pending',
      )
    )
      pending.add(entry.seq)
  }
  return checks
}

/** 读取时始终用新快照复核证据并派生账本。 */
export function deriveFreshLedger(
  events: readonly TaskEvent[],
  provider: RevisionProvider,
): DerivedLedger {
  const pending = new Set<number>()
  return deriveLedger(events, checkEvidenceFreshness(events, provider, pending), pending)
}

/** 登记前核对形状、验收版本、同卡重复 id、独立存档、规则版本与当前资源。 */
export function validateEvidenceSubmission(
  events: readonly TaskEvent[],
  event: Extract<TaskEvent, { type: 'evidence/submitted' }>,
  provider: RevisionProvider,
): SubmissionCheck {
  let parsed: TaskEvent
  try {
    parsed = parseTaskEvent(event)
  } catch {
    return { ok: false, reasons: ['invalid-evidence'] }
  }
  if (parsed.type !== 'evidence/submitted') return { ok: false, reasons: ['invalid-evidence'] }
  const shape = inspectEvidenceShape(parsed.evidence)
  if (!shape.strict) {
    return { ok: false, reasons: shape.reasons.length > 0 ? shape.reasons : ['invalid-evidence'] }
  }
  const strict = shape.strict
  const ledger = deriveLedger(events)
  const task = Object.hasOwn(ledger.tasks, parsed.taskId) ? ledger.tasks[parsed.taskId] : undefined
  if (!task) return { ok: false, reasons: ['task-not-found'] }
  const snapshot = createSnapshot(provider)
  const reasons: string[] = []
  if (strict.acceptanceVersion !== task.acceptance.version) reasons.push('acceptance-version')
  if (task.evidence.some((item) => item.id === strict.id)) reasons.push('duplicate-evidence-id')
  const archive = readArchive(snapshot, parsed.taskId, strict.id)
  if (archive === undefined) reasons.push('evidence-not-archived')
  else if (!matchesArchive(strict, archive)) reasons.push('evidence-archive-mismatch')
  else if (!currentEvidence(snapshot, parsed.taskId, strict.id))
    reasons.push('resource-unavailable')
  if (readRule(snapshot, parsed.taskId, strict.kind) !== strict.ruleVersion) {
    reasons.push('rule-version')
  }
  for (const stamp of strict.resources) {
    const issue = checkResource(snapshot, stamp, parsed.taskId, parsed.evidence)
    if (issue) reasons.push(issue)
  }
  const unique = [...new Set(reasons)]
  return unique.length === 0 ? { ok: true, reasons: [] } : { ok: false, reasons: unique }
}

/** 完成前检查：id 唯一非空属于本卡且新鲜、验收版本当前、canAccept 结构条件满足。 */
export function checkTaskCompletion(
  ledger: DerivedLedger,
  taskId: string,
  acceptanceVersion: number,
  evidenceIds: readonly string[],
): CompletionCheck {
  const task = Object.hasOwn(ledger.tasks, taskId) ? ledger.tasks[taskId] : undefined
  if (!task) return { ok: false, reasons: ['task-not-found'], unmetChildren: [] }
  const reasons: string[] = []
  if (acceptanceVersion !== task.acceptance.version) reasons.push('acceptance-version')
  if (!Array.isArray(evidenceIds) || evidenceIds.length === 0) {
    reasons.push('evidence-empty')
  } else {
    const seen = new Set<string>()
    for (const evidenceId of evidenceIds) {
      if (typeof evidenceId !== 'string' || evidenceId.trim() === '') {
        reasons.push('evidence-empty')
        continue
      }
      if (seen.has(evidenceId)) {
        reasons.push('evidence-duplicate')
        continue
      }
      seen.add(evidenceId)
      const matches = task.evidence.filter((item) => item.id === evidenceId)
      if (matches.length > 1) {
        reasons.push('evidence-ambiguous')
        continue
      }
      if (matches.length === 0) {
        reasons.push('evidence-missing')
        continue
      }
      const entry = matches[0]
      if (!entry.fresh) {
        if (entry.staleReasons.length === 0) reasons.push('evidence-stale')
        else reasons.push(...entry.staleReasons)
      }
    }
  }
  const accept = canAccept(ledger, taskId)
  let unmetChildren: string[] = []
  if (!accept.ok) {
    reasons.push(...accept.reasons)
    unmetChildren = [...accept.unmetChildren]
  }
  const unique = [...new Set(reasons)]
  return { ok: unique.length === 0, reasons: unique, unmetChildren }
}
