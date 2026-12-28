import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  gatewayBindingFor,
  resetSupervisorsForTest,
  supervisorFor,
} from '../../../src/host/supervisor-wiring.js'
import { executeSession } from '../../../src/tools/session/execute.js'
import { startFakeBackend } from '../../helpers/fake-backend.mjs'

let backend: Awaited<ReturnType<typeof startFakeBackend>>

beforeEach(async () => {
  backend = await startFakeBackend()
  resetSupervisorsForTest()
  const ready = await supervisorFor(backend.port).ensureReady()
  expect(ready.ok).toBe(true)
})

afterEach(async () => {
  resetSupervisorsForTest()
  await backend.close()
})

/** Break the socket after /health succeeded, so the tool sees a transport Failure. */
function dropConnection(path: 'GET /status' | 'GET /doctor') {
  backend.setHandler(path, (_body: unknown, req: { socket: { destroy(): void } }) => {
    req.socket.destroy()
    return { hang: true }
  })
}

describe('blender_session doctor failures use the canonical failure envelope', () => {
  const cases: Array<[string, { status: number; body: Buffer }]> = [
    ['200 empty body', { status: 200, body: Buffer.alloc(0) }],
    ['malformed JSON', { status: 200, body: Buffer.from('not-json') }],
    [
      '500 failure body',
      { status: 500, body: Buffer.from(JSON.stringify({ ok: false, error: 'boom' })) },
    ],
  ]
  for (const [name, response] of cases) {
    it(`maps ${name} to backend_error`, async () => {
      backend.setHandler('GET /doctor', () => ({
        status: response.status,
        headers: { 'content-type': 'application/json' },
        body: response.body,
      }))
      const out = (await executeSession(gatewayBindingFor(backend.port), { action: 'doctor' })) as {
        text?: string
        envelope?: { code?: string; stage?: string; retryable?: boolean }
      }
      expect(out.envelope).toMatchObject({
        code: 'backend_error',
        stage: 'addon',
        retryable: false,
      })
      expect(out.text).toContain('backend_error')
    })
  }
})

function jsonResponse(body: unknown, status = 200) {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(body)),
  }
}

describe('blender_session status/doctor observability text', () => {
  it('renders typed readiness, issues, evidence, log paths and metrics in status text', async () => {
    const checkedAt = Date.UTC(2026, 0, 1, 0, 0, 0)
    backend.setHandler('GET /status', () =>
      jsonResponse({
        ok: true,
        ready: false,
        status: 'not_ready',
        checkedAt,
        readiness: {
          gateway: { live: true },
          addon: { connected: true, ready_instances: 1 },
          bpy: { ok: false, error: 'bpy evidence missing' },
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
        diagnostics: {
          log: {
            dir: '/logs/gateway',
            file: '/logs/gateway/gateway.log',
            ready: true,
            degraded: false,
          },
          addonLogs: [
            {
              instanceId: 'inst-1',
              logPath: '/logs/addon/inst-1/addon-1.log',
              degraded: false,
            },
          ],
          metrics: {
            collectedAt: '2026-01-01T00:00:00.000Z',
            metrics: [
              {
                name: 'dsh_gateway_http_requests_total',
                values: [{ value: 1 }],
              },
            ],
          },
        },
      }),
    )
    const out = (await executeSession(gatewayBindingFor(backend.port), {
      action: 'status',
    })) as { text?: string }
    expect(out.text).toContain('bpy      not ready')
    expect(out.text).toContain('bpy evidence missing')
    expect(out.text).toContain('bpy_not_ready')
    expect(out.text).toContain('evidence=')
    expect(out.text).toContain('checkedAt=' + String(checkedAt))
    expect(out.text).toContain(new Date(checkedAt).toISOString())
    expect(out.text).toContain('/logs/gateway/gateway.log')
    expect(out.text).toContain('/logs/addon/inst-1/addon-1.log')
    expect(out.text).toContain('dsh_gateway_http_requests_total=1')
  })

  it('keeps requestId/addonRequestId/jobId and next_action in status failure text', async () => {
    backend.setHandler('GET /status', () =>
      jsonResponse({
        ok: false,
        code: 'backend_error',
        error: 'status boom',
        root_cause: 'status boom',
        fix: '先 blender_session action=doctor 看 Gateway/addon 状态',
        requestId: 'req-status-fixture',
        addonRequestId: 'addon-9',
        jobId: 'job-9',
        evidence: {
          requestId: 'req-status-fixture',
          addonRequestId: 'addon-9',
          jobId: 'job-9',
          reason: 'status_boom',
        },
      }),
    )
    const out = (await executeSession(gatewayBindingFor(backend.port), {
      action: 'status',
    })) as { text?: string; envelope?: Record<string, unknown> }
    expect(out.text).toContain('code: backend_error')
    expect(out.text).toMatch(/requestId: req-/)
    expect(out.text).toContain('addonRequestId: addon-9')
    expect(out.text).toContain('jobId: job-9')
    expect(out.text).toContain('next_action: 先 blender_session action=doctor')
    expect(out.envelope).toMatchObject({ code: 'backend_error' })
  })

  it('keeps requestId/addonRequestId/jobId and next_action in txn failure text', async () => {
    backend.setHandler('POST /txn', () =>
      jsonResponse({
        ok: false,
        code: 'backend_error',
        error: 'txn boom',
        root_cause: 'txn boom',
        fix: '用 blender_session action=txn op=list 查看快照',
        addonRequestId: 'addon-txn',
        jobId: 'job-txn',
        requestId: 'req-txn-fixture',
        evidence: {
          requestId: 'req-txn-fixture',
          addonRequestId: 'addon-txn',
          jobId: 'job-txn',
          reason: 'txn_boom',
        },
      }),
    )
    const out = (await executeSession(gatewayBindingFor(backend.port), {
      action: 'txn',
      op: 'list',
    })) as { text?: string }
    expect(out.text).toContain('code: backend_error')
    expect(out.text).toMatch(/requestId: req-/)
    expect(out.text).toContain('addonRequestId: addon-txn')
    expect(out.text).toContain('jobId: job-txn')
    expect(out.text).toContain('next_action: 用 blender_session action=txn op=list')
  })
})

describe('blender_session transport failures keep the alpha.1 codes', () => {
  it('maps a /status transport failure to gateway_unreachable, not backend_error', async () => {
    dropConnection('GET /status')
    const out = (await executeSession(gatewayBindingFor(backend.port), { action: 'status' })) as {
      envelope?: { code?: string; stage?: string }
    }
    expect(out.envelope?.code).toBe('gateway_unreachable')
    expect(out.envelope?.stage).toBe('transport')
  })

  it('maps a /doctor transport failure to gateway_unreachable, not a text success', async () => {
    dropConnection('GET /doctor')
    const out = (await executeSession(gatewayBindingFor(backend.port), { action: 'doctor' })) as {
      envelope?: { code?: string; stage?: string }
    }
    expect(out.envelope?.code).toBe('gateway_unreachable')
    expect(out.envelope?.stage).toBe('transport')
  })
})
