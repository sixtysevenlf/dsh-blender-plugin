import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  gatewayBindingFor,
  resetSupervisorsForTest,
} from '../../../src/host/supervisor-wiring.js'
import { gatewayJson } from '../../../src/gateway-client/index.js'
import { startFakeBackend } from '../../helpers/fake-backend.mjs'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

const CONSUMERS = [
  'src/tools/shared/gateway.ts',
  'src/tools/shared/session.ts',
  'src/tools/session/execute.ts',
  'src/tools/op/execute.ts',
  'src/tools/see/capture.ts',
  'src/tools/py/execute.ts',
  'src/tools/run/execute.ts',
  'src/tools/inspect/execute.ts',
  'src/tui/gateway.ts',
  'src/tui/commands.ts',
  'src/tui/selection.ts',
  'src/tui/mentions.ts',
  'src/host/virtual-gui-panel.ts',
  'src/host/virtual-gui-permission.ts',
  'src/features/dnn/config.ts',
  'src/headless/receipts/envelope.ts',
  'src/plugin-lifecycle.ts',
]

describe('GatewayBinding composition root (W1)', () => {
  let backend: Awaited<ReturnType<typeof startFakeBackend>>
  beforeEach(async () => {
    backend = await startFakeBackend()
    resetSupervisorsForTest()
  })
  afterEach(async () => {
    resetSupervisorsForTest()
    await backend.close()
  })

  it('shares one supervisor + client and resolves requests through endpoint().baseUrl', async () => {
    const first = gatewayBindingFor(backend.port)
    const second = gatewayBindingFor(backend.port)
    expect(second).toBe(first)
    expect(first.endpoint()).toEqual({
      port: backend.port,
      baseUrl: 'http://127.0.0.1:' + String(backend.port),
    })
    const body = await gatewayJson(first.client, '/status')
    expect(body).toBeTypeOf('object')
    expect(backend.requests.length).toBeGreaterThan(0)
  })

  it('has no production consumer constructing a client or base URL from a port', () => {
    for (const rel of CONSUMERS) {
      const source = read(rel)
      expect(source, rel).not.toContain('clientFor(')
      expect(source, rel).not.toContain('supervisorFor(')
      expect(source, rel).not.toMatch(/gateway(?:Json|Post)\(\s*port\b/)
      expect(source, rel).not.toMatch(/(?:fetchFrame|fetchView)\(\s*port\b/)
    }
    const dnn = read('src/features/dnn/config.ts')
    expect(dnn).not.toContain('39877')
    expect(dnn).not.toContain('portOf')
    expect(dnn).not.toMatch(/\bport\?: number/)
    const tuiTypes = read('src/tui/types.ts')
    expect(tuiTypes).not.toMatch(/interface TuiHostOptions[\s\S]*?\bport: number/)
    expect(tuiTypes).toContain('gateway: TuiGateway')
  })

  it('takes the client baseUrl from supervisor.endpoint().baseUrl in the composition root', () => {
    const wiring = read('src/host/supervisor-wiring.ts')
    expect(wiring).toContain('createGatewayClient({ baseUrl: supervisor.endpoint().baseUrl })')
    expect(wiring).toContain('createGatewayBinding(registered, client)')
    const plugin = read('src/plugin.ts')
    expect(plugin).toContain('gatewayBindingFor(port)')
    expect(plugin).not.toContain('registerToolSurface(ctx, port)')
    expect(plugin).not.toContain('registerLifecycle(ctx, port')
  })
})
