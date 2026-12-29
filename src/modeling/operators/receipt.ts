/**
 * OperatorReceipt v1：结果分类、补偿核验、失败映射与数组形状校验都在此完成。
 * 原始域结果只放在 domain 字段；摘要只含计数与失败三元组，不泄露场景或异常文本。
 */
import {
  creationReceiptCovered,
  fallbackFailureCode,
  isCreationOp,
  isDeclaredFailure,
  isPlainRecord as isRecord,
  legalPersistence,
  type CreationFacts,
} from './registry.js'
import { isMigratedSceneOp, isPureComputeOp, type PrimitiveCreationFacts } from './migration-input.js'
import { migratedSceneWriteCovered, pureComputeReceiptCovered } from './migration-receipt.js'
import type {
  OperatorArtifact,
  OperatorCheckpointFact,
  OperatorCompensation,
  OperatorDomainResult,
  OperatorFailure,
  OperatorObservation,
  OperatorPersistence,
  OperatorReadRequest,
  OperatorReceipt,
  OperatorRecovery,
  OperatorRequestFacts,
  OperatorResourceRef,
  OperatorRole,
  OperatorSceneChanged,
  OperatorScopeFact,
  OperatorSummary,
  OperatorTargetRef,
  OperatorTaskRef,
  OperatorTier,
  OperatorWriteRequest,
} from './types.js'
export const OPERATOR_RECEIPT_VERSION = 1 as const
export interface OperatorReceiptArrays {
  targets: OperatorTargetRef[]
  affected: OperatorTargetRef[]
  observations: OperatorObservation[]
  artifacts: OperatorArtifact[]
}
export interface OperatorTrustedContext {
  caller: { id: string; role: OperatorRole } | null
  session: { id: string; active: boolean; authorized: boolean } | null
  scope: OperatorScopeFact | null
  checkpoint: OperatorCheckpointFact | null
  verifyRestoration:
    ((checkpoint: OperatorCheckpointFact) => OperatorCompensation | undefined) | null
}
export interface OutcomeInput {
  op: string
  tier: OperatorTier
  effect: 'read' | 'write'
  request: OperatorRequestFacts
  context: OperatorTrustedContext
  domain: OperatorDomainResult | null
  creation?: CreationFacts | null
  primitiveCreation?: PrimitiveCreationFacts | null
}
const RESOURCE_KEYS = ['id', 'kind', 'revision', 'generation'] as const
const TASK_KEYS = ['task_id', 'acceptance_version'] as const
const RESOURCE_KINDS = new Set([
  'object',
  'mesh',
  'material',
  'modifier',
  'node_tree',
  'scene_setting',
])
const ARTIFACT_KINDS = new Set(['observation', 'artifact', 'receipt', 'image'])
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ID_PATTERN = /^[a-zA-Z0-9._:-]+$/
const SHA256_PATTERN = /^[0-9a-f]{64}$/
export function isNonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}
function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}
function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value)
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}
export function readResourceRef(value: unknown): OperatorResourceRef | null {
  if (!isRecord(value) || !hasExactKeys(value, RESOURCE_KEYS)) return null
  const id = value.id
  const kind = value.kind
  const revision = value.revision
  const generation = value.generation
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) return null
  if (typeof kind !== 'string' || !RESOURCE_KINDS.has(kind)) return null
  if (!isPositiveSafeInt(revision) || !isNonNegativeSafeInt(generation)) return null
  return { id, kind, revision, generation }
}
function readTaskRef(value: unknown): OperatorTaskRef | null {
  if (!isRecord(value) || !hasExactKeys(value, TASK_KEYS)) return null
  const taskId = value.task_id
  const acceptanceVersion = value.acceptance_version
  if (typeof taskId !== 'string' || !ID_PATTERN.test(taskId)) return null
  if (!isPositiveSafeInt(acceptanceVersion)) return null
  return { task_id: taskId, acceptance_version: acceptanceVersion }
}
function readTargetRef(value: unknown, tier: OperatorTier): OperatorTargetRef | null {
  return tier === 'host-local' ? readTaskRef(value) : readResourceRef(value)
}
function targetKey(ref: OperatorTargetRef): string {
  return isTaskTarget(ref) ? 'task:' + ref.task_id : 'resource:' + ref.id
}
function uniqueTargets(entries: OperatorTargetRef[]): boolean {
  return new Set(entries.map(targetKey)).size === entries.length
}
function readTargetArray(value: unknown, tier: OperatorTier): OperatorTargetRef[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value)) return null
  const out: OperatorTargetRef[] = []
  for (const entry of value) {
    const ref = readTargetRef(entry, tier)
    if (!ref) return null
    out.push(ref)
  }
  return out
}
function readRevisions(value: unknown): Record<string, number> | null {
  if (!isRecord(value)) return null
  const out: Record<string, number> = {}
  for (const [key, revision] of Object.entries(value)) {
    if (!UUID_PATTERN.test(key) || !isPositiveSafeInt(revision)) return null
    out[key] = revision
  }
  return out
}
function readObservation(value: unknown): OperatorObservation | null {
  if (!isRecord(value) || !Object.hasOwn(value, 'data')) return null
  const target = readResourceRef(value.target)
  const revisions = readRevisions(value.revisions)
  const view = value.view
  const digest = value.digest
  const coverage = value.coverage
  if (!target || !revisions) return null
  if (!Object.hasOwn(revisions, target.id) || revisions[target.id] !== target.revision) {
    return null
  }
  if (view !== 'base' && view !== 'evaluated') return null
  if (typeof digest !== 'string' || !SHA256_PATTERN.test(digest)) return null
  if (coverage !== 'complete' && coverage !== 'partial' && coverage !== 'unavailable') return null
  return { target, view, revisions, digest, coverage, data: value.data }
}
function readObservationArray(value: unknown): OperatorObservation[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value)) return null
  const out: OperatorObservation[] = []
  for (const entry of value) {
    const observation = readObservation(entry)
    if (!observation) return null
    out.push(observation)
  }
  return out
}
function readArtifact(value: unknown): OperatorArtifact | null {
  if (!isRecord(value)) return null
  const id = value.id
  const kind = value.kind
  const reference = value.reference
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) return null
  if (typeof kind !== 'string' || !ARTIFACT_KINDS.has(kind)) return null
  if (typeof reference !== 'string' || !ID_PATTERN.test(reference)) return null
  return { id, kind, reference }
}
function readArtifactArray(value: unknown): OperatorArtifact[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value)) return null
  const out: OperatorArtifact[] = []
  for (const entry of value) {
    const artifact = readArtifact(entry)
    if (!artifact) return null
    out.push(artifact)
  }
  return out
}
function readArrays(
  domain: OperatorDomainResult,
  tier: OperatorTier,
): OperatorReceiptArrays | null {
  const targets = readTargetArray(domain.targets, tier)
  const affected = readTargetArray(domain.affected, tier)
  const observations = readObservationArray(domain.observations)
  const artifacts = readArtifactArray(domain.artifacts)
  if (!targets || !affected || !observations || !artifacts) return null
  if (!uniqueTargets(targets) || !uniqueTargets(affected)) return null
  return { targets, affected, observations, artifacts }
}

