import { afterEach, describe, expect, it } from 'vitest'
import { blenderCommand, footerField } from '../../../src/tui/index'
import type { TuiHostOptions } from '../../../src/tui/index'
import { startFakeHost, type FakeHost } from '../../helpers/fake-http'
import { testGatewayBinding } from '../../helpers/gateway-binding'

const CHECKED = Date.UTC(2026, 0, 1, 0, 0, 0)
const CHECKED_ISO = new Date(CHECKED).toISOString()

function optsAt(port: number): TuiHostOptions {
  return {
    gateway: testGatewayBinding(port),
    holder: 'plugin-pid-1',
  } as TuiHostOptions
}

const hosts: FakeHost[] = []
afterEach(async () => {
  while (hosts.length) await hosts.pop()!.close()
})

describe('TUI footer diagnostics', () => {
  it('shows degraded state and issue count without changing normal footer text', () => {
    const normal = footerField(
      {
        ok: true,
        channel: { lastOkAgeMs: 1200 },
        lease: {},
        jobs: { running: 0 },
        render: { busy: false },
        diagnostics: { degraded: false, errors: [] },
      },
      'h',
      29877,
    )
    expect(normal.text).toBe('Blender ●')
    expect(normal.tone).toBe('success')

    const degraded = footerField(
      {
        ok: true,
        channel: { lastOkAgeMs: 1200 },
        lease: {},
        jobs: { running: 0 },
        render: { busy: false },
        diagnostics: {
          degraded: true,
          errors: ['metrics: server down', 'presence: token=supersecret'],
        },
      },
      'h',
      29877,
    )
    expect(degraded.text).toContain('问题 2')
    expect(degraded.text).toContain('降级')
    expect(degraded.text.length).toBeLessThanOrEqual(24)
    expect(degraded.tone).toBe('warning')
    expect(degraded.detail).toContain('degraded')
    expect(degraded.detail).toContain('metrics: server down')
    expect(degraded.detail).not.toContain('supersecret')
  })

  it('counts structured health issues exposed through host diagnostics', () => {
    const field = footerField(
      {
        ok: true,
        channel: { lastOkAgeMs: 10 },
        lease: {},
        jobs: { running: 0 },
        render: { busy: false },
        diagnostics: {
          degraded: false,
          errors: [],
          health: {
            issues: [
              { code: 'queue_stalled', severity: 'error', message: 'queue stalled' },
              { code: 'log_writer_degraded', severity: 'error', message: 'log degraded' },
            ],
          },
        },
      },
      'h',
      29877,
    )
    expect(field.text).toContain('问题 2')
    expect(field.tone).toBe('warning')
  })
})

describe('TUI /blender status and doctor diagnostics', () => {
  it('shows degraded/issue details in /blender status', async () => {
    const host = await startFakeHost((request) => {
      if (request.path.startsWith('/host/state'))
        return {
          json: {
            ok: true,
            channel: { lastOkAgeMs: 1200, inflight: 0, lastCmd: 'get_addon_info' },
            lease: { active: false },
            render: { busy: false, ageMs: null },
            jobs: { running: 1 },
            diagnostics: {
              degraded: true,
              errors: ['metrics: metrics down', 'presence: token=supersecret'],
            },
          },
        }
      return { json: { ok: true } }
    })
    hosts.push(host)
    const out = await blenderCommand('status', optsAt(host.port))
    expect(out.kind).toBe('success')
    expect(out.text).toContain('通道：')
    expect(out.text).toContain('作业：1 个在跑')
    expect(out.text).toContain('诊断：degraded=true')
    expect(out.text).toContain('issues=2')
    expect(out.text).toContain('metrics: metrics down')
    expect(out.text).not.toContain('supersecret')
  })

  it('shows health issues, evidence, checkedAt, log paths and metrics in /blender doctor', async () => {
    const host = await startFakeHost((request) => {
      if (request.path.startsWith('/doctor'))
        return {
          json: {
            ok: true,
            addon: { kind: 'ok', summary: 'GUI 通道正常', fix: '无需处理' },
            ready: true,
            status: 'ready',
            checkedAt: CHECKED,
            readiness: {
              gateway: { live: true },
              addon: { connected: true, ready_instances: 1 },
              bpy: { ok: true },
            },
            issues: [
              {
                code: 'trajectory_write_failed',
                severity: 'warn',
                source: 'trajectory',
                message: 'trajectory write failed',
                evidence: { path: '/t/traj.jsonl', token: 'sk-secret-1234567890' },
              },
            ],
            diagnostics: {
              log: {
                dir: '/logs/gateway',
                file: '/logs/gateway/gateway.1.log',
                ready: true,
                degraded: false,
              },
              addonLogs: [
                {
                  instanceId: 'inst-1',
                  logDir: '/logs/addon/inst-1',
                  logPath: '/logs/addon/inst-1/addon-1.log',
                  degraded: true,
                  lastError: 'disk full',
                },
              ],
            },
            metrics: { calls: 2, errors: 0, timeouts: 0, inflight: 0, lastCmd: 'ping' },
          },
        }
      if (request.path.startsWith('/host/state')) return { json: { ok: true } }
      return { json: { ok: true } }
    })
    hosts.push(host)
    const out = await blenderCommand('doctor', optsAt(host.port))
    expect(out.kind).toBe('success')
    expect(out.text).toContain('诊断：ok')
    expect(out.text).toContain('GUI 通道正常')
    expect(out.text).toContain('ready=true')
    expect(out.text).toContain('checkedAt=' + String(CHECKED))
    expect(out.text).toContain(CHECKED_ISO)
    expect(out.text).toContain('trajectory_write_failed')
    expect(out.text).toContain('evidence=')
    expect(out.text).toContain('/logs/gateway/gateway.1.log')
    expect(out.text).toContain('/logs/addon/inst-1/addon-1.log')
    expect(out.text).toContain('degraded=true')
    expect(out.text).toMatch(/指标：.*calls=2/)
    expect(out.text).not.toContain('sk-secret-1234567890')
  })
})
