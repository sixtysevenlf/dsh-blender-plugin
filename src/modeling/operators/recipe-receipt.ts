/**
 * 1.39 strict receipt validation for locked first-party recipes on the Host
 * /act route. The Python production entry already normalizes raw module API
 * results; the Host independently checks the unified receipt against the bound
 * recipe/input before forwarding it: trusted success requires the matching op,
 * complete/committed flags, declared persistence and full evidence; dry_run
 * previews and read-only pipe runs must prove their no-write claim and never
 * report committed; structured failures require declared codes and consistent
 * scene_changed/recovery facts. Anything else is rejected conservatively.
 */
import { readResourceRef } from './receipt.js'
import { isPlainRecord } from './registry.js'

const RECIPE_ERROR_CODES = new Set([
  'invalid_params',
  'caller_identity_required',
  'session_required',
  'session_not_ready',
  'scope_forbidden',
  'scope_conflict',
  'modeling_resource_missing',
  'modeling_revision_conflict',
  'modeling_recovery_required',
  'unsupported',
])
const RECOVERY_STATES = new Set(['rejected_before_write', 'compensated', 'needs_recovery'])
const ARTIFACT_KINDS = new Set(['observation', 'artifact', 'receipt', 'image'])
const SHA256_PATTERN = /^[0-9a-f]{64}$/
const ID_PATTERN = /^[a-zA-Z0-9._:-]+$/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const READ_ONLY_PIPE_STEPS = new Set([
  'geometry.geo:bbox_all',
  'geometry.geo:mesh_stats',
  'geometry.geo:tri_count',
  'geometry.geo:help',
  'workflow.plan:status',
  'workflow.plan:diag',
  'workflow.plan:help',
])
export const GENERATOR_PERSISTENCE = {
  surface_loft: ['bake'],
  vehicle_base: ['bake'],
  vehicle_loft: ['keep_live', 'bake'],
  vehicle_panels: ['bake'],
  vehicle_regions: ['keep_live', 'bake'],
  shape_loft: ['keep_live', 'bake'],
  shape_panels: ['bake'],
  shape_regions: ['keep_live', 'bake'],
  human_base: ['bake'],
  human_head: ['keep_live', 'bake'],
  asm_repair: ['bake'],
  fix_clash: ['bake'],
} as const
const WRITE_PERSISTENCE: Record<string, readonly string[]> = {
  ...GENERATOR_PERSISTENCE,
  blockout_base: ['keep_live', 'bake'],
  blockout_batch: ['keep_live', 'bake'],
  shape_revolve: ['bake'],
  plan_build: ['bake'],
}
const EVIDENCE_KEYS = ['targets', 'affected', 'observations', 'artifacts'] as const

interface ResourceRef {
  id: string
  kind: string
  revision: number
  generation: number
}

function refKey(ref: ResourceRef): string {
  return [ref.id, ref.kind, ref.revision, ref.generation].join('|')
}

function validRefArray(value: unknown, requireNonEmpty = false): boolean {
  if (!Array.isArray(value)) return false
  if (requireNonEmpty && value.length === 0) return false
  return value.every((item) => readResourceRef(item) !== null)
}

function validRevisions(value: unknown, targetId: string, targetRevision: number): boolean {
  if (!isPlainRecord(value)) return false
  for (const [key, revision] of Object.entries(value)) {
    if (!UUID_PATTERN.test(key)) return false
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
      return false
    }
  }
  return value[targetId] === targetRevision
}

function validObservation(value: unknown): boolean {
  if (!isPlainRecord(value)) return false
  const target = readResourceRef(value.target)
  if (!target) return false
  if (!validRevisions(value.revisions, target.id, target.revision)) return false
  if (value.view !== 'base' && value.view !== 'evaluated') return false
  if (typeof value.digest !== 'string' || !SHA256_PATTERN.test(value.digest)) return false
  if (
    value.coverage !== 'complete' &&
    value.coverage !== 'partial' &&
    value.coverage !== 'unavailable'
  )
    return false
  return Object.hasOwn(value, 'data')
}

function validArtifact(value: unknown): boolean {
  if (!isPlainRecord(value)) return false
  const id = value.id
  const reference = value.reference
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) return false
  if (typeof value.kind !== 'string' || !ARTIFACT_KINDS.has(value.kind)) return false
  return typeof reference === 'string' && ID_PATTERN.test(reference)
}

