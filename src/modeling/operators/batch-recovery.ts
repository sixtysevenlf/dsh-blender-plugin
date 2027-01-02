import { isDeepStrictEqual } from 'node:util'
import { snapshotContext } from './invoker-snapshot.js'
import { verifyCompensation } from './receipt-recovery.js'
import { readResourceRef } from './receipt.js'
import { isPlainRecord } from './registry.js'
import type { OperatorContext, OperatorReceipt, OperatorResourceRef } from './types.js'

const repair = 'modeling_mesh_repair'
const nativeId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function boundFailure(receipt: OperatorReceipt, target: OperatorResourceRef) {
  const d = receipt.domain
  return (
    receipt.op === repair &&
    receipt.ok === false &&
    d?.op === repair &&
    d.ok === false &&
    d.committed === false &&
    d.complete === false &&
    d.persistence === null &&
    isDeepStrictEqual(d.targets, [target]) &&
    isDeepStrictEqual(d.affected, []) &&
    isDeepStrictEqual(d.observations, []) &&
    isDeepStrictEqual(d.artifacts, []) &&
    d.failure?.scene_changed === false &&
    d.failure.code === receipt.failure?.code
  )
}

// Only the kernel's preflight knows that a particular managed mesh is shared.
// Gateway lease failures have no target-bound domain evidence.
export function sharedMeshRefusal(
  receipt: OperatorReceipt,
  target: OperatorResourceRef,
  touched: ReadonlySet<string>,
) {
  const d = receipt.domain
  const conflict = d?.mesh_conflict
  if (!isPlainRecord(conflict) || conflict.reason !== 'shared_mesh') return false
  const mesh = readResourceRef(conflict.mesh)
  return (
    boundFailure(receipt, target) &&
    d?.failure?.code === 'scope_conflict' &&
    d.failure.recovery === 'rejected_before_write' &&
    !Object.hasOwn(d, 'compensation') &&
    isDeepStrictEqual(conflict.target, target) &&
    mesh?.kind === 'mesh' &&
    mesh.id !== target.id &&
    !touched.has(mesh.id) &&
    typeof conflict.users === 'number' &&
    Number.isSafeInteger(conflict.users) &&
    conflict.users > 1
  )
}

function restoredScope(read: OperatorReceipt, target: OperatorResourceRef) {
  const d = read.domain
  const proof = d?.repair_checkpoint
  if (
    !read.ok ||
    read.op !== 'modeling_observe' ||
    !isPlainRecord(proof) ||
    typeof proof.id !== 'string' ||
    !nativeId.test(proof.id) ||
    !isPlainRecord(proof.before)
  )
    return null
  const { id, before } = proof
  const mesh = readResourceRef(proof.mesh)
  const [live] = read.observations
  if (
    !mesh ||
    mesh.kind !== 'mesh' ||
    mesh.id === target.id ||
    d?.ok !== true ||
    d.complete !== true ||
    d.committed !== false ||
    d.failure !== null ||
    d.persistence !== null ||
    !isDeepStrictEqual(d.affected, []) ||
    !isDeepStrictEqual(d.targets, [target]) ||
    read.observations.length !== 1 ||
    !isDeepStrictEqual(live.target, target) ||
    live.view !== 'base' ||
    live.coverage !== 'complete' ||
    live.revisions[mesh.id] !== mesh.revision ||
    live.revisions[target.id] !== target.revision ||
    typeof before.digest !== 'string' ||
    !isDeepStrictEqual(before, live) ||
    !isDeepStrictEqual(read.artifacts, [
      { id: 'obs-' + target.id, kind: 'observation', reference: live.digest },
    ])
  )
    return null
  return {
    checkpoint: { id, identity: target.id, digest: before.digest, verified: true },
    verifyRestoration: () => ({
      checkpoint_id: id,
      identity: live.target.id,
      digest: live.digest,
    }),
  }
}

// The original invoker has conservatively classified the write without a Host checkpoint.
// The next protected read delivers both the native pre-write fact and a fresh live observation.
export async function recoverBatchRepair(
  receipt: OperatorReceipt,
  rawTarget: unknown,
  context: OperatorContext,
  observe: (target: OperatorResourceRef) => Promise<OperatorReceipt>,
): Promise<OperatorReceipt> {
  const d = receipt.domain
  const target = readResourceRef(rawTarget)
  if (
    !target ||
    target.kind !== 'object' ||
    !boundFailure(receipt, target) ||
    receipt.failure?.recovery !== 'needs_recovery' ||
    d?.failure?.code !== 'unsupported' ||
    d.failure.recovery !== 'compensated' ||
    !d.compensation ||
    d.compensation.identity !== target.id ||
    d.committed !== false ||
    d.failure.scene_changed !== false
  )
    return receipt
  const trusted = snapshotContext(context)
  if (
    !trusted.caller ||
    !trusted.session?.active ||
    !trusted.session.authorized ||
    trusted.scope?.kind !== 'exclusive' ||
    trusted.scope.id !== trusted.session.id ||
    trusted.checkpoint ||
    trusted.verifyRestoration
  )
    return receipt
  const scope = restoredScope(await observe(target), target)
  if (
    !scope ||
    !verifyCompensation(
      d.committed,
      d.failure.scene_changed,
      { ...trusted, ...scope },
      d.compensation,
    )
  )
    return receipt
  const failure = { code: d.failure.code, scene_changed: false, recovery: 'compensated' as const }
  return { ...receipt, failure, summary: { ...receipt.summary, failure } }
}
