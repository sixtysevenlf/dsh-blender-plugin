import { describe, expect, it } from 'vitest'
import type { GatewayBinding } from '../../../src/host/gateway-binding.js'
import { dispatchVirtualGuiRpc } from '../../../src/host/virtual-gui-permission.js'

const OWNER = { principal: { kind: 'owner' } }
const GUEST = { principal: { kind: 'guest' } }

type RequestJson = (req: {
  method: 'GET' | 'POST'
  path: string
  body?: unknown
}) => Promise<unknown>

function makeBinding(requestJson: RequestJson): {
  binding: GatewayBinding
  calls: Array<{ method: 'GET' | 'POST'; path: string; body?: unknown }>
} {
  const calls: Array<{ method: 'GET' | 'POST'; path: string; body?: unknown }> = []
  const endpoint = { port: 41000, baseUrl: 'http://127.0.0.1:41000' }
  const binding = {
    client: {
      health: async () => null,
      requestJson: async (req: { method: 'GET' | 'POST'; path: string; body?: unknown }) => {
        calls.push(req)
        return await requestJson(req)
      },
      requestNdjson: async () => ({ ok: true, value: undefined }),
      requestBytes: async () => ({
        ok: true,
        value: { status: 200, headers: {}, bytes: new Uint8Array() },
      }),
    },
    supervisor: {
      ensureReady: async () => ({ ok: true, adopted: false }),
      endpoint: () => endpoint,
      lastFailure: () => null,
      stop: async () => {},
    },
    endpoint: () => endpoint,
    ensureReady: async () => ({ ok: true, adopted: false }),
  } as unknown as GatewayBinding
  return { binding, calls }
}

function webHandler(binding: GatewayBinding) {
  return dispatchVirtualGuiRpc(binding)
}

function expectPlainDetails(value: unknown): asserts value is Record<string, unknown> {
  expect(typeof value).toBe('object')
  expect(value).not.toBeNull()
  expect(Array.isArray(value)).toBe(false)
  const proto = value && typeof value === 'object' ? Object.getPrototypeOf(value) : null
  expect(proto === Object.prototype || proto === null).toBe(true)
}

