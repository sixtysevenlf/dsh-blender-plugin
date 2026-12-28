import { Registry, Counter, Histogram, Gauge, collectDefaultMetrics } from 'prom-client'
import type { JobQueueStats } from '../../services/jobs/queue.js'
import type { WorkerRecord } from '../../execution/workers/api.js'
import { HEALTH_ISSUE_CODES } from './health-types.js'
import type { HealthSnapshot, HealthPolicy } from './health-types.js'

export const HTTP_DURATION_BUCKETS = [
  0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300,
]
const KNOWN_ROUTES = new Set([
  'host',
  'health',
  'gone',
  'status',
  'doctor',
  'launch',
  'frame',
  'frame.png',
  'act',
  'commands',
  'cmd',
  'loop',
  'perf',
  'opt',
  'view',
  'who',
  'lease',
  'release',
  'headless',
  'plan',
  'worker',
  'txn',
  'preset',
  'job',
])
const ADDON_OUTCOMES = [
  'success',
  'business_error',
  'transport_error',
  'timeout',
  'disconnected',
  'invalid_response',
] as const
const JOB_STATES = ['queued', 'assigned', 'running', 'completed', 'failed', 'canceled'] as const
const JOB_OUTCOMES = ['completed', 'failed', 'canceled'] as const
const WORKER_STATES = [
  'stopped',
  'starting',
  'ready',
  'busy',
  'stopping',
  'exited',
  'failed',
] as const
const WORKER_OPS = ['exec', 'see', 'watch', 'reset', 'status', 'shutdown', 'other'] as const
const WORKER_RPC_OUTCOMES = [
  'success',
  'error',
  'timeout',
  'worker_closed',
  'worker_eof',
  'malformed',
] as const
const WORKER_EXIT_REASONS = ['exit', 'error', 'stop', 'spawn_failed'] as const
const HTTP_OUTCOMES = ['success', 'http_error', 'business_error', 'aborted', 'stream_failed']

export function normalizeMetricRoute(route: unknown): string {
  const value = typeof route === 'string' ? route.trim() : ''
  if (!value) return 'unmatched'
  if (KNOWN_ROUTES.has(value)) return value
  const path = value.split('?')[0]
  for (const key of KNOWN_ROUTES) if (path === '/' + key) return key
  return 'unmatched'
}
export function normalizeMetricMethod(method: unknown): string {
  const value = typeof method === 'string' ? method.toUpperCase() : ''
  return ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(value)
    ? value
    : 'OTHER'
}
export function normalizeJobKind(kind: unknown): 'render' | 'headless' | 'unknown' {
  return kind === 'render' || kind === 'headless' ? kind : 'unknown'
}
export function normalizeWorkerOp(op: unknown): string {
  const value = typeof op === 'string' ? op.toLowerCase() : ''
  return (WORKER_OPS as readonly string[]).includes(value) ? value : 'other'
}
export function normalizeWorkerRpcOutcome(value: unknown): string {
  const v = typeof value === 'string' ? value : ''
  return (WORKER_RPC_OUTCOMES as readonly string[]).includes(v) ? v : 'error'
}

