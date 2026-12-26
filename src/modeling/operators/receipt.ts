/**
 * OperatorReceipt v1：结果分类、补偿核验、失败映射与数组形状校验都在此完成。
 * 原始域结果只放在 domain 字段；摘要只含计数与失败三元组，不泄露场景或异常文本。
 */
import { fallbackFailureCode, isDeclaredFailure, legalPersistence } from './registry.js'
import type {
  OperatorArtifact,
  OperatorCheckpointFact,
  OperatorCompensation,
  OperatorDomainResult,
  OperatorFailure,
  OperatorObservation,
  OperatorPersistence,
  OperatorReceipt,
  OperatorRecovery,
  OperatorResourceRef,
  OperatorRole,
  OperatorSceneChanged,
  OperatorScopeFact,
  OperatorSummary,
  OperatorTargetRef,
  OperatorTaskRef,
  OperatorTier,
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
  args: Readonly<Record<string, unknown>>
  context: OperatorTrustedContext
  domain: OperatorDomainResult | null
}

const RESOURCE_KEYS = ['id', 'kind', 'revision', 'generation'] as const
const TASK_KEYS = ['task_id', 'acceptance_version'] as const
const ARTIFACT_KEYS = ['id', 'kind', 'reference'] as const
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonBlank(value: unknown): value is string {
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

function readResourceRef(value: unknown): OperatorResourceRef | null {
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
  const resource = readResourceRef(value)
  if (resource) return resource
  return tier === 'host-local' ? readTaskRef(value) : null
}

function readTargetArray(
  value: unknown,
  tier: OperatorTier,
  distinct: boolean,
): OperatorTargetRef[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value)) return null
  const out: OperatorTargetRef[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    const ref = readTargetRef(entry, tier)
    if (!ref) return null
    if (distinct) {
      const key = 'task_id' in ref ? 'task:' + ref.task_id : 'resource:' + ref.id
      if (seen.has(key)) return null
      seen.add(key)
    }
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
  if (!isRecord(value) || !hasExactKeys(value, ARTIFACT_KEYS)) return null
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
  const targets = readTargetArray(domain.targets, tier, true)
  const affected = readTargetArray(domain.affected, tier, false)
  const observations = readObservationArray(domain.observations)
  const artifacts = readArtifactArray(domain.artifacts)
  if (!targets || !affected || !observations || !artifacts) return null
  return { targets, affected, observations, artifacts }
}

function readCompensation(value: unknown): OperatorCompensation | null {
  if (!isRecord(value)) return null
  const checkpointId = value.checkpoint_id
  const identity = value.identity
  const digest = value.digest
  if (!isNonBlank(checkpointId) || !isNonBlank(identity) || !isNonBlank(digest)) return null
  return { checkpoint_id: checkpointId, identity, digest }
}

function validCheckpoint(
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
  const failure: OperatorFailure =
    effect === 'read'
      ? {
          code: fallbackFailureCode(op, 'read'),
          scene_changed: false,
          recovery: 'rejected_before_write',
        }
      : {
          code: fallbackFailureCode(op, 'write'),
          scene_changed: tier === 'host-local' ? false : 'unknown',
          recovery: 'needs_recovery',
        }
  return failureReceipt(op, failure, null)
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

function classifyWrite(
  op: string,
  tier: OperatorTier,
  args: Readonly<Record<string, unknown>>,
  context: OperatorTrustedContext,
  domain: OperatorDomainResult,
): OperatorReceipt {
  const arrays = readArrays(domain, tier)
  const hasFailure = domain.failure !== undefined && domain.failure !== null
  const committed = domain.committed === true
  if (arrays && domain.ok === true && committed && !hasFailure) {
    const legal = legalPersistence(op)
    if (legal.length === 0) return successReceipt(op, null, arrays, domain)
    const persistence = legal.find((value) => value === domain.persistence)
    if (persistence && persistence === args.persistence) {
      return successReceipt(op, persistence, arrays, domain)
    }
  }
  return writeFailure(op, tier, domain, committed, context)
}

function readFailure(op: string, domain: OperatorDomainResult, arraysOk: boolean): OperatorReceipt {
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
  if (rawScene === true) {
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
  domain: OperatorDomainResult,
): OperatorReceipt {
  const arrays = readArrays(domain, tier)
  const hasFailure = domain.failure !== undefined && domain.failure !== null
  if (arrays && domain.ok === true && domain.complete === true && !hasFailure) {
    return successReceipt(op, null, arrays, domain)
  }
  return readFailure(op, domain, arrays !== null)
}

export function classifyOutcome(input: OutcomeInput): OperatorReceipt {
  const { op, tier, effect, args, context, domain } = input
  if (domain === null) return handlerFailureReceipt(op, tier, effect)
  return effect === 'write'
    ? classifyWrite(op, tier, args, context, domain)
    : classifyRead(op, tier, domain)
}
