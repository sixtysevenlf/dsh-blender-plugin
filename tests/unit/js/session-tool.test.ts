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
