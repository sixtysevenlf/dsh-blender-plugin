/**
 * 建模算子内部核心类型：目录描述、受信调用上下文、域结果与版本化回执。
 * 动作集合、schema 与错误目录均由生成导出提供，这里不复制权威表。
 */

export type OperatorRole = 'main' | 'sub'
export type OperatorTier = 'host-local' | 'blender-session' | 'pure-compute'
export type OperatorEffect = 'read' | 'write'
export type OperatorOwner = 'H' | 'P' | 'C'
export type OperatorPersistence = 'keep_live' | 'bake'
export type OperatorSceneChanged = boolean | 'unknown'
export type OperatorRecovery = 'rejected_before_write' | 'compensated' | 'needs_recovery'
export type OperatorCoverage = 'complete' | 'partial' | 'unavailable'
export type OperatorView = 'base' | 'evaluated'
export type OperatorRegistrationErrorCode =
  'unknown_operator' | 'duplicate_operator' | 'schema_mismatch' | 'invalid_registration'

/** 受信宿主提供的调用者身份；不从模型参数读取。 */
export interface OperatorCaller {
  id: string
  role: OperatorRole
}

/** 活动会话事实：id 非空、active 与 authorized 均为布尔事实。 */
export interface OperatorSessionFact {
  id: string
  active: boolean
  authorized: boolean
}

/** 显式写范围：exclusive 覆盖全部，resources 仅覆盖列出的资源 id。 */
export type OperatorScopeFact =
  { id: string; kind: 'exclusive' } | { id: string; kind: 'resources'; resources: string[] }

/** 写前检查点事实；id/identity/digest 必须非空且 verified 为真才可信。 */
export interface OperatorCheckpointFact {
  id: string
  verified: boolean
  identity: string
  digest: string
}

/** 域自述的补偿与宿主独立核对的恢复结果使用同一三元组。 */
export interface OperatorCompensation {
  checkpoint_id: string
  identity: string
  digest: string
}

/** 由受信宿主单独提供的调用上下文；verifyRestoration 是失败后独立复核恢复状态的可信回调。 */
export interface OperatorContext {
  caller: OperatorCaller
  session?: OperatorSessionFact | null
  scope?: OperatorScopeFact | null
  checkpoint?: OperatorCheckpointFact | null
  verifyRestoration?: (checkpoint: OperatorCheckpointFact) => OperatorCompensation | undefined
}

export interface OperatorResourceRef {
  id: string
  kind: string
  revision: number
  generation: number
}

/** Host-local 任务动作的稳定任务引用。 */
export interface OperatorTaskRef {
  task_id: string
  acceptance_version: number
}

export type OperatorTargetRef = OperatorResourceRef | OperatorTaskRef

/** Invoker 从已校验参数提取的写请求事实；回执只消费该受信视图。 */
export interface OperatorWriteRequest {
  primary: OperatorResourceRef | null
  modifier: OperatorResourceRef | null
  cutter: OperatorResourceRef | null
  consuming: boolean
  persistence: unknown
  taskId: string | null
  acceptanceVersion: number | null
  revises: boolean
  /** 合并等有序动作的完整目标列表（保持请求顺序）。 */
  orderedTargets: OperatorResourceRef[]
  /** join_world_space 的显式 consume_sources 事实。 */
  consumesSources: boolean
  /** 独立复制动作的源对象（仅被读取，不推进）。 */
  copySource: OperatorResourceRef | null
}

/** Invoker 从已校验参数提取的读请求事实。 */
export interface OperatorReadRequest {
  targets: OperatorResourceRef[]
  view: OperatorView | null
  taskId: string | null
}

export interface OperatorRequestFacts {
  write: OperatorWriteRequest
  read: OperatorReadRequest
}

export interface OperatorObservation {
  target: OperatorResourceRef
  view: OperatorView
  revisions: Record<string, number>
  digest: string
  coverage: OperatorCoverage
  data: unknown
}

export interface OperatorArtifact {
  id: string
  kind: string
  reference: string
  [key: string]: unknown
}

export interface OperatorFailure {
  code: string
  scene_changed: OperatorSceneChanged
  recovery: OperatorRecovery
}

export interface OperatorSummary {
  ok: boolean
  op: string
  persistence: OperatorPersistence | null
  targets: number
  affected: number
  observations: number
  artifacts: number
  failure: OperatorFailure | null
}

/** OperatorReceipt v1：固定信封字段 + 原始域字段 + 模型可读紧凑摘要。 */
export interface OperatorReceipt {
  version: 1
  ok: boolean
  op: string
  targets: OperatorTargetRef[]
  affected: OperatorTargetRef[]
  persistence: OperatorPersistence | null
  observations: OperatorObservation[]
  artifacts: OperatorArtifact[]
  failure: OperatorFailure | null
  domain: OperatorDomainResult | null
  summary: OperatorSummary
}

export interface OperatorDomainFailure {
  code?: string
  scene_changed?: OperatorSceneChanged
  recovery?: OperatorRecovery
  [key: string]: unknown
}

/** 受控域回调的返回形状；原始额外字段保留在 receipt.domain。 */
export interface OperatorDomainResult {
  ok?: boolean
  committed?: boolean
  complete?: boolean
  persistence?: OperatorPersistence | null
  targets?: OperatorTargetRef[]
  affected?: OperatorTargetRef[]
  observations?: OperatorObservation[]
  artifacts?: OperatorArtifact[]
  failure?: OperatorDomainFailure | null
  compensation?: OperatorCompensation
  [key: string]: unknown
}

export interface OperatorErrorDescription {
  code: string
  source: 'shared' | 'domain'
  owner?: OperatorOwner
  retryable?: boolean
  description?: string
}

export interface OperatorDescription {
  op: string
  summary: string
  owner: OperatorOwner
  tier: OperatorTier
  effect: OperatorEffect
  roles: OperatorRole[]
  family: string
  tags: string[]
  policy: Record<string, unknown>
  input: { sdk: Record<string, unknown>; validation: Record<string, unknown> }
  persistence: OperatorPersistence[]
  errors: OperatorErrorDescription[]
}

export interface OperatorRegisterOptions {
  tags?: unknown
  schema?: unknown
}

export interface OperatorDiscoveryFilter {
  tag?: string
  tier?: OperatorTier
  effect?: OperatorEffect
  family?: string
  owner?: OperatorOwner
}

export type OperatorHandler = (
  args: Readonly<Record<string, unknown>>,
  context: OperatorContext,
) => OperatorDomainResult | Promise<OperatorDomainResult>

export interface OperatorRegistry {
  register(op: string, handler: OperatorHandler, options?: OperatorRegisterOptions): void
  describe(op: string): OperatorDescription | undefined
  discover(filter?: OperatorDiscoveryFilter): OperatorDescription[]
}

export interface OperatorInvoker {
  invoke(op: string, args: unknown, context: OperatorContext): Promise<OperatorReceipt>
}
