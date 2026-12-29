import { afterEach, describe, expect, it } from 'vitest'
import {
  HTTP_DURATION_BUCKETS,
  createGatewayMetrics,
  normalizeMetricMethod,
  normalizeMetricRoute,
  normalizeWorkerOp,
  type GatewayMetrics,
} from '../../../runtime/core/observability/metrics.js'
import {
  bindAppQueueMetrics,
  refreshQueueMetrics,
} from '../../../runtime/core/observability/metrics-wiring.js'
import { createHealthRoutes } from '../../../runtime/http/routes/health.js'
import { JobQueue } from '../../../runtime/services/jobs/queue.js'

type JsonMetric = { name: string; values: Array<Record<string, any>> }
const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
})

async function json(m: GatewayMetrics): Promise<JsonMetric[]> {
  return (await m.registry.getMetricsAsJSON()) as unknown as JsonMetric[]
}
async function values(m: GatewayMetrics, name: string): Promise<Array<Record<string, any>>> {
  return (await json(m)).find((x) => x.name === name)?.values ?? []
}
async function scalar(m: GatewayMetrics, name: string): Promise<number> {
  return Number((await values(m, name))[0]?.value ?? 0)
}
async function labelled(
  m: GatewayMetrics,
  name: string,
  labels: Record<string, unknown>,
): Promise<number> {
  const row = (await values(m, name)).find((x) =>
    Object.entries(labels).every(([k, v]) => x.labels?.[k] === v),
  )
  return Number(row?.value ?? 0)
}
async function histCount(
  m: GatewayMetrics,
  name: string,
  labels: Record<string, unknown>,
): Promise<number> {
  const row = (await values(m, name)).find(
    (x) =>
      (x.metricName === `${name}_count` || x.metricName === undefined) &&
      Object.entries(labels).every(([k, v]) => x.labels?.[k] === v),
  )
  return Number(row?.value ?? 0)
}

