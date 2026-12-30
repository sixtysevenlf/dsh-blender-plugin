/**
 * 6.10 结构化交付门聚合：只读复查验收版本、规则、资源、覆盖、原始 findings、例外声明与可信人工决定；
 * 无数据、过期、降级、未知分类、未批准策略或未接受高风险一律 fail closed；不写账本、不自动完成、不放宽 gate_deliver。
 * 公开导出保持原接口；实现按类型、策略、归一化、校验、决定与评估拆分在 delivery-gate-*.ts。
 */
import { aggregateDeliveryGate } from './delivery-gate-aggregate.js'
import type {
  DeliveryGateAggregate,
  DeliveryGateInput,
  DeliveryGateStatus,
  DeliveryGateSummary,
  DeliveryEvaluationRecord,
  DeliveryFinding,
  DeliveryFindingRisk,
  DeliveryProjectionContext,
  DeliveryStage,
  DeliveryTreeNode,
  DeliveryVerdictState,
} from './delivery-gate-types.js'
import { uniq } from './delivery-gate-utils.js'
import type { DerivedLedger, DerivedTask } from './types.js'

export { DELIVERY_GATE_SCHEMA_VERSION } from './delivery-gate-types.js'
export { APPROVED_HIGH_RISK_V1 } from './delivery-gate-policy.js'
export { aggregateDeliveryGate }
export type {
  DeliveryGateAggregate,
  DeliveryGateInput,
  DeliveryGateStatus,
  DeliveryGateSummary,
  DeliveryEvaluationRecord,
  DeliveryFinding,
  DeliveryFindingRisk,
  DeliveryProjectionContext,
  DeliveryStage,
  DeliveryVerdictState,
}

export function projectTaskDelivery(
  task: DerivedTask,
  ledger: DerivedLedger,
  scope: { sessionId: string },
  context: DeliveryProjectionContext | undefined,
  redact?: (value: string, max?: number) => string,
): DeliveryGateAggregate {
  return aggregateDeliveryGate({
    task: {
      taskId: task.id,
      sessionId: scope.sessionId,
      acceptanceVersion: task.acceptance.version,
      requirements: context?.requirementsByTask?.[task.id],
    },
    expectedRuleVersion: context?.expectedRuleVersion,
    highRiskPolicy: context?.highRiskPolicy,
    currentResources: context?.currentResources ?? ledger.resources,
    evaluations: context?.evaluationsByTask?.[task.id] ?? [],
    ledgerEvidence: task.evidence,
    decisions: context?.decisions,
    stage: context?.stage ?? 'final',
    ...(context?.evaluationBlockersByTask?.[task.id]
      ? { evaluationBlockers: context.evaluationBlockersByTask[task.id] }
      : {}),
    optionalEvidence: { images: task.evidence.filter((item) => item.kind === 'image').length },
    sanitizeText: redact,
  })
}

export function summarizeDeliveryGate(tree: readonly DeliveryTreeNode[]): DeliveryGateSummary {
  const items: DeliveryGateAggregate[] = []
  const walk = (nodes: readonly DeliveryTreeNode[]): void => {
    for (const node of nodes) {
      items.push(node.delivery)
      if (node.children) walk(node.children)
    }
  }
  walk(tree)
  const releasedCount = items.filter((item) => item.status === 'released').length
  const blockedCount = items.filter((item) => item.status === 'blocked').length
  const deferredCount = items.filter((item) => item.status === 'deferred').length
  const status: DeliveryGateStatus =
    items.length === 0 || blockedCount > 0 ? 'blocked' : deferredCount > 0 ? 'deferred' : 'released'
  return {
    status,
    clean: status === 'released' && items.every((item) => item.clean),
    taskCount: items.length,
    releasedCount,
    blockedCount,
    deferredCount,
    reasons: uniq([
      ...(items.length === 0 ? ['delivery-no-tasks'] : []),
      ...items.flatMap((item) => item.reasons),
    ]),
  }
}
