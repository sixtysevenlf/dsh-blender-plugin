import { isDeepStrictEqual } from 'node:util'
import { sharedMeshRefusal } from './batch-recovery.js'
import { isJsonRecord, snapshotJson, type JsonRecord } from './invoker-snapshot.js'
import { isPlainRecord, validateArguments, isDeclaredFailure } from './registry.js'
import { handlerFailureReceipt, readResourceRef, rejectedReceipt } from './receipt.js'
import type { OperatorFailure, OperatorReceipt, OperatorResourceRef } from './types.js'

// Bound work and keep every reference visible in the existing 32-entry render budget.
export const OBJECT_BATCH_LIMIT = 16
export const OBJECT_BATCH_OPS = ['modeling_mesh_repair', 'modeling_sculpt_displace'] as const
export const acceptsBatch = (op: string) => OBJECT_BATCH_OPS.some((name) => name === op)

type ItemState = 'applied' | 'rejected' | 'compensated' | 'needs_recovery' | 'not_attempted'
interface BatchItem {
  target: OperatorResourceRef
  state: ItemState
  ok: boolean
  code: string | null
  affected: OperatorResourceRef[]
  failure: OperatorFailure | null
}
interface Job {
  target: OperatorResourceRef
  input: JsonRecord
}

function jobsFor(op: string, input: unknown): Job[] | null {
  const snapshot = snapshotJson(input)
  if (!snapshot.ok || !isJsonRecord(snapshot.value) || 'target' in snapshot.value) return null
  const { targets, ...options } = snapshot.value
  if (!Array.isArray(targets) || targets.length < 1 || targets.length > OBJECT_BATCH_LIMIT)
    return null
  const ids = new Set<string>()
  const jobs: Job[] = []
  for (const value of targets) {
    const target = readResourceRef(value)
    if (!target || target.kind !== 'object' || ids.has(target.id)) return null
    const single = { ...options, target: value }
    if (!validateArguments(op, single)) return null
    ids.add(target.id)
    jobs.push({ target, input: single })
  }
  return jobs
}

function itemFor(target: OperatorResourceRef, result?: OperatorReceipt): BatchItem {
  if (!result)
    return { target, state: 'not_attempted', ok: false, code: null, affected: [], failure: null }
  const failure = result.failure
  const state = result.ok
    ? 'applied'
    : failure?.recovery === 'rejected_before_write'
      ? 'rejected'
      : (failure?.recovery ?? 'needs_recovery')
  return {
    target,
    state,
    ok: result.ok,
    code: failure?.code ?? null,
    affected: result.ok ? (result.affected as OperatorResourceRef[]) : [],
    failure,
  }
}

function combinedFailure(items: BatchItem[]): OperatorFailure | null {
  const changed = items.some((row) => row.ok || row.failure?.scene_changed === true)
  const unknown = items.some((row) => row.failure?.scene_changed === 'unknown')
  const first = items.find((row) => row.failure)?.failure
  if (!first) return null
  if (changed || unknown || items.some((row) => row.state === 'needs_recovery')) {
    return {
      code: 'modeling_recovery_required',
      scene_changed: changed ? true : 'unknown',
      recovery: 'needs_recovery',
    }
  }
  return {
    ...first,
    recovery: items.some((row) => row.state === 'compensated')
      ? 'compensated'
      : 'rejected_before_write',
  }
}

function aggregate(op: string, items: BatchItem[], successful: OperatorReceipt[]): OperatorReceipt {
  const failure = combinedFailure(items)
  const ok = !failure && successful.length === items.length
  const targets = items.map((row) => row.target)
  const affected = successful.flatMap((r) => r.affected)
  const observations = successful.flatMap((r) => r.observations)
  const artifacts = successful.flatMap((r) => r.artifacts)
  const persistence = ok ? ('bake' as const) : null
  const batch = {
    items,
    succeeded: successful.length,
    failed: items.filter((x) => x.failure).length,
    not_attempted: items.filter((x) => x.state === 'not_attempted').length,
  }
  const summary = {
    ok,
    op,
    persistence,
    targets: targets.length,
    affected: affected.length,
    observations: observations.length,
    artifacts: artifacts.length,
    failure,
  }
  return {
    version: 1,
    ok,
    op,
    targets,
    affected,
    persistence,
    observations,
    artifacts,
    failure,
    summary,
    domain: {
      op,
      ok,
      complete: ok,
      committed: ok,
      persistence,
      targets,
      affected,
      observations,
      artifacts,
      failure: failure ? { ...failure } : null,
      batch,
    },
  }
}

