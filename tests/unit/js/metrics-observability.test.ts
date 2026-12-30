import { describe, expect, it } from 'vitest'
import {
  HTTP_DURATION_BUCKETS,
  createGatewayMetrics,
  normalizeMetricMethod,
  normalizeMetricRoute,
  normalizeWorkerOp,
} from '../../../runtime/core/observability/metrics.js'
import {
  bindAppQueueMetrics,
  refreshQueueMetrics,
} from '../../../runtime/core/observability/metrics-wiring.js'

async function rows(m: ReturnType<typeof createGatewayMetrics>) {
  const json = await m.registry.getMetricsAsJSON()
  const out = new Map<string, Array<Record<string, any>>>()
  for (const item of json as any[]) out.set(item.name, item.values)
  return out
}

describe('gateway metrics 6.1', () => {
  it('isolates registries/default metrics between two Apps', async () => {
    const a = createGatewayMetrics()
    const b = createGatewayMetrics()
    expect(a.registry).not.toBe(b.registry)
    const ar = await rows(a)
    const br = await rows(b)
    expect(ar.has('process_cpu_user_seconds_total')).toBe(true)
    expect(br.has('process_cpu_user_seconds_total')).toBe(true)
    expect(ar.has('nodejs_heap_size_used_bytes')).toBe(true)
  })

  it('records HTTP outcomes once with normalized labels and fixed buckets', async () => {
    const m = createGatewayMetrics({ collectDefaults: false })
    m.recordHttp({ method: 'get', route: 'status', outcome: 'success', durationMs: 12 })
    m.recordHttp({ method: 'POST', route: '/weird/secret', outcome: 'http_error', durationMs: 50 })
    m.recordHttp({ method: 'POST', route: 'plan', outcome: 'business_error', durationMs: 20 })
    expect(HTTP_DURATION_BUCKETS).toEqual([
      0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300,
    ])
    const r = await rows(m)
    const req = r.get('dsh_gateway_http_requests_total')!
    expect(req).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { method: 'GET', route: 'status', outcome: 'success' },
          value: 1,
        }),
        expect.objectContaining({
          labels: { method: 'POST', route: 'unmatched', outcome: 'http_error' },
          value: 1,
        }),
        expect.objectContaining({
          labels: { method: 'POST', route: 'plan', outcome: 'business_error' },
          value: 1,
        }),
      ]),
    )
    const hist = r.get('dsh_gateway_http_request_duration_seconds') as any[]
    const planHist = hist.find(
      (x) => x.metricName?.endsWith('_count') && x.labels?.route === 'plan',
    ) as any
    expect(planHist?.value).toBe(1)
    expect(normalizeMetricRoute('nope')).toBe('unmatched')
    expect(normalizeMetricMethod('BREW')).toBe('OTHER')
  })

  it('tracks HTTP/addon/worker/job counters, gauges and snapshots', async () => {
    const m = createGatewayMetrics({ collectDefaults: false })
    m.setHttpInflight(2, 1)
    m.addonBegin()
    m.addonBegin()
    m.addonEnd()
    m.recordAddon({ outcome: 'timeout', durationMs: 10 })
    m.recordAddon({ outcome: 'bogus', durationMs: 1 })
    m.recordJobSubmitted('weird')
    m.recordJobFinished('render', 'completed', 250)
    m.recordQueuePromoteFailure()
    m.recordWorkerRpc({ op: 'shutdown', outcome: 'success', durationMs: 3 })
    m.recordWorkerRpc({ op: 'evil', outcome: 'worker_eof', durationMs: 1 })
    m.recordWorkerStart('failed')
    m.recordWorkerExit('spawn_failed')
    m.recordMalformedLines(2)
    m.refreshQueue(
      {
        queued: 1,
        assigned: 2,
        running: 3,
        completed: 0,
        failed: 0,
        canceled: 0,
        capacity: { pending: 4, gpu: 1, cpu: 2 },
        oldestQueuedAt: 1000,
      } as any,
      6000,
    )
    const r = await rows(m)
    expect(r.get('dsh_gateway_addon_requests_total')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { outcome: 'timeout' }, value: 1 }),
        expect.objectContaining({ labels: { outcome: 'business_error' }, value: 1 }),
      ]),
    )
    expect(r.get('dsh_gateway_worker_rpc_total')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { op: 'shutdown', outcome: 'success' }, value: 1 }),
        expect.objectContaining({ labels: { op: 'other', outcome: 'worker_eof' }, value: 1 }),
      ]),
    )
    expect(normalizeWorkerOp('STATUS')).toBe('status')
    expect(
      r.get('dsh_gateway_worker_malformed_lines_total')?.find((x) => x.labels?.code === undefined)
        ?.value ?? r.get('dsh_gateway_worker_malformed_lines_total')?.[0]?.value,
    ).toBe(2)
    const snap = await m.snapshot(1000)
    expect(Object.keys(snap).sort()).toEqual(['collectedAt', 'metrics'])
    expect(snap.collectedAt).toBe('1970-01-01T00:00:01.000Z')
    expect(Array.isArray(snap.metrics)).toBe(true)
  })

  it('refreshes bound queue gauges with injected clock and supports unbind', async () => {
    let now = 10_000
    const m = createGatewayMetrics({ collectDefaults: false, clock: () => now })
    const stats = {
      queued: 1,
      assigned: 1,
      running: 0,
      completed: 2,
      failed: 1,
      canceled: 0,
      capacity: 5,
      oldestQueuedAt: 4000,
    } as any
    const unbind = bindAppQueueMetrics(m, { stats: () => stats } as any, () => now)
    refreshQueueMetrics()
    let r = await rows(m)
    const wait = () => r.get('dsh_gateway_queue_oldest_wait_seconds')![0].value
    expect(wait()).toBeCloseTo(6)
    now += 3000
    refreshQueueMetrics()
    r = await rows(m)
    expect(wait()).toBeCloseTo(9)
    expect(r.get('dsh_gateway_queue_depth')![0].value).toBe(2)
    expect(r.get('dsh_gateway_jobs')!.find((x) => x.labels?.state === 'completed')?.value).toBe(2)
    unbind()
    refreshQueueMetrics()
  })
})
