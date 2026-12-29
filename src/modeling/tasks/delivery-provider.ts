/**
 * 1.31 交付门只读上下文提供器：把受监督核验的评估判定汇成 DeliveryProjectionContext，
 * 并只在当前作用域确实具备来源时向只读传输暴露。缺失来源时返回 undefined 或空资源表，
 * 让交付门保守阻断并保留已有 finding／缺口，不用历史或缓存冒充当前。
 */
import { isRecord } from './delivery-gate-utils.js'
import type {
  DecisionTrust,
  DeliveryEvaluationRecord,
  DeliveryProjectionContext,
  DeliveryStage,
  Requirements,
} from './delivery-gate-types.js'
import { convertVerifiedAssessment, evaluationDeliveryBlocker } from './evaluation-delivery.js'
import type { EvaluationEvidenceScope } from './evaluation-evidence.js'
import type { EvaluationProviderResolver } from './evaluation-provider-resolver.js'
import type { VerifiedAssessment } from './evaluation-refresh.js'
import type { ResourceStamp } from './types.js'

export interface DeliveryEvaluationEntry {
  taskId: string
  proof: VerifiedAssessment
}

export interface DeliveryContextBuildInput {
  entries: readonly DeliveryEvaluationEntry[]
  expectedRuleVersion?: string
  currentResources?: Readonly<Record<string, ResourceStamp>>
  requirementsByTask?: Readonly<Record<string, Partial<Requirements>>>
  decisions?: DecisionTrust
  stage?: DeliveryStage
  highRiskRuleVersion?: string
  evaluationBlockersByTask?: Readonly<Record<string, readonly string[]>>
}

function cloneResources(
  input: Readonly<Record<string, ResourceStamp>> | undefined,
): Record<string, ResourceStamp> {
  const out: Record<string, ResourceStamp> = {}
  if (!isRecord(input)) return out
  for (const [id, stamp] of Object.entries(input)) {
    if (isRecord(stamp) && typeof stamp.resourceId === 'string') out[id] = { ...stamp }
  }
  return out
}

function deriveRuleVersion(
  explicit: string | undefined,
  records: readonly DeliveryEvaluationRecord[],
): string | undefined {
  if (typeof explicit === 'string' && explicit.trim() !== '') return explicit
  const versions = [...new Set(records.map((record) => record.ruleVersion))]
  return versions.length === 1 ? versions[0] : undefined
}

function collectEntries(input: DeliveryContextBuildInput) {
  const evaluationsByTask: Record<string, DeliveryEvaluationRecord[]> = Object.create(null)
  const blockersByTask: Record<string, string[]> = Object.create(null)
  const records: DeliveryEvaluationRecord[] = []
  for (const [taskId, list] of Object.entries(input.evaluationBlockersByTask ?? {})) {
    if (typeof taskId === 'string' && Array.isArray(list)) {
      blockersByTask[taskId] = list.filter((item): item is string => typeof item === 'string')
    }
  }
  for (const entry of input.entries) {
    if (!isRecord(entry) || typeof entry.taskId !== 'string' || entry.taskId.trim() === '') continue
    const reasons = blockersByTask[entry.taskId] ?? []
    try {
      const outcome = convertVerifiedAssessment(entry.proof, {
        taskId: entry.taskId,
        ...(input.highRiskRuleVersion === undefined
          ? {}
          : { highRiskRuleVersion: input.highRiskRuleVersion }),
      })
      if (outcome.record) {
        const list = evaluationsByTask[entry.taskId] ?? []
        list.push(outcome.record)
        evaluationsByTask[entry.taskId] = list
        records.push(outcome.record)
      } else {
        reasons.push(...(outcome.reasons.length ? outcome.reasons : ['evaluation-invalid']))
      }
      const blocker = evaluationDeliveryBlocker(entry.proof)
      if (blocker) reasons.push(blocker)
    } catch {
      // A second valid assessment must not hide a source that failed during conversion.
      reasons.push('evaluation-source-missing')
    }
    if (reasons.length) blockersByTask[entry.taskId] = [...new Set(reasons)]
  }
  return { evaluationsByTask, blockersByTask, records }
}

/** 仅从已核验条目构造上下文；无任何条目时返回 undefined（由交付门报缺失）。 */
export function buildDeliveryContext(
  input: DeliveryContextBuildInput,
): DeliveryProjectionContext | undefined {
  if (!isRecord(input) || !Array.isArray(input.entries) || input.entries.length === 0) {
    return undefined
  }
  const { evaluationsByTask, blockersByTask, records } = collectEntries(input)
  const expectedRuleVersion = deriveRuleVersion(input.expectedRuleVersion, records)
  const context: DeliveryProjectionContext = {
    evaluationsByTask,
    currentResources: cloneResources(input.currentResources),
    stage: input.stage ?? 'final',
  }
  if (expectedRuleVersion !== undefined) context.expectedRuleVersion = expectedRuleVersion
  if (isRecord(input.requirementsByTask)) {
    context.requirementsByTask = input.requirementsByTask
  }
  if (isRecord(input.decisions)) context.decisions = input.decisions
  if (Object.keys(blockersByTask).length > 0) {
    context.evaluationBlockersByTask = blockersByTask
  }
  return context
}

/** 只读传输经同一已登记作用域读取上下文；缺失、抛错或畸形一律视为没有实时来源。 */
export function resolveDeliveryContext(
  resolver: EvaluationProviderResolver | undefined,
  scope: EvaluationEvidenceScope,
): DeliveryProjectionContext | undefined {
  if (!resolver || typeof resolver.deliveryFor !== 'function') return undefined
  let value: unknown
  try {
    value = resolver.deliveryFor(scope)
  } catch {
    return undefined
  }
  return isRecord(value) ? (value as unknown as DeliveryProjectionContext) : undefined
}