// Each call goes through the single-item invoker, authorization, revision checks and checkpoint.
// A known pre-write refusal does not undo earlier items. Unknown or revoked work stops the series.
export async function runObjectBatch(
  op: string,
  input: unknown,
  invoke: (args: JsonRecord) => Promise<OperatorReceipt>,
): Promise<OperatorReceipt> {
  const jobs = acceptsBatch(op) ? jobsFor(op, input) : null
  if (!jobs) return rejectedReceipt(op, 'invalid_params')
  const items: BatchItem[] = []
  const successful: OperatorReceipt[] = []
  const touched = new Set<string>()
  let stopped = false
  for (const job of jobs) {
    if (stopped) {
      items.push(itemFor(job.target))
      continue
    }
    let result: OperatorReceipt
    try {
      result = await invoke(job.input)
      if (result.ok) {
        if (
          result.op !== op ||
          !isDeepStrictEqual(result.targets, [job.target]) ||
          result.affected.some((ref) => !('id' in ref) || touched.has(ref.id))
        ) {
          result = handlerFailureReceipt(op, 'blender-session', 'write')
        } else {
          for (const ref of result.affected) if ('id' in ref) touched.add(ref.id)
          successful.push(result)
        }
      }
    } catch {
      result = handlerFailureReceipt(op, 'blender-session', 'write')
    }
    items.push(itemFor(job.target, result))
    const f = result.failure
    stopped =
      !!f &&
      (f.recovery === 'needs_recovery' ||
        f.scene_changed !== false ||
        (f.code === 'scope_conflict' && !sharedMeshRefusal(result, job.target, touched)) ||
        [
          'scope_forbidden',
          'session_required',
          'session_not_ready',
          'caller_identity_required',
          'modeling_recovery_required',
        ].includes(f.code))
  }
  return aggregate(op, items, successful)
}

function validRefs(value: unknown): OperatorResourceRef[] | null {
  if (!Array.isArray(value) || value.length > 2) return null
  const refs: OperatorResourceRef[] = []
  for (const x of value) {
    const ref = readResourceRef(x)
    if (!ref) return null
    refs.push(ref)
  }
  return refs
}

// Never surface arbitrary backend details, paths or supplied labels in the compact text.
export function batchProjection(v: unknown) {
  if (
    !isPlainRecord(v) ||
    typeof v.op !== 'string' ||
    !acceptsBatch(v.op) ||
    !isPlainRecord(v.domain)
  )
    return null
  const batch = v.domain.batch
  if (
    !isPlainRecord(batch) ||
    !Array.isArray(batch.items) ||
    !Array.isArray(v.targets) ||
    batch.items.length !== v.targets.length ||
    !batch.items.length ||
    batch.items.length > OBJECT_BATCH_LIMIT
  )
    return null
  const items = []
  for (const [index, item] of batch.items.entries()) {
    if (!isPlainRecord(item)) return null
    const target = readResourceRef(item.target)
    const affected = validRefs(item.affected)
    if (
      !target ||
      target.kind !== 'object' ||
      !isDeepStrictEqual(target, v.targets[index]) ||
      !affected
    )
      return null
    const { state, code, ok } = item
    if (
      !['applied', 'rejected', 'compensated', 'needs_recovery', 'not_attempted'].includes(
        String(state),
      ) ||
      ok !== (state === 'applied')
    )
      return null
    if (ok || state === 'not_attempted' ? code !== null : !isDeclaredFailure(v.op, code))
      return null
    if (affected.length !== (ok ? 2 : 0)) return null
    items.push({ target, state, ok, code, affected })
  }
  const succeeded = items.filter((x) => x.ok).length
  const notAttempted = items.filter((x) => x.state === 'not_attempted').length
  if (v.ok !== (succeeded === items.length) || v.domain.complete !== v.ok) return null
  return {
    items,
    succeeded,
    failed: items.length - succeeded - notAttempted,
    not_attempted: notAttempted,
  }
}

export function decimationProjection(v: unknown) {
  if (
    !isPlainRecord(v) ||
    v.ok !== false ||
    v.op !== 'modeling_mesh_decimate' ||
    !isPlainRecord(v.domain)
  )
    return null
  const d = v.domain.decimation
  if (
    !isPlainRecord(d) ||
    d.status !== 'not_reduced' ||
    v.domain.op !== v.op ||
    v.domain.committed !== false ||
    v.domain.ok !== false
  )
    return null
  const { before_triangles: before, after_triangles: after } = d
  if (
    typeof before !== 'number' ||
    typeof after !== 'number' ||
    !Number.isSafeInteger(before) ||
    !Number.isSafeInteger(after) ||
    before <= 0 ||
    after < before
  )
    return null
  return { status: 'not_reduced', before_triangles: before, after_triangles: after }
}
