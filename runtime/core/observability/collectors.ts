import type { JobQueue } from '../../services/jobs/queue.js'
import type { EventLogger, LoggerStatus } from '#shared/observability/types.js'
import type { AddonInstanceView } from '../../transport/addon-handshake.js'
import type { GatewayMetrics } from './metrics.js'
import type { BpyEvidenceCache } from './bpy-evidence.js'
import type {
  CollectorResult,
  HealthCollector,
  HealthIssue,
  HealthIssueCode,
  HealthPolicy,
} from './health-types.js'
import { DEFAULT_HEALTH_POLICY } from './health-types.js'

export interface CollectorDeps {
  clock?: () => number
  policy?: Partial<HealthPolicy>
  addonGateway?: unknown
  gateway?: unknown
  addon?: unknown
  bpyEvidence?: BpyEvidenceCache
  bpyEvidenceCache?: BpyEvidenceCache
  engine?: unknown
  engineMetrics?: unknown
  inflightRecords?: unknown
  engineInflight?: unknown
  queue?: Pick<JobQueue, 'stats'> | null
  jobQueue?: Pick<JobQueue, 'stats'> | null
  workers?: unknown
  getWorkers?: () => unknown
  workerList?: () => unknown
  observations?: { snapshot(): InFlightObservationLike[] }
  observationRegistry?: { snapshot(): InFlightObservationLike[] }
  logger?: EventLogger | { status?: () => LoggerStatus } | null
  events?: EventLogger | null
  logStatus?: LoggerStatus | null
  loggerStatus?: LoggerStatus | null
  trajectoryStatus?: { failures?: number; writeFailures?: number; lastError?: string | null } | null
  trajectory?: { status?: { failures?: number; writeFailures?: number } } | null
  trajectoryWriteFailures?: number
  eventLoopLagMs?: number | (() => number)
  eventLoopLagSample?: () => number | { max?: number; p99?: number; ms?: number }
  eventLoopLag?: number | { max?: number; p99?: number; ms?: number }
  metrics?: GatewayMetrics
  instanceId?: string
  expectedInstanceId?: string
}

function nowOf(deps: CollectorDeps): number {
  try {
    return deps.clock ? deps.clock() : Date.now()
  } catch {
    return Date.now()
  }
}

function policyOf(deps: CollectorDeps): HealthPolicy {
  return { ...DEFAULT_HEALTH_POLICY, ...(deps.policy || {}) }
}

function issue(
  code: HealthIssueCode,
  severity: HealthIssue['severity'],
  source: string,
  message: string,
  at: number,
  evidence?: Record<string, unknown>,
): HealthIssue {
  return { code, severity, source, message, at, ...(evidence ? { evidence } : {}) }
}

function instancesOf(deps: CollectorDeps): AddonInstanceView[] {
  const gateway = (deps.addonGateway ?? deps.gateway ?? deps.addon) as
    { instances?: unknown; list?: () => unknown } | null | undefined
  if (!gateway) return []
  const value = gateway.instances
  if (value instanceof Map) return Array.from(value.values()) as AddonInstanceView[]
  if (Array.isArray(value)) return value as AddonInstanceView[]
  if (typeof gateway.list === 'function') {
    const listed = gateway.list()
    if (Array.isArray(listed)) return listed as AddonInstanceView[]
  }
  return []
}

function gatewayInfo(deps: CollectorDeps): {
  instances: AddonInstanceView[]
  lastHandshakeError: unknown
  history: unknown[]
} {
  const gateway = (deps.addonGateway ?? deps.gateway ?? deps.addon) as
    | {
        instances?: unknown
        lastHandshakeError?: unknown
        handshakeHistory?: unknown[]
        list?: () => unknown
      }
    | null
    | undefined
  return {
    instances: instancesOf(deps),
    lastHandshakeError: gateway?.lastHandshakeError ?? null,
    history: Array.isArray(gateway?.handshakeHistory) ? gateway!.handshakeHistory! : [],
  }
}

