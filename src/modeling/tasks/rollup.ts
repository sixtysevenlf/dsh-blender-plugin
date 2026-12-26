import { checkTaskCompletion } from './freshness.js'
import type { DerivedLedger, DerivedTask } from './types.js'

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
