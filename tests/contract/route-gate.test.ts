import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ROUTE_SPECS } from '../../runtime/http/routes.generated.js'
import { createSpecRouter } from '../../runtime/http/spec-router.js'
import { createHttpState } from '../../runtime/http/state.js'
import type { RouteTableEntry } from '../../runtime/http/route-handlers.js'
import type { RouteSpec } from '../../runtime/http/routes.generated.js'

const servers: http.Server[] = []

afterEach(() => {
  while (servers.length) servers.pop()?.close()
})

async function serve(
  gate: (spec: RouteSpec) => Record<string, unknown> | null,
  handler = vi.fn((_req, res: http.ServerResponse) => res.end('{"ok":true}')),
): Promise<{ url: string; state: ReturnType<typeof createHttpState>; handler: typeof handler }> {
  const state = createHttpState()
  const table: RouteTableEntry[] = ROUTE_SPECS.map((spec) => ({
    spec,
    fn: handler as never,
  }))
  const server = http.createServer(
    createSpecRouter({
      HOST: '127.0.0.1',
      PORT: 0,
      table,
      state,
      gate: (spec) => gate(spec),
    }),
  )
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return { url: 'http://127.0.0.1:' + String(port), state, handler }
}

describe('generated route gates', () => {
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

  it('answers 405 for a known path with the wrong method and 404 otherwise', async () => {
    const { url } = await serve(() => null)
    expect((await fetch(url + '/health', { method: 'POST' })).status).toBe(405)
    expect((await fetch(url + '/nope')).status).toBe(404)
  })
})