function sameResourceRef(left: OperatorResourceRef, right: OperatorResourceRef): boolean {
  return (
    left.id === right.id &&
    left.kind === right.kind &&
    left.revision === right.revision &&
    left.generation === right.generation
  )
}
function sameResourceIdentity(left: OperatorResourceRef, right: OperatorResourceRef): boolean {
  return left.id === right.id && left.kind === right.kind && left.generation === right.generation
}
function isResourceTarget(entry: OperatorTargetRef): entry is OperatorResourceRef {
  return 'id' in entry
}
function isTaskTarget(entry: OperatorTargetRef): entry is OperatorTaskRef {
  return 'task_id' in entry
}
function sameTaskRef(left: OperatorTaskRef, right: OperatorTaskRef): boolean {
  return left.task_id === right.task_id && left.acceptance_version === right.acceptance_version
}
function resourceTargetsCovered(
  requested: OperatorResourceRef[],
  arrays: OperatorReceiptArrays,
): boolean {
  return requested.every((target) =>
    arrays.targets.some((entry) => isResourceTarget(entry) && sameResourceRef(entry, target)),
  )
}
function hostReadCovered(request: OperatorReadRequest, arrays: OperatorReceiptArrays): boolean {
  const taskTargets = arrays.targets.filter(isTaskTarget)
  if (taskTargets.length === 0 || taskTargets.length !== arrays.targets.length) return false
  return request.taskId === null || taskTargets.some((entry) => entry.task_id === request.taskId)
}
function hostWriteCovered(request: OperatorWriteRequest, arrays: OperatorReceiptArrays): boolean {
  const taskTargets = arrays.targets.filter(isTaskTarget)
  const taskAffected = arrays.affected.filter(isTaskTarget)
  if (taskTargets.length === 0 || taskTargets.length !== arrays.targets.length) return false
  if (taskAffected.length !== arrays.affected.length) return false
  if (request.taskId === null) {
    return taskAffected.every((entry) => taskTargets.some((target) => sameTaskRef(target, entry)))
  }
  const version = request.acceptanceVersion
  if (version === null) return false
  const targetOk = taskTargets.every(
    (entry) => entry.task_id === request.taskId && entry.acceptance_version === version,
  )
  if (!targetOk || taskAffected.length === 0) return false
  const affectedVersion = request.revises ? version + 1 : version
  if (!Number.isSafeInteger(affectedVersion)) return false
  return taskAffected.every(
    (entry) => entry.task_id === request.taskId && entry.acceptance_version === affectedVersion,
  )
}
function scopeCovers(scope: OperatorScopeFact | null, entries: OperatorResourceRef[]): boolean {
  if (!scope) return false
  if (scope.kind === 'exclusive') return true
  return entries.every((entry) => scope.resources.includes(entry.id))
}
function resourceWriteCovered(
  request: OperatorWriteRequest,
  arrays: OperatorReceiptArrays,
  scope: OperatorScopeFact | null,
): boolean {
  const primary = request.primary
  if (!primary) return false
  const targets = arrays.targets.filter(isResourceTarget)
  const affected = arrays.affected.filter(isResourceTarget)
  if (targets.length !== arrays.targets.length || affected.length !== arrays.affected.length)
    return false
  if (!targets.some((entry) => sameResourceRef(entry, primary))) return false
  if (affected.length === 0) return false
  const primaryAffected = affected.find((entry) => sameResourceIdentity(entry, primary))
  if (!primaryAffected || primaryAffected.revision <= primary.revision) return false
  if (!scopeCovers(scope, affected)) return false
  const cutter = request.cutter
  if (cutter && !request.consuming) {
    if (affected.some((entry) => sameResourceIdentity(entry, cutter))) return false
  }
  if (request.consuming) {
    if (!cutter || !affected.some((entry) => sameResourceIdentity(entry, cutter))) return false
  }
  return true
}
function readCovered(
  tier: OperatorTier,
  request: OperatorRequestFacts,
  arrays: OperatorReceiptArrays,
): boolean {
  if (tier === 'host-local') return hostReadCovered(request.read, arrays)
  const requested = request.read.targets
  if (!resourceTargetsCovered(requested, arrays)) return false
  const view = request.read.view
  if (view === null) return true
  return requested.every((target) =>
    arrays.observations.some(
      (observation) => observation.view === view && sameResourceRef(observation.target, target),
    ),
  )
}
function writeCovered(
  tier: OperatorTier,
  request: OperatorRequestFacts,
  arrays: OperatorReceiptArrays,
  context: OperatorTrustedContext,
): boolean {
  return tier === 'host-local'
    ? hostWriteCovered(request.write, arrays)
    : resourceWriteCovered(request.write, arrays, context.scope)
}
function readCompensation(value: unknown): OperatorCompensation | null {
  if (!isRecord(value)) return null
  const checkpointId = value.checkpoint_id
  const identity = value.identity
  const digest = value.digest
  if (!isNonBlank(checkpointId) || !isNonBlank(identity) || !isNonBlank(digest)) return null
  return { checkpoint_id: checkpointId, identity, digest }
}
export function validCheckpoint(
  checkpoint: OperatorCheckpointFact | null,
): checkpoint is OperatorCheckpointFact {
  return (
    checkpoint !== null &&
    checkpoint.verified === true &&
    isNonBlank(checkpoint.id) &&
    isNonBlank(checkpoint.identity) &&
    isNonBlank(checkpoint.digest)
  )
}
function matchesCompensation(value: OperatorCompensation, expected: OperatorCompensation): boolean {
  return (
    value.checkpoint_id === expected.checkpoint_id &&
    value.identity === expected.identity &&
    value.digest === expected.digest
  )
}