describe('host web gateway RPC proxy', () => {
  it('is owner-only for every web operation and never touches the Gateway for guests', async () => {
    const { binding, calls } = makeBinding(async () => ({ ok: true, value: { ok: true } }))
    const handler = webHandler(binding)
    for (const payload of [
      { op: 'host-state' },
      { op: 'scene-items', q: 'cube' },
      { op: 'selection-latest' },
      { op: 'selection-consume', seq: 1 },
      { op: 'gateway-port-get' },
      { op: 'gateway-port-set', port: 41001 },
    ]) {
      const out = (await handler('web', payload, undefined, GUEST)) as {
        ok: boolean
        error?: { code: string; message: string; details?: unknown }
      }
      expect(out.ok).toBe(false)
      expect(out.error?.code).toBe('forbidden')
      expectPlainDetails(out.error?.details)
    }
    expect(calls).toHaveLength(0)
  })

  it('proxies host-state and wraps the Gateway body as value', async () => {
    const body = { presence: { sessions: [] }, virtualGui: { ready: true } }
    const { binding, calls } = makeBinding(async () => ({ ok: true, value: body }))
    const out = await webHandler(binding)('web', { op: 'host-state' }, undefined, OWNER)
    expect(out).toEqual({ ok: true, value: body })
    expect(calls).toEqual([{ method: 'GET', path: '/host/state' }])
  })

  it('encodes scene-items q and proxies selection latest/consume', async () => {
    const { binding, calls } = makeBinding(async (req) => {
      if (req.path.startsWith('/host/scene-items'))
        return { ok: true, value: { ok: true, objects: [] } }
      if (req.path === '/host/selection/latest') {
        return { ok: true, value: { ok: true, unconsumed: false } }
      }
      return { ok: true, value: { ok: true, consumed: true } }
    })
    const handler = webHandler(binding)
    await expect(
      handler('web', { op: 'scene-items', q: 'a b&c' }, undefined, OWNER),
    ).resolves.toEqual({
      ok: true,
      value: { ok: true, objects: [] },
    })
    await expect(handler('web', { op: 'selection-latest' }, undefined, OWNER)).resolves.toEqual({
      ok: true,
      value: { ok: true, unconsumed: false },
    })
    await expect(
      handler(
        'web',
        { op: 'selection-consume', seq: 3, ok: true, how: 'actions' },
        undefined,
        OWNER,
      ),
    ).resolves.toEqual({ ok: true, value: { ok: true, consumed: true } })
    expect(calls).toEqual([
      { method: 'GET', path: '/host/scene-items?q=a%20b%26c' },
      { method: 'GET', path: '/host/selection/latest' },
      {
        method: 'POST',
        path: '/host/selection/consume',
        body: { seq: 3, ok: true, how: 'actions' },
      },
    ])
  })

  it('rejects unknown web operations and invalid payloads before touching the Gateway', async () => {
    const { binding, calls } = makeBinding(async () => ({ ok: true, value: { ok: true } }))
    const handler = webHandler(binding)
    const cases: unknown[] = [
      {},
      { op: 'bogus' },
      { op: 'host-state', extra: true },
      { op: 'selection-latest', extra: true },
      { op: 'scene-items' },
      { op: 'scene-items', q: 4 },
      { op: 'scene-items', q: 'cube', extra: true },
      { op: 'selection-consume', seq: '1' },
      { op: 'selection-consume', ok: 'yes' },
      { op: 'selection-consume', how: 1 },
      { op: 'selection-consume', reason: false },
      { op: 'selection-consume', seq: 1, token: 'x' },
      'not-an-object',
    ]
    for (const payload of cases) {
      const out = (await handler('web', payload, undefined, OWNER)) as {
        ok: boolean
        error?: { code: string; message: string; details?: unknown }
      }
      expect(out.ok, JSON.stringify(payload)).toBe(false)
      expect(out.error?.code, JSON.stringify(payload)).toBe('invalid_params')
      expectPlainDetails(out.error?.details)
    }
    expect(calls).toHaveLength(0)
  })

  it('maps an unreachable Gateway to a structured gateway_unreachable failure', async () => {
    const { binding } = makeBinding(async () => ({
      ok: false,
      failure: {
        ok: false,
        code: 'gateway_unreachable',
        error: 'gateway_unreachable',
        root_cause: 'connect ECONNREFUSED',
        hint: 'start the Gateway',
        stage: 'transport',
        http: 503,
        retryable: true,
        transport: true,
      },
    }))
    const out = (await webHandler(binding)('web', { op: 'host-state' }, undefined, OWNER)) as {
      ok: boolean
      error?: { code: string; message: string; details?: unknown }
    }
    expect(out.ok).toBe(false)
    expect(out.error?.code).toBe('gateway_unreachable')
    expect(out.error?.message).toContain('ECONNREFUSED')
    expectPlainDetails(out.error?.details)
    expect(out.error?.details).toMatchObject({ stage: 'gateway', status: 0 })
  })

  it('preserves a Gateway business failure code and details', async () => {
    const { binding } = makeBinding(async () => ({
      ok: false,
      failure: {
        ok: false,
        code: 'invalid_params',
        error: 'invalid_params',
        root_cause: 'q too long',
        hint: 'shorten q',
        stage: 'addon',
        http: 400,
        retryable: false,
        field: 'q',
      },
    }))
    const out = (await webHandler(binding)(
      'web',
      { op: 'scene-items', q: 'x' },
      undefined,
      OWNER,
    )) as {
      ok: boolean
      error?: { code: string; message: string; details?: unknown }
    }
    expect(out.ok).toBe(false)
    expect(out.error?.code).toBe('invalid_params')
    expect(out.error?.message).toContain('q too long')
    expectPlainDetails(out.error?.details)
    expect(out.error?.details).toMatchObject({
      stage: 'gateway',
      status: 400,
      reason: 'q too long',
      upstreamCode: 'invalid_params',
      field: 'q',
    })
  })

  it('returns switch_in_progress with its details and never remaps it to gateway_unreachable', async () => {
    const { binding, calls } = makeBinding(async () => ({
      ok: false,
      failure: {
        ok: false,
        code: 'switch_in_progress',
        error: 'switch_in_progress',
        root_cause: 'Gateway port switch is in progress',
        hint: 'wait for the switch to finish',
        stage: 'config',
        http: 409,
        retryable: true,
        evidence: {
          phase: 'committing',
          startedAt: 12345,
          targetPort: 41001,
        },
      },
    }))
    const out = (await webHandler(binding)('web', { op: 'host-state' }, undefined, OWNER)) as {
      ok: boolean
      error?: { code: string; message: string; details?: unknown }
    }
    expect(calls).toHaveLength(1)
    expect(out.ok).toBe(false)
    expect(out.error?.code).toBe('switch_in_progress')
    expect(out.error?.code).not.toBe('gateway_unreachable')
    expectPlainDetails(out.error?.details)
    expect(out.error?.details).toEqual({
      phase: 'committing',
      startedAt: 12345,
      targetPort: 41001,
    })
  })
})
