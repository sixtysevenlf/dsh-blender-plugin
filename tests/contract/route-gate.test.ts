import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ROUTE_SPECS } from '../../runtime/http/routes.generated.js'
import { createRouter } from '../../runtime/http/router.js'
import { createHttpState } from '../../runtime/http/state.js'
import type { RouteTableEntry } from '../../runtime/http/route-handlers.js'
import type { RouteSpec } from '../../runtime/http/routes.generated.js'
import type { RequestContext } from '../../runtime/http/context.js'
import { createRouteGate } from '../../runtime/http/middleware.js'
import { createJobRoutes } from '../../runtime/http/routes/job.js'
import type { HttpRouteDeps } from '../../runtime/http/routes/deps.js'
import type { LeaseStore } from '../../runtime/http/lease-store.js'

const servers: http.Server[] = []

afterEach(() => {
  while (servers.length) servers.pop()?.close()
})

async function serve(
  gate: (spec: RouteSpec, ctx: RequestContext) => Record<string, unknown> | null,
  handler: (ctx: RequestContext) => unknown = vi.fn((ctx: RequestContext) =>
    ctx.raw(200, { 'content-type': 'application/json' }, '{"ok":true}'),
  ),
): Promise<{ url: string; state: ReturnType<typeof createHttpState>; handler: typeof handler }> {
  const state = createHttpState()
  const table: RouteTableEntry[] = ROUTE_SPECS.map((spec) => ({
    spec,
    fn: handler as never,
  }))
  const server = http.createServer(
    createRouter({
      HOST: '127.0.0.1',
      PORT: 0,
      table,
      state,
      gate: (spec: RouteSpec, ctx: RequestContext) => gate(spec, ctx),
    }),
  )
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return { url: 'http://127.0.0.1:' + String(port), state, handler }
}