function verifyCompensation(
  committed: boolean,
  rawScene: unknown,
  context: OperatorTrustedContext,
  compensation: unknown,
): boolean {
  if (committed || rawScene !== false) return false
  const checkpoint = context.checkpoint
  if (!validCheckpoint(checkpoint)) return false
  const selfReported = readCompensation(compensation)
  if (!selfReported) return false
  const verifier = context.verifyRestoration
  if (typeof verifier !== 'function') return false
  const expected: OperatorCompensation = {
    checkpoint_id: checkpoint.id,
    identity: checkpoint.identity,
    digest: checkpoint.digest,
  }
  const frozen = Object.freeze({
    id: checkpoint.id,
    verified: checkpoint.verified,
    identity: checkpoint.identity,
    digest: checkpoint.digest,
  })
  let restored: OperatorCompensation | null
  try {
    restored = readCompensation(verifier(frozen))
  } catch {
    return false
  }
  return (
    restored !== null &&
    matchesCompensation(restored, expected) &&
    matchesCompensation(selfReported, expected)
  )
}

function successReceipt(
  op: string,
  persistence: OperatorPersistence | null,
  arrays: OperatorReceiptArrays,
  domain: OperatorDomainResult,
): OperatorReceipt {
  const summary: OperatorSummary = {
    ok: true,
    op,
    persistence,
    targets: arrays.targets.length,
    affected: arrays.affected.length,
    observations: arrays.observations.length,
    artifacts: arrays.artifacts.length,
    failure: null,
  }
  return {
    version: OPERATOR_RECEIPT_VERSION,
    ok: true,
    op,
    targets: arrays.targets,
    affected: arrays.affected,
    persistence,
    observations: arrays.observations,
    artifacts: arrays.artifacts,
    failure: null,
    domain,
    summary,
  }
}

