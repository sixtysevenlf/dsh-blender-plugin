import { describe, expect, it } from 'vitest'
import { formatDoctor, formatStatus } from '../../../src/tools/session/presenter.js'

const CHECKED = Date.UTC(2026, 0, 1, 0, 0, 0)
const CHECKED_ISO = new Date(CHECKED).toISOString()

describe('session presenter typed readiness', () => {
  it('shows object readiness.bpy ok=false as not ready with reason instead of truthy', () => {
    const text = formatStatus(
      {
        ok: true,
        ready: false,
        status: 'not_ready',
        checkedAt: CHECKED,
        readiness: {
          gateway: { live: true },
          addon: { connected: true, ready_instances: 1 },
          bpy: { ok: false, error: 'bpy evidence cache unavailable' },
        },
        issues: [
          {
            code: 'bpy_not_ready',
            severity: 'error',
            source: 'bpy',
            message: 'no bpy evidence recorded',
            evidence: { reason: 'missing' },
          },
        ],
      },
      [],
    )
    expect(text).toContain('bpy      not ready')
    expect(text).toContain('bpy evidence cache unavailable')
    expect(text).not.toContain('bpy      ready')
  })

  it('keeps legacy boolean readiness values', () => {
    const ready = formatStatus(
      { ok: true, readiness: { gateway: true, addon: true, bpy: true } },
      [],
    )
    expect(ready).toContain('gateway  up')
    expect(ready).toContain('addon    connected')
    expect(ready).toContain('bpy      ready')

    const down = formatStatus(
      { ok: true, readiness: { gateway: false, addon: false, bpy: false } },
      [],
    )
    expect(down).toContain('gateway  down')
    expect(down).toContain('addon    disconnected')
    expect(down).toContain('bpy      not ready')
    expect(down).not.toContain('bpy      ready')
  })

  it('shows unknown for missing or malformed readiness instead of ready', () => {
    const cases: unknown[] = [
      {},
      { bpy: {} },
      { bpy: 'yes' },
      { bpy: null },
      { bpy: 1 },
      { bpy: [] },
      undefined,
    ]
    for (const readiness of cases) {
      const text = formatStatus({ ok: true, readiness } as any, [])
      expect(text).toContain('bpy      unknown')
      expect(text).not.toContain('bpy      ready')
    }
    const missing = formatStatus({ ok: true }, [])
    expect(missing).toContain('ready=unknown')
    expect(missing).not.toContain('ready=true')
  })
})

