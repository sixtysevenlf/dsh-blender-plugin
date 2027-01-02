/**
 * 版本化建模任务账本的数据模型。
 * 事件只追加；当前状态由 reducer 纯派生，不以当前状态覆写历史。
 */
export const LEDGER_SCHEMA_VERSION = 1

/** 事件执行者；身份随事件携带，不接受模型自报的身份入参。 */
export interface Actor {
  id: string
  role: 'main' | 'sub'
}

/** 任务预算的闭合形状；limit 为非负有限数，文本字段仅作不可信描述。 */
export interface TaskBudget {
  kind: 'hard' | 'planned'
  metric: string
  unit: string
  scope: string
  limit: number
  source: string
}

/** 任务结构化需求；六项固定，budgets 可为空数组。 */
export interface TaskRequirements {
  goal: string
  constraints: string
  delivery: string
  acceptance: string
  parameters: string
  budgets: TaskBudget[]
}

/** 不可变验收版本；修订时追加新版本并指向上一版本。 */
export interface AcceptanceVersion {
  version: number
  criteria: string[]
  source: 'user-request' | 'main-decision'
  reason: string
  parentVersion: number | null
  requirements?: TaskRequirements
  sourceText?: string
}

export type ResourceKind =
  'object' | 'mesh' | 'material' | 'modifier' | 'node_tree' | 'scene_setting'

/** 证据绑定的资源修订戳；kind/generation 为可选成对元数据。 */
export interface ResourceStamp {
  resourceId: string
  revision: number
  kind?: ResourceKind
  generation?: number
}

export type EvidenceCoverage = 'complete' | 'partial' | 'unavailable'

/** 证据登记记录；新鲜度在派生时按当前验收版本与资源修订重算。 */
export interface EvidenceRecord {
  id: string
  kind: string
  ref: string
  digest: string | null
  resources: ResourceStamp[]
  ruleVersion: string
  acceptanceVersion: number
  coverage?: EvidenceCoverage
}

export interface PendingRecovery {
  taskId: string
  eventId: string
  source: ResourceStamp
  targets: ResourceStamp[]
  previousIds: string[]
  sceneBound: boolean
}

export type RecoveryLedgerLocator = (
  exec: unknown,
  profile: string,
) => { file: string; caller: Actor & { parentId?: string } } | undefined

/** 宿主签发的人工决定引用；本任务只携带，不验签。 */
export interface HumanDecisionRef {
  decisionId: string
  scope: string
  sessionId: string
  taskId: string
  fingerprint: string
}

/** 所有账本事件共有的信封字段。 */
interface EventEnvelope {
  seq: number
  id: string
  at: number
  actor: Actor
}

/** 逐项保留独立证明。旧账本单故障回执无 prior。 */
export interface RecoveryMatch {
  /** Old per-target rows may refer to the same verified source incident. */
  incidentId?: string
  failureEventId: string
  receiptId: string
}
export interface RecoveryReceipt extends RecoveryMatch {
  prior?: RecoveryMatch[]
}

/** 12 类账本事件；resource/revised 的 taskId 固定为 null。 */
export type TaskEvent =
  | (EventEnvelope & {
      type: 'task/created'
      taskId: string
      parentId: string | null
      rootId: string
      order: number
      title: string
      required: boolean
      acceptance: AcceptanceVersion
    })
  | (EventEnvelope & { type: 'acceptance/revised'; taskId: string; acceptance: AcceptanceVersion })
  | (EventEnvelope & { type: 'task/assigned'; taskId: string; assignee: Actor })
  | (EventEnvelope & { type: 'progress/reported'; taskId: string; note: string; percent?: number })
  | (EventEnvelope & { type: 'evidence/submitted'; taskId: string; evidence: EvidenceRecord })
  | (EventEnvelope & {
      type: 'resource/revised'
      taskId: null
      resourceId: string
      revision: number
    })
  | (EventEnvelope & { type: 'task/blocked'; taskId: string; reason: string; dependsOn: string[] })
  | (EventEnvelope & { type: 'task/needs-recovery'; taskId: string; reason: string })
  | (EventEnvelope & {
      type: 'task/accepted'
      taskId: string
      acceptanceVersion: number
      evidenceIds: string[]
    })
  | (EventEnvelope & {
      type: 'task/reopened'
      taskId: string
      reason: string
      recovery?: RecoveryReceipt
    })
  | (EventEnvelope & {
      type: 'attempt/rejected'
      taskId: string
      attempted: string
      reason: string
    })
  | (EventEnvelope & { type: 'decision/referenced'; taskId: string; decision: HumanDecisionRef })

/** 上层证据复核可报告的纯事实问题。 */
export type EvidenceIssue =
  | 'resource-revision'
  | 'resource-unavailable'
  | 'rule-version'
  | 'evidence-missing'
  | 'coverage-incomplete'

/** 派生过期原因的固定标识。 */
export type StaleReason =
  | 'acceptance-version'
  | 'resource-revision'
  | 'resource-unavailable'
  | 'rule-version'
  | 'evidence-missing'
  | 'coverage-incomplete'
  | 'reopened'
  | 'blocked'
  | 'needs-recovery'
  | 'children-not-fresh'

/** 派生证据：原始记录加上按当前验收版本与资源修订重算的新鲜度。 */
export interface DerivedEvidence extends EvidenceRecord {
  fresh: boolean
  staleReasons: StaleReason[]
}

/** 最近一次进度报告。 */
export interface DerivedProgress {
  note: string
  percent: number | null
  at: number
  actor: Actor
  seq: number
}

/** 最近一次 task/accepted 的完成记录；重开不删除它。 */
export interface DerivedCompletion {
  acceptanceVersion: number
  evidenceIds: string[]
  at: number
  actor: Actor
  seq: number
}

/** 单个任务的派生状态；done 与 staleDone 是当前推导结果，不是永久布尔真相。 */
export interface DerivedTask {
  id: string
  parentId: string | null
  rootId: string
  order: number
  title: string
  required: boolean
  acceptance: AcceptanceVersion
  acceptanceHistory: AcceptanceVersion[]
  assignee: Actor | null
  progress: DerivedProgress | null
  blocked: boolean
  needsRecovery: boolean
  evidence: DerivedEvidence[]
  completion: DerivedCompletion | null
  done: boolean
  staleDone: boolean
  /** done 为假的原因标识；没有完成记录时也会列出当前阻断项。 */
  staleReasons: StaleReason[]
  unmetChildren: string[]
  history: TaskEvent[]
}

/** 整个账本的派生结果。 */
export interface DerivedLedger {
  schemaVersion: number
  events: TaskEvent[]
  resources: Record<string, number>
  roots: string[]
  tasks: Record<string, DerivedTask>
}