describe('golden signals 6.1', () => {
  it('isolates per-App registries and default metrics', async () => {
    const a = createGatewayMetrics()
    const b = createGatewayMetrics()
    expect(a.registry).not.toBe(b.registry)
    const an = (await json(a)).map((x) => x.name)
    const bn = (await json(b)).map((x) => x.name)
    expect(an).toContain('process_cpu_user_seconds_total')
    expect(an).toContain('nodejs_heap_size_used_bytes')
    expect(bn).toContain('process_cpu_user_seconds_total')
    a.recordHttp({ method: 'GET', route: 'health', outcome: 'success', durationMs: 1 })
    expect(await labelled(a, 'dsh_gateway_http_requests_total', { route: 'health' })).toBe(1)
    expect(await labelled(b, 'dsh_gateway_http_requests_total', { route: 'health' })).toBe(0)
  })

  it('counts all HTTP outcomes once and observes failed/aborted/stream samples', async () => {
    const m = createGatewayMetrics({ collectDefaults: false })
    const outcomes = ['success', 'business_error', 'http_error', 'aborted', 'stream_failed']
    expect(HTTP_DURATION_BUCKETS).toEqual([
      0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300,
    ])
    for (let i = 0; i < outcomes.length; i++) {
      m.recordHttp({
        method: i % 2 ? 'post' : 'GET',
        route: i === 0 ? 'status' : '/secret/request-id-' + String(i),
        outcome: outcomes[i],
        durationMs: 10 + i,
      })
    }
    expect(
      await labelled(m, 'dsh_gateway_http_requests_total', { route: 'status', outcome: 'success' }),
    ).toBe(1)
    for (const outcome of outcomes.slice(1)) {
      expect(
        await labelled(m, 'dsh_gateway_http_requests_total', { route: 'unmatched', outcome }),
      ).toBe(1)
      expect(
        await histCount(m, 'dsh_gateway_http_request_duration_seconds', {
          route: 'unmatched',
          outcome,
        }),
      ).toBe(1)
    }
    expect(
      await histCount(m, 'dsh_gateway_http_request_duration_seconds', {
        route: 'status',
        outcome: 'success',
      }),
    ).toBe(1)
    expect(normalizeMetricRoute('not-a-route')).toBe('unmatched')
    expect(normalizeMetricMethod('CONNECT')).toBe('OTHER')
    const all = JSON.stringify(await json(m))
    expect(all).not.toContain('secret/request-id')
  })

  it('tracks HTTP and addon in-flight gauges and fixed outcome sets', async () => {
    const m = createGatewayMetrics({ collectDefaults: false })
    m.setHttpInflight(2, 3)
    expect(await labelled(m, 'dsh_gateway_http_inflight_requests', { kind: 'http' })).toBe(2)
    expect(await labelled(m, 'dsh_gateway_http_inflight_requests', { kind: 'stream' })).toBe(3)
    m.beginHttp('stream')
    m.endHttp('stream')
    m.addonBegin()
    m.addonBegin()
    m.addonEnd()
    expect(await scalar(m, 'dsh_gateway_addon_inflight')).toBe(1)
    const addonOutcomes = [
      'success',
      'business_error',
      'transport_error',
      'timeout',
      'disconnected',
      'invalid_response',
    ]
    for (const outcome of addonOutcomes) {
      m.recordAddon({ outcome, durationMs: 25 })
      expect(await labelled(m, 'dsh_gateway_addon_requests_total', { outcome })).toBe(1)
      expect(await histCount(m, 'dsh_gateway_addon_request_duration_seconds', { outcome })).toBe(1)
    }
    m.recordAddon({ outcome: 'not-an-outcome', durationMs: 1 })
    expect(
      await labelled(m, 'dsh_gateway_addon_requests_total', { outcome: 'business_error' }),
    ).toBe(2)
    const labels = (await values(m, 'dsh_gateway_addon_requests_total')).flatMap((x) =>
      Object.keys(x.labels || {}),
    )
    expect(new Set(labels)).toEqual(new Set(['outcome']))
  })

  it('refreshes queue gauges by clock without transitions or counter increments', async () => {
    let now = 10_000
    const m = createGatewayMetrics({ collectDefaults: false, clock: () => now })
    const stats = {
      queued: 1,
      assigned: 1,
      running: 2,
      completed: 3,
      failed: 1,
      canceled: 2,
      capacity: { pending: 4, gpu: 1, cpu: 2 },
      oldestQueuedAt: 4000,
    }
    const queue = {
      calls: 0,
      stats() {
        this.calls++
        return stats as any
      },
    }
    const unbind = bindAppQueueMetrics(m, queue, () => now)
    cleanups.push(unbind)
    expect(typeof JobQueue.prototype.stats).toBe('function')
    refreshQueueMetrics()
    expect(queue.calls).toBe(1)
    for (const [state, count] of Object.entries({
      queued: 1,
      assigned: 1,
      running: 2,
      completed: 3,
      failed: 1,
      canceled: 2,
    }))
      expect(await labelled(m, 'dsh_gateway_jobs', { state })).toBe(count)
    expect(await scalar(m, 'dsh_gateway_queue_depth')).toBe(4)
    expect(await scalar(m, 'dsh_gateway_queue_capacity')).toBe(7)
    expect(await scalar(m, 'dsh_gateway_queue_oldest_wait_seconds')).toBeCloseTo(6)
    const submittedBefore = await histCount(m, 'dsh_gateway_http_request_duration_seconds', {})
    now = 16_000
    refreshQueueMetrics()
    expect(await scalar(m, 'dsh_gateway_queue_oldest_wait_seconds')).toBeCloseTo(12)
    expect(queue.calls).toBe(2)
    // Counter values are untouched by gauge refresh.
    expect(await scalar(m, 'dsh_gateway_queue_promote_failures_total')).toBe(0)
    expect(await histCount(m, 'dsh_gateway_http_request_duration_seconds', {})).toBe(
      submittedBefore,
    )
    const names = (await json(m)).map((x) => x.name)
    expect(names).toContain('dsh_gateway_queue_promote_failures_total')
    expect(names.some((n) => n.includes('addon_promote'))).toBe(false)
    // Running execution age is never folded into oldest wait: no waiting jobs => 0.
    const original = { ...stats }
    ;(stats as any).queued = 0
    ;(stats as any).assigned = 0
    ;(stats as any).running = 2
    ;(stats as any).oldestQueuedAt = null
    refreshQueueMetrics()
    expect(await scalar(m, 'dsh_gateway_queue_oldest_wait_seconds')).toBe(0)
    expect(await scalar(m, 'dsh_gateway_queue_depth')).toBe(2)
    Object.assign(stats, original)
    unbind()
    expect(() => refreshQueueMetrics()).not.toThrow()
  })

  it('refreshes queue gauges before /status diagnostics snapshot with strict shape', async () => {
    let now = 50_000
    const m = createGatewayMetrics({ collectDefaults: false, clock: () => now })
    const stats = {
      queued: 1,
      assigned: 0,
      running: 0,
      completed: 0,
      failed: 0,
      canceled: 0,
      capacity: 5,
      oldestQueuedAt: 44_000,
    }
    bindAppQueueMetrics(m, { stats: () => stats as any }, () => now)
    const routes = createHealthRoutes({
      metrics: m,
      jobQueue: { stats: () => stats },
      engine: { status: async () => ({}), metrics: () => ({}) },
      stats: { startedAt: 1 },
      clock: () => now,
    } as any)
    const sent: { value?: { status: number; body: Record<string, any> } } = {}
    const ctx = {
      json: (status: number, body: Record<string, any>) => {
        sent.value = { status, body }
      },
    } as any
    await routes.status(ctx)
    expect(sent.value?.status).toBe(200)
    expect(sent.value?.body.diagnostics.metrics).toBeTruthy()
    expect(Object.keys(sent.value!.body.diagnostics.metrics).sort()).toEqual([
      'collectedAt',
      'metrics',
    ])
    expect(typeof sent.value!.body.diagnostics.metrics.collectedAt).toBe('string')
    expect(Array.isArray(sent.value!.body.diagnostics.metrics.metrics)).toBe(true)
    expect(await scalar(m, 'dsh_gateway_queue_oldest_wait_seconds')).toBeCloseTo(6)
    now = 52_000
    await routes.status(ctx)
    expect(await scalar(m, 'dsh_gateway_queue_oldest_wait_seconds')).toBeCloseTo(8)
    // diagnostics.metrics must remain exactly the two-key snapshot, never a raw registry.
    const snap = sent.value!.body.diagnostics.metrics
    expect(Object.keys(snap).length).toBe(2)
    expect(snap.metrics.some((x: any) => x.name === 'dsh_gateway_queue_depth')).toBe(true)
  })

  it('normalizes worker RPC/state/exit/bad-line labels without forbidden ops or IDs', async () => {
    const m = createGatewayMetrics({ collectDefaults: false })
    m.recordWorkerStates([
      { name: 'a', state: 'ready' },
      { name: 'b', state: 'starting' },
      { name: 'c', state: 'exited' },
      { name: 'd', state: 'stopped' },
    ])
    expect(await labelled(m, 'dsh_gateway_worker_state', { state: 'ready' })).toBe(1)
    expect(await labelled(m, 'dsh_gateway_worker_state', { state: 'starting' })).toBe(1)
    expect(await labelled(m, 'dsh_gateway_worker_state', { state: 'stopped' })).toBe(1)
    m.recordWorkerRpc({ op: 'shutdown', outcome: 'success', durationMs: 2 })
    m.recordWorkerRpc({ op: 'exec', outcome: 'worker_closed', durationMs: 3 })
    m.recordWorkerRpc({ op: 'see', outcome: 'worker_eof', durationMs: 4 })
    m.recordWorkerRpc({ op: 'start', outcome: 'malformed', durationMs: 5 })
    m.recordWorkerRpc({ op: 'stop', outcome: 'malformed', durationMs: 5 })
    expect(
      await labelled(m, 'dsh_gateway_worker_rpc_total', { op: 'shutdown', outcome: 'success' }),
    ).toBe(1)
    expect(
      await labelled(m, 'dsh_gateway_worker_rpc_total', { op: 'exec', outcome: 'worker_closed' }),
    ).toBe(1)
    expect(
      await labelled(m, 'dsh_gateway_worker_rpc_total', { op: 'see', outcome: 'worker_eof' }),
    ).toBe(1)
    expect(
      await labelled(m, 'dsh_gateway_worker_rpc_total', { op: 'other', outcome: 'malformed' }),
    ).toBe(2)
    expect(
      (await values(m, 'dsh_gateway_worker_rpc_total')).some(
        (r) => r.labels?.op === 'start' || r.labels?.op === 'stop',
      ),
    ).toBe(false)
    expect(
      await histCount(m, 'dsh_gateway_worker_rpc_duration_seconds', { outcome: 'worker_closed' }),
    ).toBe(1)
    expect(
      await histCount(m, 'dsh_gateway_worker_rpc_duration_seconds', { outcome: 'worker_eof' }),
    ).toBe(1)
    m.recordWorkerStart('success')
    m.recordWorkerStart('failed')
    const starts = await values(m, 'dsh_gateway_worker_starts_total')
    expect(starts.map((r) => r.labels?.outcome).sort()).toEqual(['failed', 'success'])
    expect(await labelled(m, 'dsh_gateway_worker_starts_total', { outcome: 'success' })).toBe(1)
    expect(await labelled(m, 'dsh_gateway_worker_starts_total', { outcome: 'failed' })).toBe(1)
    m.recordWorkerExit('exit')
    m.recordWorkerExit('error')
    m.recordWorkerExit('stop')
    m.recordWorkerExit('spawn_failed')
    for (const reason of ['exit', 'error', 'stop', 'spawn_failed'])
      expect(await labelled(m, 'dsh_gateway_worker_exits_total', { reason })).toBe(1)
    m.recordMalformedLines(3)
    // Two malformed RPC outcomes above already incremented malformed lines by one each.
    expect(await scalar(m, 'dsh_gateway_worker_malformed_lines_total')).toBe(5)
    expect(normalizeWorkerOp('shutdown')).toBe('shutdown')
    expect(normalizeWorkerOp('start')).toBe('other')
    expect(normalizeWorkerOp('stop')).toBe('other')
    const labels = (await json(m)).flatMap((metric) =>
      metric.values.flatMap((r) => Object.keys(r.labels || {})),
    )
    const rich = new Set(labels)
    for (const forbidden of ['requestId', 'jobId', 'instanceId', 'path', 'pid', 'workerName'])
      expect(rich.has(forbidden)).toBe(false)
  })

  it('tracks queue promote failures only through the explicit queue event', async () => {
    const m = createGatewayMetrics({ collectDefaults: false })
    expect(await scalar(m, 'dsh_gateway_queue_promote_failures_total')).toBe(0)
    m.recordQueuePromoteFailure()
    m.recordQueuePromoteFailure()
    expect(await scalar(m, 'dsh_gateway_queue_promote_failures_total')).toBe(2)
    m.refreshQueue(
      {
        queued: 1,
        assigned: 0,
        running: 0,
        completed: 0,
        failed: 0,
        canceled: 0,
        capacity: 1,
        oldestQueuedAt: 1000,
      } as any,
      2000,
    )
    expect(await scalar(m, 'dsh_gateway_queue_promote_failures_total')).toBe(2)
  })
})