describe('session presenter health diagnostics', () => {
  const statusBody = {
    ok: true,
    ready: false,
    status: 'degraded',
    checkedAt: CHECKED,
    readiness: {
      gateway: { live: true },
      addon: { connected: true, ready_instances: 1 },
      bpy: { ok: false, error: 'bpy not ready' },
    },
    issues: [
      {
        code: 'addon_log_degraded',
        severity: 'error',
        source: 'logs',
        message: 'addon logging degraded password=supersecret',
        evidence: {
          instances: [{ instanceId: 'inst-1', token: 'sk-abcdefghijklmnop' }],
          note: 'x'.repeat(500),
        },
      },
      {
        code: 'bpy_not_ready',
        severity: 'error',
        source: 'bpy',
        message: 'bpy evidence is stale',
        evidence: { reason: 'stale', checkedAt: 123 },
      },
    ],
    diagnostics: {
      log: {
        dir: '/logs/gateway',
        file: '/logs/gateway/gateway.1.log',
        ready: true,
        degraded: false,
        level: 'info',
      },
      addonLogs: [
        {
          instanceId: 'inst-1',
          logDir: '/logs/addon/inst-1',
          logPath: '/logs/addon/inst-1/addon-123.log',
          degraded: true,
          lastError: 'write failed',
        },
      ],
      metrics: {
        collectedAt: '2026-01-01T00:00:00.000Z',
        metrics: [
          {
            name: 'dsh_gateway_http_requests_total',
            values: [{ value: 4, labels: { route: 'status' } }],
          },
          { name: 'dsh_gateway_health_ready', values: [{ value: 0 }] },
          { name: 'dsh_gateway_queue_depth', values: [{ value: 2 }] },
        ],
      },
    },
  }

  it('shows readiness, issues with bounded evidence, degraded state, log paths and metrics', () => {
    const text = formatStatus(statusBody, [])
    expect(text).toContain('ready=false')
    expect(text).toContain('degraded=true')
    expect(text).toContain('checkedAt=' + String(CHECKED))
    expect(text).toContain(CHECKED_ISO)
    expect(text).toContain('issues   2')
    expect(text).toContain('[error] addon_log_degraded')
    expect(text).toContain('source=logs')
    expect(text).toContain('evidence=')
    expect(text).toContain('logs     gateway=/logs/gateway/gateway.1.log')
    expect(text).toContain('addon[inst-1]=/logs/addon/inst-1/addon-123.log')
    expect(text).toContain('metrics  3 项')
    expect(text).toContain('dsh_gateway_http_requests_total=4')
    expect(text).toContain('dsh_gateway_queue_depth=2')
    expect(text).not.toContain('supersecret')
    expect(text).not.toContain('sk-abcdefghijklmnop')
    expect(text).toContain('x'.repeat(10))
  })

  it('shows the same health diagnostics in doctor text', () => {
    const doc = formatDoctor({
      ok: false,
      kind: 'addon-unresponsive',
      protocol: 13,
      root_cause: 'addon timeout',
      fix: 'check Blender',
      ready: false,
      status: 'not_ready',
      checkedAt: CHECKED,
      readiness: {
        gateway: { live: true },
        addon: { connected: true, ready_instances: 1 },
        bpy: { ok: false, error: 'bpy reply timeout' },
      },
      issues: [
        {
          code: 'bpy_not_ready',
          severity: 'error',
          source: 'bpy',
          message: 'bpy reply timed out',
          evidence: { reason: 'timeout' },
        },
      ],
      diagnostics: {
        log: {
          dir: '/gw-logs',
          file: '/gw-logs/gateway.log',
          ready: true,
          degraded: true,
          lastError: 'disk full',
        },
        addonLogs: [{ instanceId: 'i1', logPath: '/addon/i1/addon-9.log', degraded: false }],
      },
      metrics: { calls: 3, errors: 1, timeouts: 1, inflight: 0, lastCmd: 'get_addon_info' },
      checks: [{ name: 'tcp', ok: true }],
    })
    expect(doc).toContain('SESSION doctor · ok=false')
    expect(doc).toContain('bpy      not ready')
    expect(doc).toContain('bpy reply timeout')
    expect(doc).toContain('ready=false')
    expect(doc).toContain('checkedAt=' + String(CHECKED))
    expect(doc).toContain(CHECKED_ISO)
    expect(doc).toContain('bpy_not_ready')
    expect(doc).toContain('evidence=')
    expect(doc).toContain('/gw-logs/gateway.log')
    expect(doc).toContain('/addon/i1/addon-9.log')
    expect(doc).toContain('degraded=true')
    expect(doc).toMatch(/metrics .*calls=3/)
  })

  it('redacts and bounds issue evidence and messages', () => {
    const huge = 'A'.repeat(5000)
    const text = formatStatus(
      {
        ok: true,
        readiness: { bpy: { ok: false, error: 'E'.repeat(1000) } },
        issues: [
          {
            code: 'bpy_not_ready',
            severity: 'error',
            source: 'bpy',
            message: huge + ' password=supersecret',
            evidence: { secret: 'sk-12345678901234567890', blob: 'B'.repeat(5000) },
          },
        ],
        diagnostics: {},
      },
      [],
    )
    expect(text.length).toBeLessThan(3000)
    expect(text).toContain('truncated')
    expect(text).not.toContain('sk-12345678901234567890')
    expect(text).not.toContain('supersecret')
  })
})
