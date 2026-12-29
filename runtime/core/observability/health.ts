import type { EventLogger } from '#shared/observability/types.js'
import type { GatewayMetrics } from './metrics.js'
import { DEFAULT_HEALTH_POLICY, HEALTH_ISSUE_CODES } from './health-types.js'
import type {
  CollectorResult,
  HealthCollector,
  HealthCollectorSnapshot,
  HealthIssue,
  HealthPolicy,
  HealthSnapshot,
} from './health-types.js'
import type { BpyEvidenceCache } from './bpy-evidence.js'

export * from './health-types.js'

export interface HealthServiceOptions {
  collectors?: HealthCollector[]
  clock?: () => number
  logger?: EventLogger
  metrics?: GatewayMetrics
  policy?: Partial<HealthPolicy>
  bpyEvidence?: BpyEvidenceCache
}

function normalizePolicy(policy?: Partial<HealthPolicy>): HealthPolicy {
  return { ...DEFAULT_HEALTH_POLICY, ...(policy || {}) }
}

function makeIssue(
  code: HealthIssue['code'],
  severity: HealthIssue['severity'],
  source: string,
  message: string,
  at: number,
  evidence?: Record<string, unknown>,
): HealthIssue {
  return {
    code,
    severity,
    source,
    message,
    at,
    ...(evidence ? { evidence } : {}),
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function validResult(value: unknown): value is CollectorResult {
  if (!isPlainObject(value)) return false
  if (!['ok', 'warn', 'error'].includes(String(value.status))) return false
  if (!Array.isArray(value.issues)) return false
  for (const issue of value.issues as unknown[]) {
    if (!isPlainObject(issue)) return false
    if (typeof issue.code !== 'string' || !HEALTH_ISSUE_CODES.includes(issue.code as never))
      return false
    if (issue.severity !== 'warn' && issue.severity !== 'error') return false
    if (typeof issue.source !== 'string' || typeof issue.message !== 'string') return false
  }
  if (value.status === 'error') {
    const hasError = (value.issues as HealthIssue[]).some((i) => i.severity === 'error')
    if (!hasError) return false
  }
  return true
}

export class HealthService {
  readonly policy: HealthPolicy
  private readonly collectors: HealthCollector[]
  private readonly clock: () => number
  private readonly logger?: EventLogger
  private readonly metrics?: GatewayMetrics
  private cached: HealthSnapshot | null = null
  private readonly unsubscribeEvidence: (() => void) | null

  constructor(options: HealthServiceOptions = {}) {
    this.policy = normalizePolicy(options.policy)
    this.collectors = options.collectors ?? []
    this.clock = options.clock ?? (() => Date.now())
    this.logger = options.logger
    this.metrics = options.metrics
    this.unsubscribeEvidence = options.bpyEvidence
      ? options.bpyEvidence.subscribe(() => this.invalidate())
      : null
  }

  invalidate(): void {
    this.cached = null
  }

  dispose(): void {
    this.unsubscribeEvidence?.()
    this.cached = null
  }

  async snapshot(options: { fresh?: boolean } = {}): Promise<HealthSnapshot> {
    const now = this.now()
    if (this.cached && !options.fresh && now - this.cached.checkedAt < this.policy.snapshotTtlMs) {
      return this.cached
    }
    const snapshots = await Promise.all(
      this.collectors.map((collector) => this.runCollector(collector, now)),
    )
    const issues = snapshots.flatMap((s) => s.issues)
    const ready =
      snapshots.every((s) => s.status !== 'error' && !s.error) &&
      issues.every((issue) => issue.severity !== 'error')
    const coreDown = issues.some(
      (issue) =>
        issue.code === 'addon_not_ready' ||
        issue.code === 'addon_handshake_failed' ||
        issue.code === 'bpy_not_ready',
    )
    const snapshot: HealthSnapshot = {
      ready,
      status: ready ? 'ready' : coreDown ? 'not_ready' : 'degraded',
      checkedAt: now,
      issues,
      collectors: snapshots,
    }
    this.cached = snapshot
    try {
      this.metrics?.setHealth(snapshot)
    } catch {
      /* metrics must not break health */
    }
    return snapshot
  }

  private async runCollector(
    collector: HealthCollector,
    now: number,
  ): Promise<HealthCollectorSnapshot> {
    const started = this.now()
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      const value = await Promise.race([
        Promise.resolve().then(() => collector.collect()),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('collector timed out after ' + this.policy.collectorTimeoutMs + 'ms'))
          }, this.policy.collectorTimeoutMs)
          if (timer && typeof (timer as { unref?: () => void }).unref === 'function') {
            ;(timer as { unref: () => void }).unref()
          }
        }),
      ])
      if (timer) clearTimeout(timer)
      if (!validResult(value)) {
        return this.failCollector(collector.name, 'invalid collector result', now, started, value)
      }
      return {
        name: collector.name,
        status: value.status,
        issues: value.issues,
        ...(value.evidence ? { evidence: value.evidence } : {}),
        durationMs: Math.max(0, this.now() - started),
      }
    } catch (error) {
      if (timer) clearTimeout(timer)
      return this.failCollector(
        collector.name,
        error instanceof Error ? error.message : String(error),
        now,
        started,
      )
    }
  }

  private failCollector(
    name: string,
    message: string,
    now: number,
    started: number,
    raw?: unknown,
  ): HealthCollectorSnapshot {
    const issue = makeIssue('health_collector_failed', 'error', name, message.slice(0, 500), now, {
      collector: name,
      error: message.slice(0, 500),
      raw: raw === undefined ? null : raw,
    })
    try {
      this.metrics?.healthCollectorFailures.inc({ collector: name }, 1)
    } catch {
      /* ignore */
    }
    try {
      this.logger?.error('health_collector_failed', {
        collector: name,
        message: message.slice(0, 500),
        errorCode: 'health_collector_failed',
      })
    } catch {
      /* ignore */
    }
    return {
      name,
      status: 'error',
      issues: [issue],
      error: message.slice(0, 500),
      durationMs: Math.max(0, this.now() - started),
    }
  }

  private now(): number {
    try {
      return this.clock()
    } catch {
      return Date.now()
    }
  }
}

export function createHealthService(options: HealthServiceOptions = {}): HealthService {
  return new HealthService(options)
}