function validArtifactPairing(observations: unknown[], artifacts: unknown[]): boolean {
  if (artifacts.length !== observations.length) return false
  const byTarget = new Map<string, string>()
  for (const item of observations) {
    const observation = item as Record<string, unknown>
    const target = readResourceRef(observation.target)
    if (!target || typeof observation.digest !== 'string') return false
    if (byTarget.has(target.id)) return false
    byTarget.set(target.id, observation.digest)
  }
  const matched = new Set<string>()
  for (const item of artifacts) {
    const artifact = item as Record<string, unknown>
    if (artifact.kind !== 'observation') return false
    const id = artifact.id
    if (typeof id !== 'string' || !id.startsWith('obs-')) return false
    const targetId = id.slice(4)
    const digest = byTarget.get(targetId)
    if (digest === undefined || artifact.reference !== digest) return false
    if (matched.has(targetId)) return false
    matched.add(targetId)
  }
  return matched.size === observations.length
}

function validEvidence(receipt: Record<string, unknown>, require: boolean): boolean {
  for (const key of EVIDENCE_KEYS) {
    if (!Array.isArray(receipt[key])) return false
  }
  const targets = receipt.targets as unknown[]
  const affected = receipt.affected as unknown[]
  const observations = receipt.observations as unknown[]
  const artifacts = receipt.artifacts as unknown[]
  if (!validRefArray(targets) || !validRefArray(affected)) return false
  if (!observations.every(validObservation) || !artifacts.every(validArtifact)) return false
  if (!require) return true
  if (affected.length === 0 || observations.length === 0 || artifacts.length === 0) return false
  if (affected.length !== observations.length) return false
  const affectedKeys = new Set<string>()
  for (const item of affected) {
    const ref = readResourceRef(item)
    if (!ref) return false
    const key = refKey(ref)
    if (affectedKeys.has(key)) return false
    affectedKeys.add(key)
  }
  const observedKeys = new Set<string>()
  for (const item of observations) {
    const observation = item as Record<string, unknown>
    const target = readResourceRef(observation.target)
    if (!target) return false
    const key = refKey(target)
    if (observedKeys.has(key)) return false
    observedKeys.add(key)
  }
  if (observedKeys.size !== affectedKeys.size) return false
  if (![...affectedKeys].every((key) => observedKeys.has(key))) return false
  return validArtifactPairing(observations, artifacts)
}

function validFailure(recipe: string, receipt: Record<string, unknown>): boolean {
  if (receipt.op !== recipe) return false
  if (receipt.committed !== false || receipt.complete !== false) return false
  if (receipt.persistence !== null) return false
  if (!validRefArray(receipt.targets)) return false
  if (!Array.isArray(receipt.affected) || receipt.affected.length !== 0) return false
  if (!Array.isArray(receipt.observations) || receipt.observations.length !== 0) return false
  if (!Array.isArray(receipt.artifacts) || receipt.artifacts.length !== 0) return false
  const failure = receipt.failure
  if (!isPlainRecord(failure)) return false
  if (typeof failure.code !== 'string' || !RECIPE_ERROR_CODES.has(failure.code)) return false
  const scene = failure.scene_changed
  if (scene !== true && scene !== false && scene !== 'unknown') return false
  if (typeof failure.recovery !== 'string' || !RECOVERY_STATES.has(failure.recovery)) return false
  if (failure.recovery !== 'needs_recovery' && scene !== false) return false
  return true
}

function validPlanPreview(domain: Record<string, unknown>): boolean {
  if (domain.ok !== true || domain.dry_run !== true) return false
  return ['would_create', 'skipped', 'diagnostics'].every(
    (key) => !Object.hasOwn(domain, key) || Array.isArray(domain[key]),
  )
}

function validPipeSteps(domain: Record<string, unknown>, dryRun: boolean): boolean {
  if (domain.ok !== true || domain.verdict !== 'pass') return false
  const steps = domain.steps
  if (!Array.isArray(steps) || steps.length === 0) return false
  if (!Array.isArray(domain.failed_steps) || domain.failed_steps.length !== 0) return false
  if (domain.step_count !== steps.length) return false
  return steps.every((step) => {
    if (!isPlainRecord(step) || step.ok !== true) return false
    if (typeof step.api !== 'string' || typeof step.op !== 'string') return false
    if (dryRun) return step.dry_run === true
    if (step.dry_run === true) return false
    return READ_ONLY_PIPE_STEPS.has(step.api + ':' + step.op)
  })
}

