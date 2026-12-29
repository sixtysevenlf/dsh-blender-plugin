/**
 * 3.9 建模只读传输的客户端安全契约：无 node: 或服务端依赖，供 3.10 React 客户端直接 import。
 * 所有 RPC 成功值位于 { ok: true, value }；失败为 { ok: false, error: { code, message, details } }。
 */
export const MODELING_READ_RPC_CHANNEL = '/dsh-blender-modeling'
export const MODELING_READ_PROTOCOL = 1 as const
export const MODELING_READ_MAX_WAIT_MS = 30_000
export const MODELING_READ_CAPABILITY_TTL_MS = 5 * 60_000
export const MODELING_READ_ENDPOINTS = ['status', 'open', 'snapshot', 'changes'] as const
export type ModelingReadEndpoint = (typeof MODELING_READ_ENDPOINTS)[number]

/** 1.3 实测的两端原生接入路径；两者共用同一 owner RPC 通道与会话侧栏槽。 */
export const MODELING_READ_HOST_SUPPORT = Object.freeze({
  web: Object.freeze({
    transport: 'connection.rpc',
    channel: MODELING_READ_RPC_CHANNEL,
    view: 'sidebar.right.pane.tab',
  }),
  desktop: Object.freeze({
    transport: 'connection.rpc',
    channel: MODELING_READ_RPC_CHANNEL,
    view: 'sidebar.right.pane.tab',
  }),
})

export type ModelingReadFailureCode =
  | 'forbidden'
  | 'disabled'
  | 'invalid_params'
  | 'not_found'
  | 'session_unavailable'
  | 'task_unavailable'
  | 'ledger_unavailable'
  | 'capability_invalid'
  | 'capability_expired'
  | 'cursor_invalid'
  | 'unavailable'

export interface ModelingReadFailure {
  ok: false
  error: {
    code: ModelingReadFailureCode
    message: string
    details: Record<string, unknown>
  }
}
export interface ModelingReadSuccess<T> {
  ok: true
  value: T
}
export type ModelingReadResult<T> = ModelingReadSuccess<T> | ModelingReadFailure

export interface ModelingReadCursor {
  version: 1
  seq: number
  revision: string
}
export interface ModelingReadStatusValue {
  protocol: typeof MODELING_READ_PROTOCOL
  enabled: boolean
  projection: boolean
  transport: boolean
  panel: boolean
}
export interface ModelingReadOpenRequest {
  sessionId: string
  taskId?: string
}
export interface ModelingReadSnapshotRequest {
  token: string
  cursor?: ModelingReadCursor
}
export interface ModelingReadChangesRequest {
  token: string
  cursor?: ModelingReadCursor
  waitMs?: number
}

export type ModelingReadActor = { id: string; role: 'main' | 'sub' }
export type ModelingReadResourceKind =
  'object' | 'mesh' | 'material' | 'modifier' | 'node_tree' | 'scene_setting'
export type ModelingReadStaleReason =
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
export type ModelingReadEvidenceCoverage = 'complete' | 'partial' | 'unavailable'
export type ModelingReadTaskStatus =
  'done' | 'stale_done' | 'blocked' | 'needs_recovery' | 'in_progress' | 'pending'

