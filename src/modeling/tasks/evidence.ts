import type { RevisionProvider } from './freshness.js'
import { LedgerServiceError, createTaskLedgerService, type TaskLedgerService } from './service.js'
import type { LedgerStore } from './store.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 受信入口必须携带真实 provider；缺失或方法不全直接拒绝，绝不降级为离线单参服务。 */
function assertProvider(provider: unknown): asserts provider is RevisionProvider {
  if (
    !isRecord(provider) ||
    typeof provider.resolveEvidence !== 'function' ||
    typeof provider.currentResource !== 'function' ||
    typeof provider.currentRuleVersion !== 'function'
  ) {
    throw new LedgerServiceError(
      'invalid-provider',
      'createEvidenceLedger requires resolveEvidence, currentResource and currentRuleVersion',
    )
  }
}

/** 返回绑定真实存储与受信 provider 的既有十方法账本服务。 */
export function createEvidenceLedger(
  store: LedgerStore,
  provider: RevisionProvider,
): TaskLedgerService {
  assertProvider(provider)
  return createTaskLedgerService(store, provider)
}
