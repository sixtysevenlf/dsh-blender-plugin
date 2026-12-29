import type { EventLogger } from '#shared/observability/types.js'
import type { HealthService } from './health.js'
import type { HealthIssueCode, HealthSnapshot } from './health-types.js'
import type { GatewayMetrics } from './metrics.js'
import { refreshQueueMetrics } from './metrics-wiring.js'

export interface HealthMonitorOptions {
  health: HealthService
  logger?: EventLogger
  metrics?: GatewayMetrics
  clock?: () => number
  intervalMs?: number
  monitorIntervalMs?: number
  onSample?: (snapshot: HealthSnapshot) => void
  refreshQueue?: (now?: number) => void
}

export class HealthMonitor {
  private readonly health: HealthService
  private readonly logger?: EventLogger
  private readonly metrics?: GatewayMetrics
  private readonly clock: () => number
  private readonly intervalMs: number
  private readonly refreshQueue: (now?: number) => void
  private readonly onSample?: (snapshot: HealthSnapshot) => void
  private timer: ReturnType<typeof setInterval> | null = null
  private running = false
  private inFlight: Promise<unknown> | null = null
  private lastReady: boolean | null = null
  private lastCodes = ''

  constructor(options: HealthMonitorOptions) {
    this.health = options.health
    this.logger = options.logger
    this.metrics = options.metrics
    this.clock = options.clock ?? (() => Date.now())
    this.intervalMs = options.intervalMs ?? options.monitorIntervalMs ?? 5000
    this.onSample = options.onSample
    this.refreshQueue = options.refreshQueue ?? refreshQueueMetrics
  }

  start(): void {
    if (this.running) return
    this.running = true
    void this.sample()
    this.timer = setInterval(
      () => {
        void this.sample()
      },
      Math.max(1, this.intervalMs),
    )
    if (typeof (this.timer as { unref?: () => void }).unref === 'function') {
      ;(this.timer as { unref: () => void }).unref()
    }
  }

  async stop(): Promise<void> {
    this.running = false
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (this.inFlight) {
      try {
        await this.inFlight
      } catch {
        /* ignore */
      }
      this.inFlight = null
    }
  }

  isRunning(): boolean {
    return this.running
  }

  async sample(): Promise<HealthSnapshot | null> {
    const run = this.performSample()
    this.inFlight = run
    try {
      return await run
    } finally {
      if (this.inFlight === run) this.inFlight = null
    }
  }

  tick = (): Promise<HealthSnapshot | null> => this.sample()

  private async performSample(): Promise<HealthSnapshot | null> {
    if (!this.running) return null
    const now = this.safeNow()
    try {
      this.refreshQueue(now)
    } catch {
      /* queue refresh must not stop health sampling */
    }
    let snapshot: HealthSnapshot
    try {
      snapshot = await this.health.snapshot()
    } catch {
      return null
    }
    try {
      this.metrics?.setHealth(snapshot)
    } catch {
      /* ignore */
    }
    try {
      this.onSample?.(snapshot)
    } catch {
      /* ignore */
    }
    this.emitChanged(snapshot)
    return snapshot
  }

  private emitChanged(snapshot: HealthSnapshot): void {
    const codes = [...new Set(snapshot.issues.map((i) => i.code))].sort()
    const joined = codes.join(',')
    if (this.lastReady === snapshot.ready && this.lastCodes === joined) return
    const previous = new Set(this.lastCodes ? this.lastCodes.split(',') : [])
    const current = new Set<string>(codes)
    const added = codes.filter((c) => !previous.has(c))
    const removed = [...previous].filter((c) => !current.has(c))
    this.lastReady = snapshot.ready
    this.lastCodes = joined
    try {
      const level = snapshot.ready ? 'info' : 'error'
      this.logger?.[level]('health_changed', {
        ready: snapshot.ready,
        status: snapshot.status,
        checkedAt: snapshot.checkedAt,
        added,
        removed,
        issues: codes,
      })
    } catch {
      /* logging must not break monitor */
    }
  }

  private safeNow(): number {
    try {
      return this.clock()
    } catch {
      return Date.now()
    }
  }
}

export function createHealthMonitor(options: HealthMonitorOptions): HealthMonitor {
  return new HealthMonitor(options)
}

export type { HealthIssueCode }
