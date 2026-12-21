import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gatewayBindingFor, resetSupervisorsForTest } from '../../../src/host/supervisor-wiring.js'
import { bindingControlFor, createGatewayBinding } from '../../../src/host/gateway-binding.js'
import { gatewayJson } from '../../../src/gateway-client/index.js'
import type {
  GatewayClient,
  GatewayRequest,
  GatewayResult,
} from '../../../src/gateway-client/index.js'
import type { EnsureResult, HostSupervisor } from '../../../src/supervisor.js'
import { startFakeBackend } from '../../helpers/fake-backend.mjs'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

function fakeSupervisor(port: number): HostSupervisor {
  return {
    ensureReady: async (): Promise<EnsureResult> => ({ ok: true, adopted: false }),
    endpoint: () => ({ port, baseUrl: 'http://127.0.0.1:' + String(port) }),
    lastFailure: () => null,
    stop: async () => {},
  }
}

function fakeClient(
  marker: string,
  override?: (req: GatewayRequest) => Promise<GatewayResult<Record<string, unknown>>> | undefined,
): GatewayClient & { requestPaths: string[]; healthCalls: number } {
  const requestPaths: string[] = []
  let healthCalls = 0
  return {
    requestPaths,
    get healthCalls() {
      return healthCalls
    },
    async health() {
      healthCalls += 1
      return { marker: marker + '-health' }
    },
    async requestJson<T>(req: GatewayRequest): Promise<GatewayResult<T>> {
      requestPaths.push(req.path)
      const custom = override?.(req)
      if (custom) return (await custom) as unknown as GatewayResult<T>
      return { ok: true, value: { from: marker, path: req.path } as T }
    },
    async requestNdjson<_T>(): Promise<GatewayResult<void>> {
      return { ok: true, value: undefined }
    },
    async requestBytes() {
      return {
        ok: true,
        value: { status: 200, headers: {}, bytes: new Uint8Array([1]) },
      }
    },
  }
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

  it('exposes exactly the unchanged public GatewayBinding shape through getters', () => {
    const oldSupervisor = fakeSupervisor(45993)
    const oldClient = fakeClient('old')
    const binding = createGatewayBinding(oldSupervisor, oldClient)
    expect(Object.keys(binding).sort()).toEqual(['client', 'endpoint', 'ensureReady', 'supervisor'])
    expect(binding.supervisor).toBe(oldSupervisor)
    expect(binding.endpoint()).toEqual(oldSupervisor.endpoint())
    expect(bindingControlFor(binding)).not.toBeNull()
    expect(Object.keys(binding)).not.toContain('raw')
    expect(Object.keys(binding)).not.toContain('control')
  })

  it('fails fast with switch_in_progress during switching while health stays raw and in-flight stays on old target', async () => {
    let releaseOld!: (value: Record<string, unknown>) => void
    const oldClient = fakeClient('old', (req) =>
      req.path === '/slow'
        ? new Promise<GatewayResult<Record<string, unknown>>>((resolve) => {
            releaseOld = (value) => resolve({ ok: true, value })
          })
        : undefined,
    )
    const newClient = fakeClient('new')
    const oldSupervisor = fakeSupervisor(45994)
    const newSupervisor = fakeSupervisor(45995)
    const binding = createGatewayBinding(oldSupervisor, oldClient)
    const control = bindingControlFor(binding)!

    const inFlight = binding.client.requestJson<Record<string, unknown>>({
      method: 'GET',
      path: '/slow',
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    control.beginSwitch({ phase: 'guarding', startedAt: 1234, targetPort: 45995 })

    const ready = await binding.ensureReady()
    expect(ready.ok).toBe(false)
    if (!ready.ok) {
      expect(ready.failure).toMatchObject({
        code: 'switch_in_progress',
        stage: 'config',
        retryable: true,
        evidence: { phase: 'guarding', startedAt: 1234, targetPort: 45995 },
      })
    }
    const json = await binding.client.requestJson({ method: 'GET', path: '/x' })
    expect(json.ok).toBe(false)
    if (!json.ok) {
      expect(json.failure).toMatchObject({
        code: 'switch_in_progress',
        stage: 'config',
        retryable: true,
        http: 409,
        evidence: { phase: 'guarding', startedAt: 1234, targetPort: 45995 },
      })
    }
    const ndjson = await binding.client.requestNdjson({ method: 'GET', path: '/y' }, () => {})
    expect(ndjson.ok).toBe(false)
    if (!ndjson.ok) expect(ndjson.failure.code).toBe('switch_in_progress')
    const bytes = await binding.client.requestBytes({ method: 'GET', path: '/z' })
    expect(bytes.ok).toBe(false)
    if (!bytes.ok) expect(bytes.failure.code).toBe('switch_in_progress')
    // health() is the supervisor probe and stays raw (old target).
    expect(await binding.client.health()).toEqual({ marker: 'old-health' })
    expect(oldClient.healthCalls).toBeGreaterThan(0)

    // The in-flight request started before switching still resolves from old.
    releaseOld({ from: 'old' })
    await expect(inFlight).resolves.toMatchObject({ ok: true, value: { from: 'old' } })

    // Swapping target takes effect only after switching is cleared.
    control.setTarget({ supervisor: newSupervisor, client: newClient })
    control.endSwitch()
    expect(binding.supervisor).toBe(newSupervisor)
    expect(binding.endpoint().port).toBe(45995)
    await expect(binding.ensureReady()).resolves.toEqual({ ok: true, adopted: false })
    const after = await binding.client.requestJson({ method: 'GET', path: '/after' })
    expect(after.ok).toBe(true)
    expect(newClient.requestPaths).toContain('/after')
    expect(oldClient.requestPaths).not.toContain('/after')
  })

  it('keeps the port-switch internals off the public binding and uses the holder in plugin wiring', () => {
    const lifecycle = read('src/plugin-lifecycle.ts')
    expect(lifecycle).toContain('binding.supervisor.stop()')
    expect(lifecycle).not.toContain('const supervisor = binding.supervisor')
    const plugin = read('src/plugin.ts')
    expect(plugin).toContain('registerPortSwitchContext(binding')
    const portSwitch = read('src/host/port-switch.ts')
    expect(portSwitch).toContain('rawClient()')
    expect(portSwitch).toContain('switch_in_progress')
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