describe('generated route gates', () => {
  function spec(id: string): RouteSpec {
    const found = ROUTE_SPECS.find((s) => s.id === id)
    if (!found) throw new Error('missing spec ' + id)
    return found
  }
  function ctxFor(specRow: RouteSpec, payload: Record<string, unknown>, query = ''): never {
    return {
      id: 1,
      caller: null,
      route: specRow,
      body: JSON.stringify(payload),
      payload,
      query: new URLSearchParams(query),
      signal: null,
      deadline: 0,
      req: {},
      res: {},
      url: new URL('http://localhost/'),
      path: '/',
    } as never
  }
  function spyStore() {
    const calls: Array<{ payload: Record<string, unknown>; opts: { readOnly?: boolean } }> = []
    const store = {
      gate: (
        _caller: unknown,
        _sessions: unknown,
        payload: Record<string, unknown>,
        opts: { readOnly?: boolean },
      ) => {
        calls.push({ payload, opts })
        return null
      },
    } as unknown as LeaseStore
    return { store, calls }
  }

  it('declares one valid gate for every route spec', () => {
    expect(ROUTE_SPECS).toHaveLength(23)
    for (const spec of ROUTE_SPECS) {
      expect(['none', 'read', 'write', 'policy']).toContain(spec.gate)
      if (spec.gate === 'policy') expect(typeof spec.opPolicy).toBe('string')
    }
  })

  it('rejects with 409 and keeps the ok/error/hint/code envelope', async () => {
    const { url, state, handler } = await serve((spec) =>
      spec.gate === 'none'
        ? null
        : { ok: false, error: 'session_in_use', code: 'session_in_use', hint: 'detach' },
    )
    const res = await fetch(url + '/act', {
      method: 'POST',
      body: JSON.stringify({ op: 'move' }),
    })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({
      ok: false,
      error: 'session_in_use',
      code: 'session_in_use',
      hint: 'detach',
    })
    expect(handler).not.toHaveBeenCalled()
    expect(state.reqCounts.get('/act')).toBe(1)
  })

  it('returns 413 for a body over the 4 MiB limit', async () => {
    const { EventEmitter } = await import('node:events')
    const spec = ROUTE_SPECS.find((row) => row.id === 'act')
    if (!spec) throw new Error('missing act spec')
    let status = 0
    let body = ''
    const res = {
      writeHead: (code: number) => {
        status = code
      },
      end: (payload: string) => {
        body = payload
      },
    }
    const req = Object.assign(new EventEmitter(), {
      method: 'POST',
      url: '/act',
      headers: {},
      destroy: () => {},
    })
    const router = createRouter({
      HOST: '127.0.0.1',
      PORT: 0,
      state: createHttpState(),
      table: [{ spec, fn: vi.fn() }],
      gate: () => null,
    })
    const pending = router(req as never, res as never)
    req.emit('data', Buffer.alloc((4 << 20) + 1))
    await pending
    expect(status).toBe(413)
    expect(JSON.parse(body)).toMatchObject({
      ok: false,
      code: 'body_too_large',
      root_cause: 'payload too large',
      fallback: { kind: 'unavailable' },
    })
  })

  it('returns 400 when the request body stream fails', async () => {
    const { EventEmitter } = await import('node:events')
    const spec = ROUTE_SPECS.find((row) => row.id === 'act')
    if (!spec) throw new Error('missing act spec')
    let status = 0
    let body = ''
    const res = {
      writeHead: (code: number) => {
        status = code
      },
      end: (payload: string) => {
        body = payload
      },
    }
    const req = Object.assign(new EventEmitter(), {
      method: 'POST',
      url: '/act',
      headers: {},
    })
    const router = createRouter({
      HOST: '127.0.0.1',
      PORT: 0,
      state: createHttpState(),
      table: [{ spec, fn: vi.fn() }],
      gate: () => null,
    })
    const pending = router(req as never, res as never)
    req.emit('error', new Error('socket hang up'))
    await pending
    expect(status).toBe(400)
    expect(JSON.parse(body)).toMatchObject({
      ok: false,
      error: expect.stringContaining('socket hang up'),
    })
  })

  it('returns 500 when a matched handler throws', async () => {
    const { url } = await serve(
      () => null,
      async () => {
        throw new Error('handler boom')
      },
    )
    const res = await fetch(url + '/act', {
      method: 'POST',
      body: JSON.stringify({ op: 'move' }),
    })
    expect(res.status).toBe(500)
    expect(await res.json()).toMatchObject({
      ok: false,
      error: expect.stringContaining('handler boom'),
    })
  })

  it('requires caller identity for the internal queue surface', async () => {
    const calls: unknown[] = []
    const store = {
      gate: (...args: unknown[]) => {
        calls.push(args)
        return null
      },
    } as unknown as LeaseStore
    const { url, handler } = await serve((specRow, ctx) =>
      createRouteGate({ leases: store, sessions: {} as never })(specRow, ctx),
    )
    const body = JSON.stringify({ op: 'list' })
    const denied = await fetch(url + '/job', { method: 'POST', body })
    expect(denied.status).toBe(409)
    expect(await denied.json()).toMatchObject({
      ok: false,
      error: 'caller_identity_required',
      hint: 'send X-DSH-* headers',
    })
    expect(handler).not.toHaveBeenCalled()

    const accepted = await fetch(url + '/job', {
      method: 'POST',
      body,
      headers: {
        'x-dsh-host-id': 'host-a',
        'x-dsh-session-id': 'dsh-1',
        'x-dsh-agent-id': 'agent-main',
        'x-dsh-agent-role': 'main',
      },
    })
    expect(accepted.status).toBe(200)
    expect(await accepted.json()).toEqual({ ok: true })
    expect(handler).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(0)
  })

  it('streams heartbeat lines and the final envelope through ctx.stream', async () => {
    const { url } = await serve(
      () => null,
      async (ctx) => {
        await ctx.stream(async () => {
          await new Promise((resolve) => setTimeout(resolve, 35))
          return { ok: true, op: 'wait' }
        }, 10)
      },
    )
    const res = await fetch(url + '/job', {
      method: 'POST',
      body: JSON.stringify({ op: 'wait', id: 'job-1' }),
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/x-ndjson; charset=utf-8')
    expect(res.headers.get('x-dsh-stream')).toBe('1')
    const lines = (await res.text())
      .trim()
      .split(String.fromCharCode(10))
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    expect(lines.some((line) => line.heartbeat === true)).toBe(true)
    expect(lines.at(-1)).toEqual({ ok: true, op: 'wait' })
  })

  it('streams real /job wait heartbeats for the engine and queue surfaces', async () => {
    const deps = {
      jobQueue: {
        wait: async () => {
          await new Promise((resolve) => setTimeout(resolve, 30))
          return { job: { id: 'job-1', state: 'done' } }
        },
      },
      stats: {},
      pushRtt: () => {},
    } as unknown as HttpRouteDeps
    const jobSpec = ROUTE_SPECS.find((row) => row.id === 'job')
    if (!jobSpec) throw new Error('missing job spec')
    const state = createHttpState()
    const server = http.createServer(
      createRouter({
        HOST: '127.0.0.1',
        PORT: 0,
        state,
        table: [{ spec: jobSpec, fn: createJobRoutes(deps).job }],
        gate: () => null,
      }),
    )
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const base = 'http://127.0.0.1:' + String(port)

    const realSetInterval = globalThis.setInterval
    const intervalSpy = vi
      .spyOn(globalThis, 'setInterval')
      .mockImplementation((fn: (...args: never[]) => void, ms?: number, ...args: never[]) =>
        realSetInterval(fn, ms === 15000 ? 5 : ms, ...args),
      )

    async function lines(response: Response): Promise<Array<Record<string, unknown>>> {
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('application/x-ndjson; charset=utf-8')
      expect(response.headers.get('x-dsh-stream')).toBe('1')
      return (await response.text())
        .trim()
        .split(String.fromCharCode(10))
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    }

    try {
      const queueLines = await lines(
        await fetch(base + '/job', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-dsh-host-id': 'host-a',
            'x-dsh-session-id': 'dsh-1',
            'x-dsh-agent-id': 'agent-main',
            'x-dsh-agent-role': 'main',
          },
          body: JSON.stringify({ op: 'wait', id: 'job-1' }),
        }),
      )
      expect(queueLines.some((line) => line.heartbeat === true)).toBe(true)
      expect(queueLines.at(-1)).toMatchObject({
        ok: true,
        op: 'wait',
        job: { id: 'job-1', state: 'done' },
      })
    } finally {
      intervalSpy.mockRestore()
    }
  }, 10000)

  it('routes dry-run, isolated workers, txn scope and frame reads', () => {
    const { store, calls } = spyStore()
    const gate = createRouteGate({ leases: store, sessions: {} as never })
    expect(
      gate(
        spec('plan'),
        ctxFor(spec('plan'), {
          op: 'object_add',
          args: { dry_run: true },
          write_scope: 'exclusive',
        }),
      ),
    ).toBeNull()
    gate(spec('worker'), ctxFor(spec('worker'), { op: 'exec', isolated: true }))
    gate(spec('txn'), ctxFor(spec('txn'), { op: 'restore', write_scope: 'collection:rig' }))
    gate(spec('frame'), ctxFor(spec('frame'), {}, 'sessionId=s1&instanceId=inst'))
    expect(calls[0].opts.readOnly).toBe(true)
    expect(calls[1].payload.write_scope).toBe('exclusive')
    expect(calls[2].opts.readOnly).toBe(true)
    expect(calls[2].payload.sessionId).toBe('s1')
  })

  it('gates asset current_file plan queries through sessionRead even on dry_run', () => {
    const { store, calls } = spyStore()
    const gate = createRouteGate({ leases: store, sessions: {} as never })
    expect(
      gate(
        spec('plan'),
        ctxFor(spec('plan'), {
          op: 'asset_list',
          args: { source: 'dsh', dry_run: true },
        }),
      ),
    ).toBeNull()
    expect(calls).toHaveLength(0)
    expect(
      gate(
        spec('plan'),
        ctxFor(spec('plan'), {
          op: 'asset_list',
          args: { source: 'current_file', dry_run: true },
        }),
      ),
    ).toBeNull()
    expect(calls).toHaveLength(1)
    expect(calls[0].opts.readOnly).toBe(true)
    expect(
      gate(
        spec('plan'),
        ctxFor(spec('plan'), {
          op: 'asset_get',
          args: { ref: { source: 'current_file' }, dry_run: true },
        }),
      ),
    ).toBeNull()
    expect(calls).toHaveLength(2)
    expect(calls[1].opts.readOnly).toBe(true)
    expect(
      gate(
        spec('plan'),
        ctxFor(spec('plan'), {
          op: 'asset_list',
          args: { source: 'current_file', dry_run: false },
        }),
      ),
    ).toBeNull()
    expect(calls).toHaveLength(3)
    expect(calls[2].opts.readOnly).toBe(true)
    expect(
      gate(
        spec('plan'),
        ctxFor(spec('plan'), {
          op: 'asset_save',
          args: {},
          write_scope: 'exclusive',
        }),
      ),
    ).toBeNull()
    expect(calls).toHaveLength(4)
    expect(calls[3].opts.readOnly).toBe(false)
  })

  it('returns session_required when the Gateway has caller identity but no asset read session', async () => {
    const state = createHttpState()
    const seen: Array<{ payload: Record<string, unknown>; opts: { readOnly?: boolean } }> = []
    const leaseStore = {
      gate: (
        _caller: unknown,
        _sessions: unknown,
        payload: Record<string, unknown>,
        opts: { readOnly?: boolean },
      ) => {
        seen.push({ payload, opts })
        return {
          ok: false,
          error: 'session_required',
          code: 'session_required',
          hint: 'attach a GUI session',
        }
      },
    } as unknown as LeaseStore
    const table: RouteTableEntry[] = ROUTE_SPECS.map((specRow) => ({
      spec: specRow,
      fn: vi.fn((ctx: RequestContext) =>
        ctx.raw(200, { 'content-type': 'application/json' }, '{"ok":true}'),
      ) as never,
    }))
    const server = http.createServer(
      createRouter({
        HOST: '127.0.0.1',
        PORT: 0,
        table,
        state,
        gate: createRouteGate({ leases: leaseStore, sessions: {} as never }),
      }),
    )
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const res = await fetch('http://127.0.0.1:' + String(port) + '/plan', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-dsh-host-id': 'host-a',
        'x-dsh-session-id': 'dsh-1',
        'x-dsh-agent-id': 'agent-main',
        'x-dsh-agent-role': 'main',
      },
      body: JSON.stringify({
        op: 'asset_list',
        args: { source: 'current_file', dry_run: true },
      }),
    })
    expect(res.status).toBe(409)
    const json = (await res.json()) as { ok?: boolean; code?: string; error?: string }
    expect(json.ok).toBe(false)
    expect(json.code || json.error).toMatch(/^session_required$/)
    expect(seen).toHaveLength(1)
    expect(seen[0].opts.readOnly).toBe(true)
    expect(seen[0].payload.op).toBe('asset_list')
  })

  it('keeps the legacy no-caller path and isolates concurrent callers', async () => {
    const seen: Array<string | null> = []
    const state = createHttpState()
    const table: RouteTableEntry[] = ROUTE_SPECS.map((specRow) => ({
      spec: specRow,
      fn: async (ctx) => {
        seen.push(ctx.caller?.agentId ?? null)
        await new Promise((resolve) => setTimeout(resolve, 5))
        ctx.raw(200, { 'content-type': 'application/json' }, '{"ok":true}')
      },
    }))
    const server = http.createServer(
      createRouter({
        HOST: '127.0.0.1',
        PORT: 0,
        table,
        state,
        gate: (specRow, ctx) =>
          specRow.id === 'act' && !ctx.caller && ctx.payload.holder !== 'legacy'
            ? { ok: false, error: 'session_unavailable' }
            : null,
      }),
    )
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const headers = (agent: string) => ({
      'x-dsh-host-id': 'h',
      'x-dsh-session-id': 's',
      'x-dsh-agent-id': agent,
      'x-dsh-agent-role': 'main',
    })
    await fetch('http://127.0.0.1:' + String(port) + '/act', {
      method: 'POST',
      body: '{"holder":"legacy"}',
    })
    expect(seen).toEqual([null])
    seen.length = 0
    await Promise.all([
      fetch('http://127.0.0.1:' + String(port) + '/act', {
        method: 'POST',
        headers: headers('agent-a'),
        body: '{}',
      }),
      fetch('http://127.0.0.1:' + String(port) + '/act', {
        method: 'POST',
        headers: headers('agent-b'),
        body: '{}',
      }),
    ])
    expect(seen.sort()).toEqual(['agent-a', 'agent-b'])
  })

  it('answers 405 for a known path with the wrong method and 404 otherwise', async () => {
    const { url } = await serve(() => null)
    expect((await fetch(url + '/health', { method: 'POST' })).status).toBe(405)
    expect((await fetch(url + '/nope')).status).toBe(404)
  })
})