export interface AddonMetricRecord {
  outcome?: string
  durationMs?: number
}
export interface WorkerMetricRecord {
  op?: string
  outcome?: string
  durationMs?: number
}
export interface GatewayMetrics {
  registry: Registry
  httpRequests: Counter<string>
  httpDuration: Histogram<string>
  httpInflight: Gauge<string>
  addonRequests: Counter<string>
  addonDuration: Histogram<string>
  addonInflight: Gauge<string>
  jobs: Gauge<string>
  queueDepth: Gauge<string>
  jobsSubmitted: Counter<string>
  jobsFinished: Counter<string>
  jobDuration: Histogram<string>
  queueCapacity: Gauge<string>
  queueOldestWaitSeconds: Gauge<string>
  queuePromoteFailures: Counter<string>
  workerState: Gauge<string>
  workerRpc: Counter<string>
  workerRpcDuration: Histogram<string>
  workerMalformedLines: Counter<string>
  workerExits: Counter<string>
  workerStarts: Counter<string>
  logDegraded: Gauge<string>
  healthReady: Gauge<string>
  healthIssues: Gauge<string>
  healthCollectorFailures: Counter<string>
  trajectoryWriteFailures: Counter<string>
  addonLogDegradedInstances: Gauge<string>
  recordHttp(obs: unknown): void
  setHttpInflight(http: number, stream: number): void
  beginHttp(kind?: 'http' | 'stream'): void
  endHttp(kind?: 'http' | 'stream'): void
  recordAddon(record: AddonMetricRecord): void
  addonBegin(): void
  addonEnd(): void
  recordJobSubmitted(kind: unknown): void
  recordJobFinished(kind: unknown, outcome: unknown, durationMs?: number): void
  recordQueuePromoteFailure(): void
  refreshQueue(stats: JobQueueStats | null | undefined, now?: number): void
  recordWorkerStates(workers: unknown): void
  recordWorkerRpc(record: WorkerMetricRecord): void
  recordWorkerStart(outcome: 'success' | 'failed'): void
  recordWorkerExit(reason: 'exit' | 'error' | 'stop' | 'spawn_failed'): void
  recordMalformedLines(count?: number): void
  recordTrajectoryWriteFailure(count?: number): void
  setLogDegraded(degraded: boolean): void
  setAddonLogDegradedInstances(count: number): void
  setHealth(
    snapshot: Pick<HealthSnapshot, 'ready' | 'issues'> & {
      collectorFailures?: Partial<Record<string, number>>
    },
    _policy?: HealthPolicy,
  ): void
  snapshot(now?: number): Promise<{ collectedAt: string; metrics: unknown[] }>
  enableDefaults(): void
  close(): Promise<void> | void
}
export interface CreateGatewayMetricsOptions {
  service?: string
  registry?: Registry
  clock?: () => number
  collectDefaults?: boolean
}

function createHttpMetrics(registry: Registry) {
  const httpRequests = new Counter({
    name: 'dsh_gateway_http_requests_total',
    help: 'Gateway HTTP requests by method, route and outcome',
    labelNames: ['method', 'route', 'outcome'],
    registers: [registry],
  })
  const httpDuration = new Histogram({
    name: 'dsh_gateway_http_request_duration_seconds',
    help: 'Gateway HTTP request duration in seconds',
    labelNames: ['method', 'route', 'outcome'],
    buckets: HTTP_DURATION_BUCKETS,
    registers: [registry],
  })
  const httpInflight = new Gauge({
    name: 'dsh_gateway_http_inflight_requests',
    help: 'Gateway in-flight HTTP and streaming requests',
    labelNames: ['kind'],
    registers: [registry],
  })
  httpInflight.set({ kind: 'http' }, 0)
  httpInflight.set({ kind: 'stream' }, 0)
  const addonRequests = new Counter({
    name: 'dsh_gateway_addon_requests_total',
    help: 'Addon requests by outcome',
    labelNames: ['outcome'],
    registers: [registry],
  })
  const addonDuration = new Histogram({
    name: 'dsh_gateway_addon_request_duration_seconds',
    help: 'Addon request duration by outcome',
    labelNames: ['outcome'],
    buckets: HTTP_DURATION_BUCKETS,
    registers: [registry],
  })
  const addonInflight = new Gauge({
    name: 'dsh_gateway_addon_inflight',
    help: 'In-flight addon requests',
    registers: [registry],
  })
  addonInflight.set(0)
  return { httpRequests, httpDuration, httpInflight, addonRequests, addonDuration, addonInflight }
}

