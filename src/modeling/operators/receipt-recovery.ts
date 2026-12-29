/**
 * 恢复证据：校验可信检查点事实，并只接受受信恢复验证器与自报补偿同时匹配的结果。
 * 自报补偿、未验证检查点、已提交场景或验证器异常/不匹配都失败关闭。
 */
import { isPlainRecord as isRecord } from './registry.js'
import type {
  OperatorCheckpointFact,
  OperatorCompensation,
  OperatorRole,
  OperatorScopeFact,
} from './types.js'

export interface OperatorTrustedContext {
  caller: { id: string; role: OperatorRole } | null
  session: { id: string; active: boolean; authorized: boolean } | null
  scope: OperatorScopeFact | null
  checkpoint: OperatorCheckpointFact | null
  verifyRestoration:
    ((checkpoint: OperatorCheckpointFact) => OperatorCompensation | undefined) | null
}
export function isNonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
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
export function verifyCompensation(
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
