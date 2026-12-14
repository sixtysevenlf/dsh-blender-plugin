/**
 * Port conflict at the tool boundary: when another DSH host owns the Gateway
 * port, all six tools must return the structured GATEWAY_IN_USE failure envelope
 * instead of throwing an unregistered-code exception or spawning a second Gateway.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gatewayBindingFor, resetSupervisorsForTest } from '../../../src/host/supervisor-wiring.js'
import { executeSession } from '../../../src/tools/session/execute.js'
import { executeOp } from '../../../src/tools/op/execute.js'
import { executePy } from '../../../src/tools/py/execute.js'
import { executeSee } from '../../../src/tools/see/execute.js'
import { executeRun } from '../../../src/tools/run/execute.js'
import { executeInspect } from '../../../src/tools/inspect/execute.js'
import type { HostContext } from '../../../src/host/context.js'
import { startFakeBackend } from '../../helpers/fake-backend.mjs'

let backend: Awaited<ReturnType<typeof startFakeBackend>>
const ctx = {} as HostContext
const session = { id: 'sess-1', instanceId: 'inst-1' }

beforeEach(async () => {
  backend = await startFakeBackend()
  resetSupervisorsForTest()
  backend.setHandler('GET /health', () => ({
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(
      JSON.stringify({ ok: true, gateway: { hostId: 'another-host', pid: 4242 } }),
    ),
  }))
})

afterEach(async () => {
  resetSupervisorsForTest()
  await backend.close()
})

const cases: Array<[string, () => Promise<unknown>]> = [
  ['session', () => executeSession(gatewayBindingFor(backend.port), { action: 'status' })],
  ['op', () => executeOp(ctx, gatewayBindingFor(backend.port), { action: 'plan' })],
  ['py', () => executePy(ctx, gatewayBindingFor(backend.port), { code: '1+1' }, session)],
  ['see', () => executeSee(ctx, gatewayBindingFor(backend.port), { view: 'viewport' }, session)],
  ['run', () => executeRun(gatewayBindingFor(backend.port), { action: 'list' })],
  ['inspect', () => executeInspect(gatewayBindingFor(backend.port), { command: 'help' })],
]

describe('GATEWAY_IN_USE at the tool boundary', () => {
  for (const [name, run] of cases) {
    it(`${name} returns a structured failure without spawning or adopting`, async () => {
      const callsBefore = backend.requests.length
      let result: any
      await expect(
        (async () => {
          result = await run()
        })(),
      ).resolves.toBeUndefined()
      expect(result?.envelope).toMatchObject({
        ok: false,
        code: 'GATEWAY_IN_USE',
        stage: 'config',
      })
      expect(result.envelope.root_cause).toContain('another-host')
      expect(result.envelope.fix).toContain('DSH_BLENDER_GATEWAY_PORT')
      expect(result.envelope.next_action).toBeTruthy()
      expect(typeof result.text).toBe('string')
      // The supervisor may probe /health once to classify the owner; it must not
      // issue any other Gateway request.
      expect(backend.requests.length).toBe(callsBefore + 1)
    })
  }
})