export interface ModelingReadAcceptance {
  version: number
  source: 'user-request' | 'main-decision'
  reason: string
  parentVersion: number | null
  criteria: string[]
  requirements: {
    goal: string
    constraints: string
    delivery: string
    acceptance: string
    parameters: string
    budgets: Array<{
      kind: 'hard' | 'planned'
      metric: string
      unit: string
      scope: string
      limit: number
      source: string
    }>
  } | null
  sourceText: string | null
  historyVersions: number[]
}
export interface ModelingReadEvidence {
  id: string
  kind: string
  ref: string
  digest: string | null
  resources: Array<{
    resourceId: string
    revision: number
    kind?: ModelingReadResourceKind
    generation?: number
  }>
  ruleVersion: string
  acceptanceVersion: number
  coverage: ModelingReadEvidenceCoverage | null
  fresh: boolean
  staleReasons: ModelingReadStaleReason[]
  submittedBy: ModelingReadActor | null
  submittedAt: number | null
  seq: number | null
}
export interface ModelingReadNode {
  id: string
  parentId: string | null
  rootId: string
  order: number
  title: string
  required: boolean
  status: ModelingReadTaskStatus
  done: boolean
  staleDone: boolean
  blocked: boolean
  needsRecovery: boolean
  staleReasons: ModelingReadStaleReason[]
  unmetChildren: string[]
  assignee: ModelingReadActor | null
  acceptance: ModelingReadAcceptance
  progress: {
    note: string
    percent: number | null
    at: number
    actor: ModelingReadActor
    seq: number
  } | null
  blockers: {
    blocked: boolean
    blockedReason: string | null
    dependsOn: string[]
    needsRecovery: boolean
    recoveryReason: string | null
    unmetChildren: string[]
    staleReasons: ModelingReadStaleReason[]
  }
  evidence: ModelingReadEvidence[]
  completion: {
    acceptanceVersion: number
    evidenceIds: string[]
    at: number
    actor: ModelingReadActor
    seq: number
  } | null
  reopened: { seq: number; at: number; actor: ModelingReadActor; reason: string } | null
  delivery?: Record<string, unknown>
  children: ModelingReadNode[]
}
export interface ModelingReadEvent {
  seq: number
  id: string
  type: string
  at: number
  actor: ModelingReadActor
  taskId: string | null
  [detail: string]: unknown
}
export interface ModelingReadDeliveryGateSummary {
  status: 'blocked' | 'deferred' | 'released'
  clean: boolean
  taskCount: number
  releasedCount: number
  blockedCount: number
  deferredCount: number
  reasons: string[]
}
export interface ModelingReadSnapshot {
  schemaVersion: number
  scope: { taskId: string | null }
  cursor: ModelingReadCursor
  roots: string[]
  tree: ModelingReadNode[]
  events: ModelingReadEvent[]
  resourceRevisions: Record<string, number>
  summary: Record<string, number>
  deliveryGate?: ModelingReadDeliveryGateSummary
}
export interface ModelingReadOpenValue {
  protocol: typeof MODELING_READ_PROTOCOL
  token: string
  expiresAt: number
  snapshot: ModelingReadSnapshot
}
export interface ModelingReadUpdateValue {
  protocol: typeof MODELING_READ_PROTOCOL
  snapshot: ModelingReadSnapshot
  changed: boolean
}

export interface ModelingReadClientConnection {
  readonly rpc?: {
    readonly call?: (
      channel: string,
      endpoint: string,
      payload: unknown,
      signal?: AbortSignal,
    ) => Promise<unknown>
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isModelingReadCursor(value: unknown): value is ModelingReadCursor {
  if (!isRecord(value)) return false
  if (value.version !== 1) return false
  if (typeof value.seq !== 'number' || !Number.isSafeInteger(value.seq) || value.seq < -1) {
    return false
  }
  return typeof value.revision === 'string' && /^[0-9a-f]{64}$/.test(value.revision)
}

export type ModelingReadCursorUpdate = 'initial' | 'newer' | 'freshness-changed' | 'same' | 'stale'

/** 客户端串行轮询时的乱序保护：旧序号一律拒绝覆盖，同 revision 不抖动。 */
export function classifyModelingReadCursorUpdate(
  previous: ModelingReadCursor | null,
  incoming: ModelingReadCursor,
): ModelingReadCursorUpdate {
  if (previous === null) return 'initial'
  if (incoming.seq < previous.seq) return 'stale'
  if (incoming.seq > previous.seq) return 'newer'
  return incoming.revision === previous.revision ? 'same' : 'freshness-changed'
}

function clientFailure(
  code: ModelingReadFailureCode,
  message = 'modeling read transport is unavailable',
): ModelingReadFailure {
  return { ok: false, error: { code, message, details: {} } }
}

/** 3.10 客户端唯一调用入口：只经 connection.rpc.call 访问 /dsh-blender-modeling。 */
export async function callModelingRead<T = unknown>(
  connection: ModelingReadClientConnection | null | undefined,
  endpoint: ModelingReadEndpoint,
  payload: unknown,
  signal?: AbortSignal,
): Promise<ModelingReadResult<T>> {
  if (!MODELING_READ_ENDPOINTS.includes(endpoint)) {
    return clientFailure('invalid_params', 'unknown modeling read endpoint')
  }
  const rpc = connection?.rpc
  const call = rpc?.call
  if (typeof call !== 'function') return clientFailure('unavailable')
  try {
    const raw = await call.call(rpc, MODELING_READ_RPC_CHANNEL, endpoint, payload, signal)
    if (!isRecord(raw)) return clientFailure('unavailable')
    if (raw.ok === true && Object.hasOwn(raw, 'value')) {
      return { ok: true, value: raw.value as T }
    }
    if (raw.ok === false && isRecord(raw.error)) {
      const code = typeof raw.error.code === 'string' ? raw.error.code : 'unavailable'
      const message =
        typeof raw.error.message === 'string'
          ? raw.error.message
          : 'modeling read transport is unavailable'
      const details = isRecord(raw.error.details) ? { ...raw.error.details } : {}
      return { ok: false, error: { code: code as ModelingReadFailureCode, message, details } }
    }
    return clientFailure('unavailable')
  } catch {
    return clientFailure('unavailable')
  }
}
