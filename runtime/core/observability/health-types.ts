export type IssueSeverity = 'warn' | 'error'
export type HealthIssueCode =
  | 'health_collector_failed'
  | 'addon_not_ready'
  | 'addon_handshake_failed'
  | 'bpy_not_ready'
  | 'engine_inflight_overdue'
  | 'queue_stalled'
  | 'worker_dead'
  | 'worker_start_stalled'
  | 'event_loop_lag'
  | 'http_request_stalled'
  | 'stream_stalled'
  | 'log_writer_degraded'
  | 'addon_log_degraded'
  | 'trajectory_write_failed'

export const HEALTH_ISSUE_CODES: readonly HealthIssueCode[] = [
  'health_collector_failed',
  'addon_not_ready',
  'addon_handshake_failed',
  'bpy_not_ready',
  'engine_inflight_overdue',
  'queue_stalled',
  'worker_dead',
  'worker_start_stalled',
  'event_loop_lag',
  'http_request_stalled',
  'stream_stalled',
  'log_writer_degraded',
  'addon_log_degraded',
  'trajectory_write_failed',
]

export const HEALTH_COLLECTOR_NAMES = [
  'addon',
  'bpy',
  'engine',
  'queue',
  'workers',
  'events',
  'http',
  'logs',
] as const

export type HealthCollectorName = (typeof HEALTH_COLLECTOR_NAMES)[number]

export const DEFAULT_HEALTH_POLICY = {
  inflightGraceMs: 5000,
  queueStallMs: 5000,
  workerStartGraceMs: 5000,
  workerStartTimeoutMs: 90000,
  eventLoopLagThresholdMs: 500,
  httpRequestStallMs: 300000,
  streamIdleFloorMs: 30000,
  monitorIntervalMs: 5000,
  snapshotTtlMs: 1000,
  collectorTimeoutMs: 500,
  bpyEvidenceMaxAgeMs: 30000,
} as const

export type HealthPolicy = {
  inflightGraceMs: number
  queueStallMs: number
  workerStartGraceMs: number
  workerStartTimeoutMs: number
  eventLoopLagThresholdMs: number
  httpRequestStallMs: number
  streamIdleFloorMs: number
  monitorIntervalMs: number
  snapshotTtlMs: number
  collectorTimeoutMs: number
  bpyEvidenceMaxAgeMs: number
}

export interface HealthIssue {
  code: HealthIssueCode
  severity: IssueSeverity
  source: string
  message: string
  evidence?: Record<string, unknown>
  at: number
}

export interface CollectorResult {
  status: 'ok' | 'warn' | 'error'
  issues: HealthIssue[]
  evidence?: Record<string, unknown>
}

export interface HealthCollector {
  name: string
  collect: () => CollectorResult | Promise<CollectorResult>
}

export interface HealthCollectorSnapshot {
  name: string
  status: 'ok' | 'warn' | 'error'
  issues: HealthIssue[]
  evidence?: Record<string, unknown>
  error?: string
  durationMs?: number
}

export interface HealthSnapshot {
  ready: boolean
  status: 'ready' | 'not_ready' | 'degraded'
  checkedAt: number
  issues: HealthIssue[]
  collectors: HealthCollectorSnapshot[]
}