export function createAddonCollector(deps: CollectorDeps = {}): HealthCollector {
  return {
    name: 'addon',
    collect(): CollectorResult {
      const at = nowOf(deps)
      const { instances, lastHandshakeError, history } = gatewayInfo(deps)
      const ready = instances.filter((x) => x.ready)
      const evidence = {
        readyInstances: ready.length,
        instances: instances.map((x) => ({
          instanceId: x.instanceId,
          ready: x.ready,
          connected: x.connected ?? x.ready,
          lastHandshakeFailure: x.lastHandshakeFailure ?? null,
          lastDisconnect: x.lastDisconnect ?? null,
          logState: x.logState ?? null,
        })),
        lastHandshakeError,
        handshakeHistory: history.slice(-10),
      }
      if (ready.length > 0) return { status: 'ok', issues: [], evidence }
      const rejected = lastHandshakeError || history[history.length - 1]
      if (rejected && typeof rejected === 'object') {
        const r = rejected as Record<string, unknown>
        const message =
          String(r.reason || r.message || 'addon handshake rejected').slice(0, 300) ||
          'handshake rejected'
        return {
          status: 'error',
          issues: [
            issue('addon_handshake_failed', 'error', 'addon', message, at, {
              code: r.code ?? null,
              instanceIds: r.instanceIds ?? (r.instanceId ? [r.instanceId] : []),
              reason: message,
            }),
          ],
          evidence,
        }
      }
      const reason = instances.length
        ? 'no ready addon instance'
        : 'no addon instance connected to Gateway'
      return {
        status: 'error',
        issues: [issue('addon_not_ready', 'error', 'addon', reason, at, evidence)],
        evidence,
      }
    },
  }
}

export function createBpyCollector(deps: CollectorDeps = {}): HealthCollector {
  return {
    name: 'bpy',
    collect(): CollectorResult {
      const at = nowOf(deps)
      const policy = policyOf(deps)
      const cache = deps.bpyEvidence ?? deps.bpyEvidenceCache
      if (!cache) {
        return {
          status: 'error',
          issues: [
            issue('bpy_not_ready', 'error', 'bpy', 'bpy evidence cache unavailable', at, {
              reason: 'missing',
            }),
          ],
          evidence: { reason: 'missing' },
        }
      }
      const snapshot = cache.snapshot()
      const readyIds = instancesOf(deps)
        .filter((x) => x.ready)
        .map((x) => x.instanceId)
      const expected =
        deps.expectedInstanceId ?? deps.instanceId ?? (readyIds.length ? readyIds[0] : undefined)
      let entry = expected ? cache.get(expected) : cache.get()
      if (!entry && readyIds.length > 0) {
        for (const id of readyIds) {
          const candidate = cache.get(id)
          if (candidate) {
            entry = candidate
            break
          }
        }
      }
      const evidence = {
        entry,
        inFlight: snapshot.inFlight,
        lastStartedAt: snapshot.lastStartedAt,
        entries: snapshot.entries,
        expectedInstanceId: expected ?? null,
      }
      if (!entry && expected) {
        const mismatched = snapshot.entries.find((candidate) => candidate.instanceId !== expected)
        if (mismatched) {
          return {
            status: 'error',
            issues: [
              issue('bpy_not_ready', 'error', 'bpy', 'bpy evidence instance does not match', at, {
                reason: 'not_ready',
                expectedInstanceId: expected,
                instanceId: mismatched.instanceId,
              }),
            ],
            evidence: { ...evidence, entry: mismatched },
          }
        }
      }
      if (!entry) {
        return {
          status: 'error',
          issues: [
            issue('bpy_not_ready', 'error', 'bpy', 'no bpy evidence recorded', at, {
              reason: 'missing',
              expectedInstanceId: expected ?? null,
            }),
          ],
          evidence,
        }
      }
      if (snapshot.inFlight === 0 && at - entry.checkedAt > policy.bpyEvidenceMaxAgeMs) {
        return {
          status: 'error',
          issues: [
            issue('bpy_not_ready', 'error', 'bpy', 'bpy evidence is stale', at, {
              reason: 'stale',
              instanceId: entry.instanceId,
              checkedAt: entry.checkedAt,
              ageMs: at - entry.checkedAt,
            }),
          ],
          evidence,
        }
      }
      if (!entry.ok) {
        return {
          status: 'error',
          issues: [
            issue('bpy_not_ready', 'error', 'bpy', entry.error || 'last bpy operation failed', at, {
              reason: 'not_ready',
              instanceId: entry.instanceId,
              errorCode: entry.errorCode ?? null,
            }),
          ],
          evidence,
        }
      }
      if (expected && entry.instanceId !== expected && !readyIds.includes(entry.instanceId)) {
        return {
          status: 'error',
          issues: [
            issue('bpy_not_ready', 'error', 'bpy', 'bpy evidence instance does not match', at, {
              reason: 'not_ready',
              expectedInstanceId: expected,
              instanceId: entry.instanceId,
            }),
          ],
          evidence,
        }
      }
      return { status: 'ok', issues: [], evidence }
    },
  }
}

