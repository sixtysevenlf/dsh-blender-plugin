import type { GatewayMetrics } from './metrics.js'
import type { JobQueue, JobQueueStats } from '../../services/jobs/queue.js'

export interface QueueMetricsBinding {
  metrics: GatewayMetrics
  queue?: Pick<JobQueue, 'stats'> | null
  clock?: () => number
}

let binding: QueueMetricsBinding | null = null

export function bindQueueMetrics(next: QueueMetricsBinding): () => void {
  const previous = binding
  binding = next
  return () => {
    if (binding === next) binding = previous
  }
}

export function getQueueMetricsBinding(): QueueMetricsBinding | null {
  return binding
}

/** Refresh queue gauges from the currently bound App queue. Zero-argument safe no-op. */
export function refreshQueueMetrics(now?: number): void {
  const current = binding
  if (!current || !current.queue) return
  let stats: JobQueueStats
  try {
    stats = current.queue.stats()
  } catch {
    return
  }
  const t = now ?? (current.clock ? current.clock() : Date.now())
  current.metrics.refreshQueue(stats, t)
}

export function bindAppQueueMetrics(
  metrics: GatewayMetrics,
  queue: Pick<JobQueue, 'stats'> | null | undefined,
  clock?: () => number,
): () => void {
  return bindQueueMetrics({ metrics, queue, clock })
}