function validBatchItem(item: unknown): boolean {
  if (!isPlainRecord(item)) return false
  if (item.ok !== true || item.op !== 'modeling_recipe_blockout') return false
  if (item.committed !== true || item.complete !== true || item.failure !== null) return false
  if (typeof item.persistence !== 'string' || !['keep_live', 'bake'].includes(item.persistence)) {
    return false
  }
  return validEvidence(item, true)
}

function validBatchDomain(domain: Record<string, unknown>): boolean {
  if (domain.ok !== true || domain.op !== 'batch' || domain.cleanup !== false) return false
  const items = domain.items
  if (!Array.isArray(items) || items.length === 0) return false
  if (domain.count !== items.length || domain.built !== items.length) return false
  if (!Array.isArray(domain.failed) || domain.failed.length !== 0) return false
  return items.every(validBatchItem)
}

function sameBatchEvidence(receipt: Record<string, unknown>, items: unknown[]): boolean {
  const aggregate = (key: 'affected' | 'observations' | 'artifacts'): unknown[] =>
    items.flatMap((item) => ((item as Record<string, unknown>)[key] as unknown[]) ?? [])
  return EVIDENCE_KEYS.filter((key) => key !== 'targets').every(
    (key) => JSON.stringify(receipt[key]) === JSON.stringify(aggregate(key)),
  )
}

function validCommittedWrite(
  recipe: string,
  receipt: Record<string, unknown>,
  domain: Record<string, unknown>,
): boolean {
  const allowed = WRITE_PERSISTENCE[recipe]
  if (!allowed) return false
  if (typeof receipt.persistence !== 'string' || !allowed.includes(receipt.persistence))
    return false
  if (!validEvidence(receipt, true)) return false
  if (recipe !== 'blockout_batch') return true
  if (!validBatchDomain(domain)) return false
  return sameBatchEvidence(receipt, domain.items as unknown[])
}

function validEmptySuccess(recipe: string, receipt: Record<string, unknown>): boolean {
  if (receipt.committed !== false || receipt.persistence !== null) return false
  if (!validEvidence(receipt, false)) return false
  return (
    (receipt.affected as unknown[]).length === 0 &&
    (receipt.observations as unknown[]).length === 0 &&
    (receipt.artifacts as unknown[]).length === 0 &&
    recipe.length > 0
  )
}

function validSuccess(
  recipe: string,
  input: Record<string, unknown>,
  receipt: Record<string, unknown>,
): boolean {
  if (receipt.op !== recipe || receipt.complete !== true) return false
  if (!Object.hasOwn(receipt, 'failure') || receipt.failure !== null) return false
  if (typeof receipt.committed !== 'boolean') return false
  const domain = receipt.domain
  if (!isPlainRecord(domain)) return false
  if (recipe === 'asm_repair' || recipe === 'fix_clash') {
    const preview = input.dry_run !== false || input.policy === 'manual'
    if (!preview) {
      for (const result of [receipt, domain, domain.domain]) {
        if (!isPlainRecord(result)) continue
        if (result.ok === false || result.verdict === 'fail' || result.verdict === 'degraded') {
          return false
        }
      }
    }
    if (receipt.committed === false) {
      if (
        !validEmptySuccess(recipe, receipt) ||
        domain.ok !== true ||
        domain.method !== 'asm_repair'
      ) {
        return false
      }
      return preview
        ? domain.dry_run === true || (input.policy === 'manual' && domain.stage === 'manual_policy')
        : domain.dry_run === false && Array.isArray(domain.applied) && domain.applied.length === 0
    }
    if (preview) return false
  }
  const dryRun = recipe === 'plan_build' ? input.dry_run !== false : input.dry_run === true
  if (dryRun) {
    if (recipe !== 'plan_build' && recipe !== 'pipe_run') return false
    if (!validEmptySuccess(recipe, receipt)) return false
    return recipe === 'plan_build' ? validPlanPreview(domain) : validPipeSteps(domain, true)
  }
  if (receipt.committed === true) {
    return validCommittedWrite(recipe, receipt, domain)
  }
  if (recipe !== 'pipe_run') return false
  if (!validEmptySuccess(recipe, receipt)) return false
  return validPipeSteps(domain, false)
}

/** Validate one unified recipe receipt against the bound recipe and input. */
export function recipeReceiptValid(
  recipe: string,
  input: Record<string, unknown>,
  receipt: unknown,
): receipt is Record<string, unknown> {
  if (!isPlainRecord(receipt)) return false
  if (receipt.ok === true) return validSuccess(recipe, input, receipt)
  if (receipt.ok === false) return validFailure(recipe, receipt)
  return false
}