function engineInflightRecords(deps: CollectorDeps): Array<Record<string, unknown>> {
  const raw =
    deps.engineInflight ??
    deps.inflightRecords ??
    (deps.engineMetrics as { inflightRecords?: unknown } | undefined)?.inflightRecords ??
    (() => {
      const engine = deps.engine as { metrics?: unknown } | undefined
      if (!engine || typeof engine.metrics !== 'function') return undefined
      try {
        return (engine.metrics() as { inflightRecords?: unknown })?.inflightRecords
      } catch {
        return undefined
      }
    })()
  if (Array.isArray(raw)) return raw as Array<Record<string, unknown>>
  if (raw instanceof Map) return Array.from(raw.values()) as Array<Record<string, unknown>>
  return []
}

export function createEngineCollector(deps: CollectorDeps = {}): HealthCollector {
  return {
    name: 'engine',
    collect(): CollectorResult {
      const at = nowOf(deps)
      const policy = policyOf(deps)
      const records = engineInflightRecords(deps)
      const overdue = records.filter((record) => {
        const startedAt = Number(record.startedAt ?? at)
        const timeoutMs = Number(record.timeoutMs ?? 120000)
        return at - startedAt > timeoutMs + policy.inflightGraceMs
      })
      if (overdue.length > 0) {
        const issues = overdue.map((record) =>
          issue(
            'engine_inflight_overdue',
            'error',
            'engine',
            'engine operation exceeded its timeout grace',
            at,
            {
              type: record.type ?? null,
              requestId: record.requestId ?? null,
              instanceId: record.instanceId ?? null,
              startedAt: record.startedAt ?? null,
              timeoutMs: record.timeoutMs ?? null,
              elapsedMs: at - Number(record.startedAt ?? at),
              graceMs: policy.inflightGraceMs,
            },
          ),
        )
        return { status: 'error', issues, evidence: { overdue } }
      }
      return { status: 'ok', issues: [], evidence: { inflight: records.length } }
    },
  }
}

export function createQueueCollector(deps: CollectorDeps = {}): HealthCollector {
  return {
    name: 'queue',
    collect(): CollectorResult {
      const at = nowOf(deps)
      const policy = policyOf(deps)
      const queue = deps.queue ?? deps.jobQueue
      if (!queue) return { status: 'ok', issues: [], evidence: { queue: null } }
      const stats = queue.stats()
      const waiting = Number(stats.queued || 0) + Number(stats.assigned || 0)
      const stalled =
        waiting > 0 &&
        Number(stats.running || 0) === 0 &&
        stats.oldestQueuedAt != null &&
        at - stats.oldestQueuedAt > policy.queueStallMs
      const evidence = {
        queued: stats.queued,
        assigned: stats.assigned,
        running: stats.running,
        capacity: stats.capacity,
        oldestQueuedAt: stats.oldestQueuedAt,
        lastProgressAt: stats.lastProgressAt,
      }
      if (stalled) {
        return {
          status: 'error',
          issues: [
            issue('queue_stalled', 'error', 'queue', 'queued jobs are not advancing', at, evidence),
          ],
          evidence,
        }
      }
      return { status: 'ok', issues: [], evidence }
    },
  }
}