function createJobMetrics(registry: Registry) {
  const jobs = new Gauge({
    name: 'dsh_gateway_jobs',
    help: 'Current jobs by state',
    labelNames: ['state'],
    registers: [registry],
  })
  for (const state of JOB_STATES) jobs.set({ state }, 0)
  const queueDepth = new Gauge({
    name: 'dsh_gateway_queue_depth',
    help: 'Queued, assigned and running jobs',
    registers: [registry],
  })
  queueDepth.set(0)
  const jobsSubmitted = new Counter({
    name: 'dsh_gateway_jobs_submitted_total',
    help: 'Submitted jobs by kind',
    labelNames: ['kind'],
    registers: [registry],
  })
  const jobsFinished = new Counter({
    name: 'dsh_gateway_jobs_finished_total',
    help: 'Finished jobs by kind and outcome',
    labelNames: ['kind', 'outcome'],
    registers: [registry],
  })
  const jobDuration = new Histogram({
    name: 'dsh_gateway_job_duration_seconds',
    help: 'Job execution duration by kind and outcome',
    labelNames: ['kind', 'outcome'],
    buckets: HTTP_DURATION_BUCKETS,
    registers: [registry],
  })
  const queueCapacity = new Gauge({
    name: 'dsh_gateway_queue_capacity',
    help: 'Queue capacity total',
    registers: [registry],
  })
  queueCapacity.set(0)
  const queueOldestWaitSeconds = new Gauge({
    name: 'dsh_gateway_queue_oldest_wait_seconds',
    help: 'Oldest waiting job age in seconds',
    registers: [registry],
  })
  queueOldestWaitSeconds.set(0)
  const queuePromoteFailures = new Counter({
    name: 'dsh_gateway_queue_promote_failures_total',
    help: 'Queue promote failures',
    registers: [registry],
  })
  return {
    jobs,
    queueDepth,
    jobsSubmitted,
    jobsFinished,
    jobDuration,
    queueCapacity,
    queueOldestWaitSeconds,
    queuePromoteFailures,
  }
}

function createWorkerMetrics(registry: Registry) {
  const workerState = new Gauge({
    name: 'dsh_gateway_worker_state',
    help: 'Worker count by explicit state',
    labelNames: ['state'],
    registers: [registry],
  })
  for (const state of WORKER_STATES) workerState.set({ state }, 0)
  const workerRpc = new Counter({
    name: 'dsh_gateway_worker_rpc_total',
    help: 'Worker RPC calls by op and outcome',
    labelNames: ['op', 'outcome'],
    registers: [registry],
  })
  const workerRpcDuration = new Histogram({
    name: 'dsh_gateway_worker_rpc_duration_seconds',
    help: 'Worker RPC duration by outcome',
    labelNames: ['outcome'],
    buckets: HTTP_DURATION_BUCKETS,
    registers: [registry],
  })
  const workerMalformedLines = new Counter({
    name: 'dsh_gateway_worker_malformed_lines_total',
    help: 'Malformed worker response lines',
    registers: [registry],
  })
  const workerExits = new Counter({
    name: 'dsh_gateway_worker_exits_total',
    help: 'Worker exits by reason',
    labelNames: ['reason'],
    registers: [registry],
  })
  const workerStarts = new Counter({
    name: 'dsh_gateway_worker_starts_total',
    help: 'Worker starts by outcome',
    labelNames: ['outcome'],
    registers: [registry],
  })
  return {
    workerState,
    workerRpc,
    workerRpcDuration,
    workerMalformedLines,
    workerExits,
    workerStarts,
  }
}

function createHealthMetrics(registry: Registry) {
  const logDegraded = new Gauge({
    name: 'dsh_gateway_log_degraded',
    help: 'Gateway log writer degraded',
    registers: [registry],
  })
  logDegraded.set(0)
  const healthReady = new Gauge({
    name: 'dsh_gateway_health_ready',
    help: 'Trusted health readiness (1/0)',
    registers: [registry],
  })
  healthReady.set(0)
  const healthIssues = new Gauge({
    name: 'dsh_gateway_health_issues',
    help: 'Current health issues by fixed code',
    labelNames: ['code'],
    registers: [registry],
  })
  for (const code of HEALTH_ISSUE_CODES) healthIssues.set({ code }, 0)
  const healthCollectorFailures = new Counter({
    name: 'dsh_gateway_health_collector_failures_total',
    help: 'Health collector failures by collector',
    labelNames: ['collector'],
    registers: [registry],
  })
  const trajectoryWriteFailures = new Counter({
    name: 'dsh_gateway_trajectory_write_failures_total',
    help: 'Trajectory write failures',
    registers: [registry],
  })
  const addonLogDegradedInstances = new Gauge({
    name: 'dsh_gateway_addon_log_degraded_instances',
    help: 'Connected addon instances with degraded logging',
    registers: [registry],
  })
  addonLogDegradedInstances.set(0)
  return {
    logDegraded,
    healthReady,
    healthIssues,
    healthCollectorFailures,
    trajectoryWriteFailures,
    addonLogDegradedInstances,
  }
}

