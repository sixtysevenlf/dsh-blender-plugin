import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetSupervisorsForTest, supervisorFor } from '../../../src/host/supervisor-wiring.js'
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

describe('blender_session transport failures keep the alpha.1 codes', () => {
  it('maps a /status transport failure to gateway_unreachable, not backend_error', async () => {
    dropConnection('GET /status')
    const out = (await executeSession(backend.port, { action: 'status' })) as {
      envelope?: { code?: string; stage?: string }
    }
    expect(out.envelope?.code).toBe('gateway_unreachable')
    expect(out.envelope?.stage).toBe('transport')
  })

  it('maps a /doctor transport failure to gateway_unreachable, not a text success', async () => {
    dropConnection('GET /doctor')
    const out = (await executeSession(backend.port, { action: 'doctor' })) as {
      envelope?: { code?: string; stage?: string }
    }
    expect(out.envelope?.code).toBe('gateway_unreachable')
    expect(out.envelope?.stage).toBe('transport')
  })
})