function workersList(deps: CollectorDeps): Array<Record<string, unknown>> {
  let raw: unknown = deps.workers
  if (!raw && deps.getWorkers) raw = deps.getWorkers()
  if (!raw && deps.workerList) raw = deps.workerList()
  if (typeof raw === 'function') raw = (raw as () => unknown)()
  if (!raw) return []
  if (Array.isArray(raw)) return raw as Array<Record<string, unknown>>
  if (raw instanceof Map) return Array.from(raw.values()) as Array<Record<string, unknown>>
  if (typeof (raw as { values?: () => unknown }).values === 'function') {
    return Array.from((raw as { values: () => Iterable<unknown> }).values()) as Array<
      Record<string, unknown>
    >
  }
  return Object.values(raw as Record<string, Record<string, unknown>>)
}

export function createWorkersCollector(deps: CollectorDeps = {}): HealthCollector {
  return {
    name: 'workers',
    collect(): CollectorResult {
      const at = nowOf(deps)
      const policy = policyOf(deps)
      const issues: HealthIssue[] = []
      const evidence: Record<string, unknown> = { workers: [] }
      for (const raw of workersList(deps)) {
        const w = raw as Record<string, unknown>
        const state = String(w.state || (w.ready ? 'ready' : 'stopped'))
        const summary = {
          name: w.name,
          state,
          pid: w.pid ?? null,
          lastExit: w.lastExit ?? null,
          lastError: w.lastError ?? null,
          stderrTail: typeof w.stderrTail === 'string' ? w.stderrTail.slice(-200) : null,
          startedAt: w.startedAt ?? null,
          startDeadlineAt: w.startDeadlineAt ?? null,
        }
        ;(evidence.workers as unknown[]).push(summary)
        if (state === 'stopped' || state === 'stopping') continue
        if (state === 'exited' || state === 'failed' || (w.ready === true && w.alive === false)) {
          issues.push(
            issue(
              'worker_dead',
              'error',
              'workers',
              'worker ' + String(w.name || 'default') + ' is ' + state,
              at,
              summary,
            ),
          )
          continue
        }
        if (state === 'starting') {
          const startedAt = Number(w.startedAt ?? at)
          const deadline =
            typeof w.startDeadlineAt === 'number'
              ? w.startDeadlineAt
              : startedAt + policy.workerStartTimeoutMs
          if (at > deadline + policy.workerStartGraceMs) {
            issues.push(
              issue(
                'worker_start_stalled',
                'error',
                'workers',
                'worker ' + String(w.name || 'default') + ' startup exceeded deadline',
                at,
                summary,
              ),
            )
          }
        }
      }
      if (issues.length) return { status: 'error', issues, evidence }
      return { status: 'ok', issues: [], evidence }
    },
  }
}

function lagValue(deps: CollectorDeps): number | null {
  const sample =
    deps.eventLoopLagMs !== undefined
      ? typeof deps.eventLoopLagMs === 'function'
        ? deps.eventLoopLagMs()
        : deps.eventLoopLagMs
      : deps.eventLoopLagSample
        ? typeof deps.eventLoopLagSample === 'function'
          ? deps.eventLoopLagSample()
          : deps.eventLoopLagSample
        : deps.eventLoopLag
  if (typeof sample === 'number') return Number.isFinite(sample) ? sample : 0
  if (sample && typeof sample === 'object') {
    const s = sample as { max?: number; p99?: number; ms?: number }
    const values = [s.max, s.p99, s.ms].filter(
      (v): v is number => typeof v === 'number' && Number.isFinite(v),
    )
    return values.length ? Math.max(...values) : null
  }
  return null
}