type HttpMetrics = ReturnType<typeof createHttpMetrics>
function recordHttpMetric(m: HttpMetrics, obs: unknown): void {
  const record = (obs || {}) as Record<string, unknown>
  const method = normalizeMetricMethod(record.method)
  const route = normalizeMetricRoute(record.route)
  const rawOutcome = typeof record.outcome === 'string' ? record.outcome : 'success'
  const outcome = HTTP_OUTCOMES.includes(rawOutcome) ? rawOutcome : 'http_error'
  const durationMs = Number(record.durationMs || 0)
  m.httpRequests.inc({ method, route, outcome }, 1)
  m.httpDuration.observe({ method, route, outcome }, Math.max(0, durationMs) / 1000)
}

function recordAddonMetric(m: HttpMetrics, record: AddonMetricRecord): void {
  const raw = typeof record.outcome === 'string' ? record.outcome : ''
  const outcome = (ADDON_OUTCOMES as readonly string[]).includes(raw) ? raw : 'business_error'
  m.addonRequests.inc({ outcome }, 1)
  m.addonDuration.observe({ outcome }, Math.max(0, Number(record.durationMs || 0)) / 1000)
}

function refreshQueueMetricsFor(
  m: ReturnType<typeof createJobMetrics>,
  stats: JobQueueStats | null | undefined,
  now: number,
): void {
  if (!stats) {
    for (const state of JOB_STATES) m.jobs.set({ state }, 0)
    m.queueDepth.set(0)
    m.queueCapacity.set(0)
    m.queueOldestWaitSeconds.set(0)
    return
  }
  for (const state of JOB_STATES) m.jobs.set({ state }, Number(stats[state] || 0))
  m.queueDepth.set(
    Number(stats.queued || 0) + Number(stats.assigned || 0) + Number(stats.running || 0),
  )
  const cap = stats.capacity as unknown
  const total =
    typeof cap === 'object' && cap
      ? Number((cap as { pending?: unknown }).pending || 0) +
        Number((cap as { gpu?: unknown }).gpu || 0) +
        Number((cap as { cpu?: unknown }).cpu || 0)
      : Number(cap || 0)
  m.queueCapacity.set(total)
  const oldest = stats.oldestQueuedAt
  m.queueOldestWaitSeconds.set(oldest != null ? Math.max(0, (now - oldest) / 1000) : 0)
}

function recordWorkerStatesFor(m: ReturnType<typeof createWorkerMetrics>, workers: unknown): void {
  const counts = Object.fromEntries(WORKER_STATES.map((s) => [s, 0])) as Record<string, number>
  const raw = workers as unknown
  const list: Array<Partial<WorkerRecord>> = Array.isArray(raw)
    ? raw
    : raw instanceof Map
      ? Array.from(raw.values())
      : raw && typeof (raw as { values?: () => Iterable<unknown> }).values === 'function'
        ? Array.from((raw as { values: () => Iterable<Partial<WorkerRecord>> }).values())
        : Object.values((raw as Record<string, Partial<WorkerRecord>>) || {})
  for (const w of list) {
    const state = String(w?.state || 'stopped')
    if (state in counts) counts[state] += 1
    else counts.failed += 1
  }
  for (const state of WORKER_STATES) m.workerState.set({ state }, counts[state] || 0)
}

function setHealthFor(
  m: ReturnType<typeof createHealthMetrics>,
  snapshot: Pick<HealthSnapshot, 'ready' | 'issues'>,
): void {
  m.healthReady.set(snapshot.ready ? 1 : 0)
  const active = new Set(snapshot.issues.map((i) => i.code))
  for (const code of HEALTH_ISSUE_CODES) m.healthIssues.set({ code }, active.has(code) ? 1 : 0)
}

