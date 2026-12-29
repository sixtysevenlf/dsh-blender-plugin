import { checkTaskCompletion, deriveFreshLedger, type RevisionProvider } from './freshness.js'
import { deriveLedger } from './reducer.js'
import type {
  DerivedLedger,
  DerivedTask,
  EvidenceIssue,
  RecoveryReceipt,
  TaskEvent,
} from './types.js'

/** 完成拒绝时指向具体未满足节点及原因。 */
export interface TaskBlocker {
  taskId: string
  reasons: string[]
}

export interface CompletionBlockers {
  ok: boolean
  reasons: string[]
  unmetChildren: string[]
  blockers: TaskBlocker[]
}

export interface RecoveryProof extends RecoveryReceipt {
  taskId: string
}

export interface RecoveryProvider extends RevisionProvider {
  verifiedRecovery?(taskId: string, failureEventId: string): RecoveryProof | undefined
}

const OPAQUE_ID = /^[A-Za-z0-9._:-]+$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function latestFailureEventId(task: DerivedTask): string | null {
  for (let index = task.history.length - 1; index >= 0; index -= 1) {
    const event = task.history[index]
    if (event.type === 'task/needs-recovery') return event.id
  }
  return null
}

/** 仅当任务当前待恢复且提供者给出严格匹配的独立回执时返回可写入的 RecoveryReceipt。 */
export function resolveRecoveryReceipt(
  provider: RecoveryProvider | undefined,
  task: DerivedTask,
): RecoveryReceipt | undefined {
  if (!provider || !task.needsRecovery) return undefined
  const verify = provider.verifiedRecovery
  if (typeof verify !== 'function') return undefined
  const failureEventId = latestFailureEventId(task)
  if (failureEventId === null) return undefined
  let proof: unknown
  try {
    proof = verify.call(provider, task.id, failureEventId)
  } catch {
    return undefined
  }
  if (!isRecord(proof)) return undefined
  if (proof.taskId !== task.id || proof.failureEventId !== failureEventId) return undefined
  if (typeof proof.receiptId !== 'string' || !OPAQUE_ID.test(proof.receiptId)) return undefined
  return { failureEventId, receiptId: proof.receiptId }
}

/** read 与 recordCompletion 共用的派生：有 provider 走受信新鲜度，无 provider 仅保留无资源旧回放。 */
export function deriveServiceLedger(
  events: readonly TaskEvent[],
  provider?: RevisionProvider,
): DerivedLedger {
  if (provider) return deriveFreshLedger(events, provider)
  const checks = new Map<number, readonly EvidenceIssue[]>()
  for (const event of events) {
    if (event.type !== 'evidence/submitted') continue
    const untrusted = event.evidence.coverage !== undefined || event.evidence.resources.length > 0
    checks.set(event.seq, untrusted ? ['resource-unavailable'] : [])
  }
  return deriveLedger(events, checks)
}

function childReasons(task: DerivedTask): string[] {
  const reasons =
    task.completion === null ? ['not-completed', ...task.staleReasons] : task.staleReasons
  const unique = [...new Set(reasons)]
  return unique.length > 0 ? unique : ['not-completed']
}

/**
 * 复用 checkTaskCompletion 与 DerivedTask.unmetChildren 链汇总完成拒绝：
 * 目标自身原因 + 仅展开必需且失效的后代（含深层叶子），不重复资源检查。
 */
export function collectCompletionBlockers(
  ledger: DerivedLedger,
  taskId: string,
  acceptanceVersion: number,
  evidenceIds: readonly string[],
): CompletionBlockers {
  const check = checkTaskCompletion(ledger, taskId, acceptanceVersion, evidenceIds)
  const task = Object.hasOwn(ledger.tasks, taskId) ? ledger.tasks[taskId] : undefined
  const reasons = [...new Set(check.reasons)]
  const blockers: TaskBlocker[] = []
  if (reasons.length > 0) blockers.push({ taskId, reasons })
  const seen = new Set<string>([taskId])
  const pending = task ? [...task.unmetChildren] : []
  for (let index = 0; index < pending.length; index += 1) {
    const childId = pending[index]
    if (seen.has(childId)) continue
    seen.add(childId)
    const child = Object.hasOwn(ledger.tasks, childId) ? ledger.tasks[childId] : undefined
    if (!child) continue
    blockers.push({ taskId: childId, reasons: childReasons(child) })
    pending.push(...child.unmetChildren)
  }
  return {
    ok: check.ok && blockers.length === 0,
    reasons,
    unmetChildren: [...check.unmetChildren],
    blockers,
  }
}
