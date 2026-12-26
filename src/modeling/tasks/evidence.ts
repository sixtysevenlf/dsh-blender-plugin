import {
  checkTaskCompletion,
  deriveFreshLedger,
  validateEvidenceSubmission,
  type RevisionProvider,
} from './freshness.js'
import { parseTaskEvent } from './schema.js'
import { LedgerServiceError, createTaskLedgerService, type TaskLedgerService } from './service.js'
import type { LedgerStore } from './store.js'
import type { TaskEvent } from './types.js'

/** 证据登记/完成拒绝；携带任务、具体原因与未满足子项，便于 3.5 汇总复用。 */
export class EvidenceLedgerError extends LedgerServiceError {
  readonly taskId: string
  readonly reasons: readonly string[]
  readonly unmetChildren: readonly string[]

  constructor(taskId: string, reasons: readonly string[], unmetChildren: readonly string[] = []) {
    const unique = [...new Set(reasons)]
    super(
      'evidence-rejected',
      'task ' + taskId + ' rejected: ' + (unique.join(', ') || 'invalid evidence'),
    )
    this.name = 'EvidenceLedgerError'
    this.taskId = taskId
    this.reasons = unique
    this.unmetChildren = [...unmetChildren]
  }
}

function checkParsedEvent(
  events: readonly TaskEvent[],
  event: TaskEvent,
  provider: RevisionProvider,
): void {
  if (event.type === 'evidence/submitted') {
    const check = validateEvidenceSubmission(events, event, provider)
    if (!check.ok) throw new EvidenceLedgerError(event.taskId, check.reasons)
    return
  }
  if (event.type === 'task/accepted') {
    const ledger = deriveFreshLedger(events, provider)
    const check = checkTaskCompletion(
      ledger,
      event.taskId,
      event.acceptanceVersion,
      event.evidenceIds,
    )
    if (!check.ok) throw new EvidenceLedgerError(event.taskId, check.reasons, check.unmetChildren)
  }
}

/** 显式委托真实存储；在 provider 前用 parseTaskEvent 快照，并以同一解析值校验与追加。 */
function createGuardedStore(store: LedgerStore, provider: RevisionProvider): LedgerStore {
  const append = (event: TaskEvent): void => {
    const parsed = parseTaskEvent(event)
    if (parsed.type !== 'evidence/submitted' && parsed.type !== 'task/accepted') {
      store.append(parsed)
      return
    }
    store.transaction(() => {
      checkParsedEvent(store.read(), parsed, provider)
      store.append(parsed)
    })
  }
  const appendMany = (events: readonly TaskEvent[]): void => {
    if (events.length === 0) return
    const parsed = events.map((event) => parseTaskEvent(event))
    const guarded = parsed.some(
      (event) => event.type === 'evidence/submitted' || event.type === 'task/accepted',
    )
    if (!guarded) {
      store.appendMany(parsed)
      return
    }
    store.transaction(() => {
      let projected = store.read()
      for (const event of parsed) {
        checkParsedEvent(projected, event, provider)
        projected = [...projected, event]
      }
      store.appendMany(parsed)
    })
  }
  return {
    get file() {
      return store.file
    },
    get schemaVersion() {
      return store.schemaVersion
    },
    read: () => store.read(),
    append,
    appendMany,
    transaction: (run) => store.transaction(run),
    close: () => store.close(),
  }
}

/** 绑定真实存储与受信提供者的十方法账本服务；角色与审计完全复用 3.3。 */
export function createEvidenceLedger(
  store: LedgerStore,
  provider: RevisionProvider,
): TaskLedgerService {
  const base = createTaskLedgerService(createGuardedStore(store, provider))
  return {
    createTask: base.createTask,
    reviseAcceptance: base.reviseAcceptance,
    assign: base.assign,
    reportProgress: base.reportProgress,
    submitEvidence: base.submitEvidence,
    reportBlocked: base.reportBlocked,
    reportNeedsRecovery: base.reportNeedsRecovery,
    recordCompletion: base.recordCompletion,
    reopen: base.reopen,
    read: () => deriveFreshLedger(store.read(), provider),
  }
}