function failureReceipt(
  op: string,
  failure: OperatorFailure,
  domain: OperatorDomainResult | null,
): OperatorReceipt {
  const clean: OperatorFailure = {
    code: failure.code,
    scene_changed: failure.scene_changed,
    recovery: failure.recovery,
  }
  const summary: OperatorSummary = {
    ok: false,
    op,
    persistence: null,
    targets: 0,
    affected: 0,
    observations: 0,
    artifacts: 0,
    failure: clean,
  }
  return {
    version: OPERATOR_RECEIPT_VERSION,
    ok: false,
    op,
    targets: [],
    affected: [],
    persistence: null,
    observations: [],
    artifacts: [],
    failure: clean,
    domain,
    summary,
  }
}

export function rejectedReceipt(op: string, code: string): OperatorReceipt {
  return failureReceipt(op, { code, scene_changed: false, recovery: 'rejected_before_write' }, null)
}

export function handlerFailureReceipt(
  op: string,
  tier: OperatorTier,
  effect: 'read' | 'write',
): OperatorReceipt {
  if (effect === 'read') {
    const code = fallbackFailureCode(op, 'read')
    return failureReceipt(
      op,
      { code, scene_changed: false, recovery: 'rejected_before_write' },
      null,
    )
  }
  const code = fallbackFailureCode(op, 'write')
  const scene_changed = tier === 'host-local' ? false : 'unknown'
  return failureReceipt(op, { code, scene_changed, recovery: 'needs_recovery' }, null)
}

function declaredOrFallback(op: string, code: unknown, kind: 'write' | 'read'): string {
  return isDeclaredFailure(op, code) ? code : fallbackFailureCode(op, kind)
}

function writeFailure(
  op: string,
  tier: OperatorTier,
  domain: OperatorDomainResult,
  committed: boolean,
  context: OperatorTrustedContext,
): OperatorReceipt {
  const rawFailure = isRecord(domain.failure) ? domain.failure : undefined
  const code = declaredOrFallback(op, rawFailure?.code, 'write')
  const rawScene = rawFailure?.scene_changed
  const rawRecovery = rawFailure?.recovery
  let scene: OperatorSceneChanged =
    tier === 'host-local' ? false : committed || rawScene === true ? true : 'unknown'
  let recovery: OperatorRecovery = 'needs_recovery'
  if (rawRecovery === 'compensated') {
    if (verifyCompensation(committed, rawScene, context, domain.compensation)) {
      scene = false
      recovery = 'compensated'
    }
  } else if (rawRecovery === 'rejected_before_write') {
    if (!committed && rawScene === false) {
      scene = false
      recovery = 'rejected_before_write'
    }
  }
  return failureReceipt(op, { code, scene_changed: scene, recovery }, domain)
}