async function defaultLagMs(deps: CollectorDeps): Promise<number | null> {
  const registry = deps.metrics?.registry
  if (!registry || typeof registry.getSingleMetric !== 'function') return null
  for (const name of ['nodejs_eventloop_lag_p99_seconds', 'nodejs_eventloop_lag_max_seconds']) {
    try {
      const metric = registry.getSingleMetric(name) as
        { get?: () => Promise<Record<string, unknown>> } | undefined
      if (!metric || typeof metric.get !== 'function') continue
      const value = await metric.get()
      const values = Array.isArray(value?.values)
        ? (value.values as Array<Record<string, unknown>>)
        : []
      const nums = values.map((row) => Number(row.value)).filter((n) => Number.isFinite(n))
      if (nums.length) return Math.max(...nums) * 1000
    } catch {
      /* fall through to next metric */
    }
  }
  return null
}

export function createEventsCollector(deps: CollectorDeps = {}): HealthCollector {
  return {
    name: 'events',
    async collect(): Promise<CollectorResult> {
      const at = nowOf(deps)
      const policy = policyOf(deps)
      let lagMs = lagValue(deps)
      if (lagMs === null) lagMs = await defaultLagMs(deps)
      if (lagMs !== null && lagMs > policy.eventLoopLagThresholdMs) {
        return {
          status: 'error',
          issues: [
            issue('event_loop_lag', 'error', 'events', 'event loop lag exceeded threshold', at, {
              lagMs,
              thresholdMs: policy.eventLoopLagThresholdMs,
            }),
          ],
          evidence: { lagMs, thresholdMs: policy.eventLoopLagThresholdMs },
        }
      }
      return {
        status: 'ok',
        issues: [],
        evidence: { lagMs: lagMs ?? 0, thresholdMs: policy.eventLoopLagThresholdMs },
      }
    },
  }
}

export interface InFlightObservationLike {
  requestId: string
  method: string
  route: string
  startedAt: number
  lastProgressAt: number
  streaming: boolean
  hbMs: number | null
}

function observationsOf(deps: CollectorDeps): InFlightObservationLike[] {
  const registry = deps.observations ?? deps.observationRegistry
  if (!registry) return []
  try {
    return registry.snapshot()
  } catch {
    return []
  }
}

export function createHttpCollector(deps: CollectorDeps = {}): HealthCollector {
  return {
    name: 'http',
    collect(): CollectorResult {
      const at = nowOf(deps)
      const policy = policyOf(deps)
      const issues: HealthIssue[] = []
      const entries = observationsOf(deps)
      for (const entry of entries) {
        const elapsed = Math.max(0, at - entry.startedAt)
        const evidence = {
          route: entry.route,
          requestId: entry.requestId,
          elapsedMs: elapsed,
          startedAt: entry.startedAt,
          lastProgressAt: entry.lastProgressAt,
          streaming: entry.streaming,
          hbMs: entry.hbMs,
        }
        if (entry.streaming) {
          const idle = Math.max(0, at - entry.lastProgressAt)
          const limit = Math.max(Math.max(0, Number(entry.hbMs || 0) * 2), policy.streamIdleFloorMs)
          if (idle > limit) {
            issues.push(
              issue('stream_stalled', 'error', 'http', 'stream made no progress', at, {
                ...evidence,
                idleMs: idle,
                limitMs: limit,
              }),
            )
          }
        } else if (elapsed > policy.httpRequestStallMs) {
          issues.push(
            issue(
              'http_request_stalled',
              'error',
              'http',
              'HTTP request exceeded stall limit',
              at,
              evidence,
            ),
          )
        }
      }
      if (issues.length) return { status: 'error', issues, evidence: { entries } }
      return { status: 'ok', issues: [], evidence: { inFlight: entries.length } }
    },
  }
}