export function createGatewayMetrics(options: CreateGatewayMetricsOptions = {}): GatewayMetrics {
  const registry = options.registry ?? new Registry()
  const clock = options.clock ?? (() => Date.now())
  let defaultsEnabled = false
  const enableDefaults = (): void => {
    if (defaultsEnabled) return
    defaultsEnabled = true
    try {
      collectDefaultMetrics({ register: registry })
    } catch {
      /* best effort */
    }
  }
  if (options.collectDefaults !== false) enableDefaults()
  const http = createHttpMetrics(registry)
  const job = createJobMetrics(registry)
  const worker = createWorkerMetrics(registry)
  const health = createHealthMetrics(registry)
  return {
    registry,
    ...http,
    ...job,
    ...worker,
    ...health,
    recordHttp: (obs) => recordHttpMetric(http, obs),
    setHttpInflight(httpCount, stream) {
      http.httpInflight.set({ kind: 'http' }, Math.max(0, httpCount))
      http.httpInflight.set({ kind: 'stream' }, Math.max(0, stream))
    },
    beginHttp(kind = 'http') {
      http.httpInflight.inc({ kind: kind === 'stream' ? 'stream' : 'http' }, 1)
    },
    endHttp(kind = 'http') {
      http.httpInflight.dec({ kind: kind === 'stream' ? 'stream' : 'http' }, 1)
    },
    recordAddon: (record) => recordAddonMetric(http, record),
    addonBegin() {
      http.addonInflight.inc(1)
    },
    addonEnd() {
      http.addonInflight.dec(1)
    },
    recordJobSubmitted(kind) {
      job.jobsSubmitted.inc({ kind: normalizeJobKind(kind) }, 1)
    },
    recordJobFinished(kind, outcome, durationMs = 0) {
      const out = (JOB_OUTCOMES as readonly string[]).includes(String(outcome))
        ? String(outcome)
        : 'failed'
      const kindLabel = normalizeJobKind(kind)
      job.jobsFinished.inc({ kind: kindLabel, outcome: out }, 1)
      job.jobDuration.observe({ kind: kindLabel, outcome: out }, Math.max(0, durationMs) / 1000)
    },
    recordQueuePromoteFailure() {
      job.queuePromoteFailures.inc(1)
    },
    refreshQueue(stats, now) {
      refreshQueueMetricsFor(job, stats, now ?? clock())
    },
    recordWorkerStates(workers) {
      recordWorkerStatesFor(worker, workers)
    },
    recordWorkerRpc(record) {
      const op = normalizeWorkerOp(record.op)
      const outcome = normalizeWorkerRpcOutcome(record.outcome)
      worker.workerRpc.inc({ op, outcome }, 1)
      worker.workerRpcDuration.observe(
        { outcome },
        Math.max(0, Number(record.durationMs || 0)) / 1000,
      )
      if (outcome === 'malformed') worker.workerMalformedLines.inc(1)
    },
    recordWorkerStart(outcome) {
      worker.workerStarts.inc({ outcome: outcome === 'success' ? 'success' : 'failed' }, 1)
    },
    recordWorkerExit(reason) {
      const r = (WORKER_EXIT_REASONS as readonly string[]).includes(reason) ? reason : 'exit'
      worker.workerExits.inc({ reason: r }, 1)
    },
    recordMalformedLines(count = 1) {
      worker.workerMalformedLines.inc(Math.max(0, count))
    },
    recordTrajectoryWriteFailure(count = 1) {
      health.trajectoryWriteFailures.inc(Math.max(0, count))
    },
    setLogDegraded(degraded) {
      health.logDegraded.set(degraded ? 1 : 0)
    },
    setAddonLogDegradedInstances(count) {
      health.addonLogDegradedInstances.set(Math.max(0, Number(count) || 0))
    },
    setHealth(snapshot, _policy) {
      setHealthFor(health, snapshot)
    },
    enableDefaults,
    async snapshot(now) {
      const t = now ?? clock()
      return {
        collectedAt: new Date(t).toISOString(),
        metrics: (await registry.getMetricsAsJSON()) as unknown[],
      }
    },
    close() {
      return undefined
    },
  }
}

export function healthMetricIssueCodes(): readonly string[] {
  return HEALTH_ISSUE_CODES
}