function writeAccepted(
  op: string,
  tier: OperatorTier,
  request: OperatorRequestFacts,
  arrays: OperatorReceiptArrays,
  context: OperatorTrustedContext,
  domain: OperatorDomainResult,
  creation: CreationFacts | null,
  primitiveCreation: PrimitiveCreationFacts | null,
): boolean {
  if (isCreationOp(op)) {
    if (tier !== 'blender-session') return false
    return creationReceiptCovered({
      op, persistence: request.write.persistence, targets: arrays.targets,
      affected: arrays.affected.filter(isResourceTarget), observations: arrays.observations,
      artifacts: arrays.artifacts, domain, creation, scope: context.scope, session: context.session,
    })
  }
  if (!isMigratedSceneOp(op)) return writeCovered(tier, request, arrays, context)
  if (tier !== 'blender-session') return false
  return migratedSceneWriteCovered({
    op, request: request.write, arrays, domain, scope: context.scope, session: context.session,
    persistence: request.write.persistence, primitiveCreation,
  })
}
function classifyWrite(
  op: string,
  tier: OperatorTier,
  request: OperatorRequestFacts,
  context: OperatorTrustedContext,
  domain: OperatorDomainResult,
  creation: CreationFacts | null,
  primitiveCreation: PrimitiveCreationFacts | null,
): OperatorReceipt {
  const arrays = readArrays(domain, tier)
  const hasFailure = domain.failure !== undefined && domain.failure !== null
  const committed = domain.committed === true
  if (arrays && domain.ok === true && committed && !hasFailure) {
    const legal = legalPersistence(op)
    const persistence = legal.find((value) => value === domain.persistence)
    const persistenceOk =
      legal.length === 0 || (persistence !== undefined && persistence === request.write.persistence)
    if (persistenceOk && writeAccepted(op, tier, request, arrays, context, domain, creation, primitiveCreation)) {
      return successReceipt(op, persistence ?? null, arrays, domain)
    }
  }
  return writeFailure(op, tier, domain, committed, context)
}

function readFailure(
  op: string,
  domain: OperatorDomainResult,
  arraysOk: boolean,
  changed: boolean,
): OperatorReceipt {
  const rawFailure = isRecord(domain.failure) ? domain.failure : undefined
  const rawCode = rawFailure?.code
  let code: string
  if (isDeclaredFailure(op, rawCode)) code = rawCode
  else if (arraysOk && domain.ok === true && domain.complete !== true && rawCode === undefined) {
    code = fallbackFailureCode(op, 'read-incomplete')
  } else code = fallbackFailureCode(op, 'read')
  const rawScene = rawFailure?.scene_changed
  const rawRecovery = rawFailure?.recovery
  let scene: OperatorSceneChanged = false
  let recovery: OperatorRecovery = 'rejected_before_write'
  if (changed) {
    scene = true
    recovery = 'needs_recovery'
  } else if (rawScene === true) {
    scene = true
    recovery = 'needs_recovery'
  } else if (rawScene !== undefined && rawScene !== false) {
    scene = 'unknown'
    recovery = 'needs_recovery'
  } else if (rawRecovery !== undefined && rawRecovery !== 'rejected_before_write') {
    scene = 'unknown'
    recovery = 'needs_recovery'
  }
  return failureReceipt(op, { code, scene_changed: scene, recovery }, domain)
}

function classifyRead(
  op: string,
  tier: OperatorTier,
  request: OperatorRequestFacts,
  domain: OperatorDomainResult,
): OperatorReceipt {
  const arrays = readArrays(domain, tier)
  const hasFailure = domain.failure !== undefined && domain.failure !== null
  const changed = arrays !== null && arrays.affected.length > 0
  if (arrays && domain.ok === true && domain.complete === true && !hasFailure) {
    if (changed) return readFailure(op, domain, true, true)
    if (isPureComputeOp(op)) {
      return pureComputeReceiptCovered({ op, arrays, domain }) ? successReceipt(op, null, arrays, domain) : readFailure(op, domain, true, false)
    }
    if (readCovered(tier, request, arrays)) return successReceipt(op, null, arrays, domain)
    return readFailure(op, domain, true, false)
  }
  return readFailure(op, domain, arrays !== null, changed)
}

export function classifyOutcome(input: OutcomeInput): OperatorReceipt {
  const { op, tier, effect, request, context, domain } = input
  if (domain === null) return handlerFailureReceipt(op, tier, effect)
  return effect === 'write' ? classifyWrite(op, tier, request, context, domain, input.creation ?? null, input.primitiveCreation ?? null) : classifyRead(op, tier, request, domain)
}