function loggerStatusOf(deps: CollectorDeps): LoggerStatus | null {
  if (deps.logStatus) return deps.logStatus
  if (deps.loggerStatus) return deps.loggerStatus
  const logger = deps.logger ?? deps.events
  if (logger && typeof (logger as { status?: () => LoggerStatus }).status === 'function') {
    try {
      return (logger as { status: () => LoggerStatus }).status()
    } catch {
      return null
    }
  }
  return null
}

function trajectoryFailuresOf(deps: CollectorDeps): number {
  let engineStatus: unknown = undefined
  const engine = deps.engine as { trajectoryStatus?: unknown } | undefined
  if (engine && typeof engine === 'object' && 'trajectoryStatus' in engine) {
    try {
      const value = engine.trajectoryStatus
      engineStatus = typeof value === 'function' ? (value as () => unknown)() : value
    } catch {
      engineStatus = undefined
    }
  }
  const es = (engineStatus && typeof engineStatus === 'object' ? engineStatus : null) as {
    failures?: unknown
    writeFailures?: unknown
  } | null
  const raw =
    deps.trajectoryWriteFailures ??
    deps.trajectoryStatus?.failures ??
    deps.trajectoryStatus?.writeFailures ??
    deps.trajectory?.status?.failures ??
    deps.trajectory?.status?.writeFailures ??
    es?.failures ??
    es?.writeFailures ??
    0
  return Number.isFinite(Number(raw)) ? Number(raw) : 0
}

export function createLogsCollector(deps: CollectorDeps = {}): HealthCollector {
  return {
    name: 'logs',
    collect(): CollectorResult {
      const at = nowOf(deps)
      const issues: HealthIssue[] = []
      const status = loggerStatusOf(deps)
      const loggerDegraded = !!status && (status.ready === false || status.degraded === true)
      if (loggerDegraded) {
        issues.push(
          issue('log_writer_degraded', 'error', 'logs', 'gateway log writer is degraded', at, {
            ready: status.ready,
            degraded: status.degraded,
            lastError: status.lastError ?? null,
            dir: status.dir ?? null,
          }),
        )
      }
      const { instances } = gatewayInfo(deps)
      const degraded = instances.filter((x) => x.logState?.degraded === true)
      const degradedInstances = degraded.map((x) => ({
        instanceId: x.instanceId,
        logDir: x.logState?.logDir ?? null,
        logPath: x.logState?.logPath ?? null,
        lastError: x.logState?.lastError ?? null,
      }))
      if (degraded.length > 0) {
        issues.push(
          issue('addon_log_degraded', 'error', 'logs', 'addon logging is degraded', at, {
            instances: degradedInstances,
          }),
        )
      }
      try {
        deps.metrics?.setAddonLogDegradedInstances(degraded.length)
      } catch {
        /* ignore */
      }
      const trajectoryFailures = trajectoryFailuresOf(deps)
      if (trajectoryFailures > 0) {
        issues.push(
          issue(
            'trajectory_write_failed',
            'warn',
            'logs',
            'trajectory write failures recorded',
            at,
            { failures: trajectoryFailures },
          ),
        )
      }
      const evidence = {
        logger: status ?? null,
        addonLogDegraded: degradedInstances,
        trajectoryFailures,
      }
      if (issues.some((i) => i.severity === 'error')) return { status: 'error', issues, evidence }
      if (issues.length) return { status: 'warn', issues, evidence }
      return { status: 'ok', issues: [], evidence }
    },
  }
}

export function createDefaultCollectors(deps: CollectorDeps = {}): HealthCollector[] {
  return [
    createAddonCollector(deps),
    createBpyCollector(deps),
    createEngineCollector(deps),
    createQueueCollector(deps),
    createWorkersCollector(deps),
    createEventsCollector(deps),
    createHttpCollector(deps),
    createLogsCollector(deps),
  ]
}

export const createCollectors = createDefaultCollectors
