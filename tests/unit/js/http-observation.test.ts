import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createRouter } from '../../../runtime/http/router.js'
import { createHttpState } from '../../../runtime/http/state.js'
import { createObservationRegistry } from '../../../runtime/http/observation.js'
import { getObservationContext } from '#shared/observability/context.js'
import { createApp } from '../../../runtime/app.js'
import type { RouteTableEntry } from '../../../runtime/http/route-handlers.js'
import type { RouteSpec } from '../../../runtime/http/routes.generated.js'
import type { RequestContext } from '../../../runtime/http/context.js'
import type { EventLogger } from '#shared/observability/types.js'
import type { FinalHttpObservation } from '../../../runtime/http/observation.js'

const servers: http.Server[] = []
afterEach(() => {
  while (servers.length) servers.pop()?.close()
})

interface CapturedEvent {
  level: string
  event: string
  fields: Record<string, unknown>
}

function fakeEvents(): { logger: EventLogger; events: CapturedEvent[] } {
  const events: CapturedEvent[] = []
  const logger = {
    debug: (event: string, fields: Record<string, unknown> = {}) =>
      events.push({ level: 'debug', event, fields }),
    info: (event: string, fields: Record<string, unknown> = {}) =>
      events.push({ level: 'info', event, fields }),
    warn: (event: string, fields: Record<string, unknown> = {}) =>
      events.push({ level: 'warn', event, fields }),
    error: (event: string, fields: Record<string, unknown> = {}) =>
      events.push({ level: 'error', event, fields }),
    child: () => logger,
    whenReady: async () => true,
    flush: async () => true,
    close: async () => {},
    status: () => ({
      service: 'test',
      ready: true,
      degraded: false,
      dir: null,
      file: null,
      level: 'info' as const,
      maxBytes: 10485760,
      keep: 5,
      lastError: null,
    }),
  } as unknown as EventLogger
  return { logger, events }
}

function spec(id: string, method: RouteSpec['method'], path: string): RouteSpec {
  return { id, handler: 'test', gate: 'none', method, exact: path }
}

interface RouterOptions {
  events?: EventLogger
  observations?: ReturnType<typeof createObservationRegistry>
  onFinalize?: (obs: FinalHttpObservation) => void
}

async function startRouter(
  entries: Array<{ spec: RouteSpec; fn: (ctx: RequestContext) => unknown }>,
  options: RouterOptions = {},
): Promise<{ url: string; close: () => Promise<void> }> {
  const table: RouteTableEntry[] = entries.map((e) => ({ spec: e.spec, fn: e.fn as never }))
  const server = http.createServer(
    createRouter({
      HOST: '127.0.0.1',
      PORT: 0,
      table,
      state: createHttpState(),
      gate: () => null,
      ...options,
    }),
  )
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    url: 'http://127.0.0.1:' + String(port),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}

describe('Gateway HTTP observation', () => {
  it('echoes a legal x-request-id and replaces an invalid one', async () => {
    const { logger, events } = fakeEvents()
    const { url } = await startRouter(
      [
        {
          spec: spec('test.echo', 'GET', '/echo'),
          fn: (ctx) => ctx.json(200, { ok: true, requestId: ctx.requestId }),
        },
      ],
      { events: logger },
    )
    const legal = await fetch(url + '/echo', { headers: { 'x-request-id': 'req-client-42' } })
    expect(legal.headers.get('x-request-id')).toBe('req-client-42')
    expect(await legal.json()).toEqual({ ok: true, requestId: 'req-client-42' })
    const bad = await fetch(url + '/echo', { headers: { 'x-request-id': 'bad id !' } })
    const badId = bad.headers.get('x-request-id')
    expect(badId).toMatch(/^req-[0-9a-f-]+$/)
    expect((await bad.json()).requestId).toBe(badId)
    expect(events.filter((e) => e.event === 'http_request_completed')).toHaveLength(2)
    expect(events.find((e) => e.event === 'http_request_completed')?.fields.requestId).toBe(
      'req-client-42',
    )
  })

  it('emits canonical framework failures with requestId evidence', async () => {
    const { logger, events } = fakeEvents()
    const { url } = await startRouter(
      [
        {
          spec: spec('test.echo', 'POST', '/echo'),
          fn: (ctx) => ctx.json(200, { ok: true }),
        },
        {
          spec: spec('test.get', 'GET', '/only-get'),
          fn: (ctx) => ctx.json(200, { ok: true }),
        },
      ],
      { events: logger },
    )
    const notFound = await fetch(url + '/nope', { headers: { 'x-request-id': 'req-nf' } })
    expect(notFound.status).toBe(404)
    const nf = await notFound.json()
    expect(nf).toMatchObject({
      ok: false,
      code: 'not_found',
      root_cause: 'not found',
      fallback: { kind: 'unavailable', summary: expect.any(String) },
      evidence: { requestId: 'req-nf' },
    })
    expect(typeof nf.fix).toBe('string')
    expect(JSON.stringify(nf)).not.toContain('stack')

    const method = await fetch(url + '/only-get', { method: 'POST', body: '{}' })
    expect(method.status).toBe(405)
    expect(await method.json()).toMatchObject({
      ok: false,
      code: 'method_not_allowed',
      root_cause: 'method not allowed',
      fallback: { kind: 'unavailable' },
    })

    const invalid = await fetch(url + '/echo', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'req-bad-json' },
      body: '{bad json',
    })
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({
      ok: false,
      code: 'invalid_params',
      error: 'invalid_json',
      root_cause: expect.any(String),
      fix: expect.any(String),
      fallback: { kind: 'unavailable' },
      evidence: { requestId: 'req-bad-json' },
    })

    const tooLarge = await fetch(url + '/echo', { method: 'POST', body: 'x'.repeat((4 << 20) + 1) })
    expect(tooLarge.status).toBe(413)
    expect(await tooLarge.json()).toMatchObject({
      ok: false,
      code: 'body_too_large',
      root_cause: 'payload too large',
      fallback: { kind: 'unavailable' },
    })
    const completed = events.filter((e) => e.event === 'http_request_completed')
    expect(completed).toHaveLength(4)
    for (const row of completed) {
      expect(row.fields.outcome).toBe('http_error')
      expect(row.fields.errorCode).toBeTruthy()
      expect(row.fields.status).toBeGreaterThanOrEqual(400)
    }
    expect(events.some((e) => e.event === 'http_invalid_json')).toBe(true)
  })

  it('logs unhandled exceptions without leaking stack and never writes twice', async () => {
    const { logger, events } = fakeEvents()
    const { url } = await startRouter(
      [
        {
          spec: spec('test.boom', 'GET', '/boom'),
          fn: () => {
            throw new Error('boom handler')
          },
        },
        {
          spec: spec('test.late', 'GET', '/late'),
          fn: (ctx) => {
            ctx.json(200, { ok: true })
            throw new Error('late boom')
          },
        },
      ],
      { events: logger },
    )
    const res = await fetch(url + '/boom', { headers: { 'x-request-id': 'req-boom' } })
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body).toMatchObject({
      ok: false,
      code: 'internal_error',
      error: expect.stringContaining('boom handler'),
      root_cause: expect.stringContaining('boom handler'),
      fix: expect.any(String),
      fallback: { kind: 'unavailable' },
      evidence: { requestId: 'req-boom' },
    })
    expect(JSON.stringify(body)).not.toMatch(/stack|\.ts:\d+|at /)
    const unhandled = events.find((e) => e.event === 'http_unhandled_error')
    expect(unhandled?.fields).toMatchObject({ requestId: 'req-boom', route: 'test.boom' })
    expect(typeof unhandled?.fields.stack).toBe('string')

    const late = await fetch(url + '/late')
    expect(late.status).toBe(200)
    expect(await late.json()).toEqual({ ok: true })
    await new Promise((r) => setTimeout(r, 20))
    const lateCompleted = events.filter(
      (e) => e.event === 'http_request_completed' && e.fields.route === 'test.late',
    )
    expect(lateCompleted).toHaveLength(1)
    expect(
      events.some((e) => e.event === 'http_unhandled_error' && e.fields.route === 'test.late'),
    ).toBe(true)
  })

  it('classifies stream failures and stream business errors while keeping HTTP 200', async () => {
    const { logger, events } = fakeEvents()
    const { url } = await startRouter(
      [
        {
          spec: spec('test.streamFail', 'POST', '/stream-fail'),
          fn: (ctx) =>
            ctx.stream(async () => {
              throw new Error('producer boom')
            }),
        },
        {
          spec: spec('test.streamBiz', 'POST', '/stream-biz'),
          fn: (ctx) => ctx.stream(async () => ({ ok: false, code: 'some_business', error: 'no' })),
        },
      ],
      { events: logger },
    )
    const failRes = await fetch(url + '/stream-fail', {
      method: 'POST',
      headers: { 'x-request-id': 'req-stream' },
      body: '{}',
    })
    expect(failRes.status).toBe(200)
    const failLines = (await failRes.text()).trim().split('\n')
    const terminal = JSON.parse(failLines[failLines.length - 1])
    expect(terminal).toMatchObject({
      ok: false,
      code: expect.any(String),
      root_cause: expect.stringContaining('producer boom'),
      fix: expect.any(String),
      fallback: { kind: 'unavailable' },
      evidence: { requestId: 'req-stream' },
    })
    expect(terminal.code).not.toBe('stream_failed')
    expect(JSON.stringify(terminal)).not.toContain('stack')
    expect(events.some((e) => e.event === 'http_stream_failed')).toBe(true)
    const failDone = events.find(
      (e) => e.event === 'http_request_completed' && e.fields.route === 'test.streamFail',
    )
    expect(failDone?.fields).toMatchObject({ outcome: 'stream_failed', status: 200 })

    const bizRes = await fetch(url + '/stream-biz', { method: 'POST', body: '{}' })
    const bizLines = (await bizRes.text()).trim().split('\n')
    expect(JSON.parse(bizLines[bizLines.length - 1])).toMatchObject({
      ok: false,
      code: 'some_business',
    })
    const bizDone = events.find(
      (e) => e.event === 'http_request_completed' && e.fields.route === 'test.streamBiz',
    )
    expect(bizDone?.fields).toMatchObject({ outcome: 'business_error', status: 200 })
  })

  it('finalizes aborted requests once, records metrics once, and removes in-flight entries', async () => {
    const { logger, events } = fakeEvents()
    const observations = createObservationRegistry()
    const finalized: FinalHttpObservation[] = []
    let started!: () => void
    const entered = new Promise<void>((resolve) => {
      started = resolve
    })
    const { url } = await startRouter(
      [
        {
          spec: spec('test.slow', 'GET', '/slow'),
          fn: () => {
            started()
            return new Promise(() => {})
          },
        },
      ],
      {
        events: logger,
        observations,
        onFinalize: (obs) => finalized.push(obs),
      },
    )
    await new Promise<void>((resolve, reject) => {
      const req = http.request(url + '/slow', { headers: { 'x-request-id': 'req-abort' } }, () =>
        reject(new Error('unexpected response')),
      )
      req.on('error', () => resolve())
      req.end()
      void entered.then(() => {
        expect(observations.snapshot()).toEqual([
          expect.objectContaining({ requestId: 'req-abort', method: 'GET', route: 'test.slow' }),
        ])
        req.destroy()
        setTimeout(resolve, 10)
      })
    })
    await new Promise((r) => setTimeout(r, 80))
    expect(observations.snapshot()).toEqual([])
    expect(finalized).toHaveLength(1)
    expect(finalized[0]).toMatchObject({ outcome: 'aborted', status: null })
    const done = events.filter(
      (e) => e.event === 'http_request_completed' && e.fields.requestId === 'req-abort',
    )
    expect(done).toHaveLength(1)
    expect(done[0].fields.outcome).toBe('aborted')
    expect(events.some((e) => e.event === 'http_aborted')).toBe(true)
  })

  it('propagates requestId and caller ids through async ALS isolation', async () => {
    const { logger, events } = fakeEvents()
    const { url } = await startRouter(
      [
        {
          spec: spec('test.work', 'POST', '/work'),
          fn: async (ctx) => {
            await new Promise((r) => setTimeout(r, ctx.payload.delay === true ? 20 : 5))
            const snap = getObservationContext()
            ctx.json(200, {
              ok: true,
              requestId: snap?.requestId,
              sessionId: snap?.sessionId,
              callId: snap?.callId,
            })
          },
        },
      ],
      { events: logger },
    )
    const send = (agent: string, session: string, call: string, delay: boolean) =>
      fetch(url + '/work', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-request-id': 'req-' + call,
          'x-dsh-host-id': 'host-1',
          'x-dsh-session-id': session,
          'x-dsh-agent-id': agent,
          'x-dsh-agent-role': 'main',
          'x-dsh-call-id': call,
          'x-dsh-turn-id': 'turn-' + call,
        },
        body: JSON.stringify({ delay }),
      })
    const [slow, fast] = await Promise.all([
      send('agent-a', 'sess-a', 'call-a', true).then((r) => r.json()),
      send('agent-b', 'sess-b', 'call-b', false).then((r) => r.json()),
    ])
    expect(slow).toMatchObject({ requestId: 'req-call-a', sessionId: 'sess-a', callId: 'call-a' })
    expect(fast).toMatchObject({ requestId: 'req-call-b', sessionId: 'sess-b', callId: 'call-b' })
    const done = events.filter((e) => e.event === 'http_request_completed')
    const a = done.find((e) => e.fields.requestId === 'req-call-a')?.fields
    const b = done.find((e) => e.fields.requestId === 'req-call-b')?.fields
    expect(a).toMatchObject({
      sessionId: 'sess-a',
      agentId: 'agent-a',
      callId: 'call-a',
      turnId: 'turn-call-a',
      outcome: 'success',
    })
    expect(b).toMatchObject({
      sessionId: 'sess-b',
      agentId: 'agent-b',
      callId: 'call-b',
      turnId: 'turn-call-b',
      outcome: 'success',
    })
  })

  it('classifies HTTP 200 ok:false as business_error and keeps errorCode machine-stable', async () => {
    const { logger, events } = fakeEvents()
    const { url } = await startRouter(
      [
        {
          spec: spec('test.biz', 'GET', '/biz'),
          fn: (ctx) => ctx.json(200, { ok: false, code: 'business_code', error: 'no' }),
        },
        {
          spec: spec('test.legacy', 'GET', '/legacy'),
          fn: (ctx) =>
            ctx.json(200, {
              ok: false,
              error:
                'RuntimeError: OBS_LEGACY_FAILURE\nTraceback (most recent call last): private frame',
            }),
        },
      ],
      { events: logger },
    )
    const res = await fetch(url + '/biz', { headers: { 'x-request-id': 'req-biz-code' } })
    expect(res.status).toBe(200)
    const canonical = events.find(
      (e) => e.event === 'http_request_completed' && e.fields.requestId === 'req-biz-code',
    )
    expect(canonical?.fields).toMatchObject({
      outcome: 'business_error',
      status: 200,
      errorCode: 'business_code',
    })

    const legacyRes = await fetch(url + '/legacy', {
      headers: { 'x-request-id': 'req-legacy-error' },
    })
    expect(legacyRes.status).toBe(200)
    const legacy = events.find(
      (e) => e.event === 'http_request_completed' && e.fields.requestId === 'req-legacy-error',
    )
    expect(legacy?.fields).toMatchObject({ outcome: 'business_error', status: 200 })
    expect(legacy?.fields.errorCode).toBeUndefined()
    expect(JSON.stringify(legacy)).not.toContain('OBS_LEGACY_FAILURE')
    expect(JSON.stringify(legacy)).not.toContain('Traceback')
  })
  it('keeps legacy AppDeps logger callback and avoids dual-write with events', async () => {
    const runtimeEnv = {
      config: { leaseTtlMs: 60000, gatewayPort: 0, blenderExe: '' },
      paths: { toBlenderPath: (p: string) => p },
    }
    const baseDeps = {
      runtimeEnv,
      engine: {},
      jobQueue: {},
      addonGateway: { gatewayId: 'test-gateway' },
      addonClient: {},
      port: 0,
      host: '127.0.0.1',
      homeLayout: { ok: false, error: { code: 'home_unwritable', path: '', reason: '', fix: '' } },
      clock: () => 1,
    }
    const legacyLines: string[] = []
    const appLegacy = createApp({
      ...baseDeps,
      logger: (line: string) => legacyLines.push(line),
    } as never)
    await new Promise<void>((resolve) => appLegacy.server.listen(0, '127.0.0.1', resolve))
    const legacyPort = (appLegacy.server.address() as AddressInfo).port
    await fetch('http://127.0.0.1:' + String(legacyPort) + '/nope')
    await new Promise((r) => setTimeout(r, 20))
    await new Promise<void>((resolve) => appLegacy.server.close(() => resolve()))
    expect(legacyLines.length).toBeGreaterThan(0)
    expect(legacyLines.join('\n')).toContain('http_request_completed')

    const { logger, events } = fakeEvents()
    const legacySpy: string[] = []
    const appEvents = createApp({
      ...baseDeps,
      events: logger,
      logger: (line: string) => legacySpy.push(line),
    } as never)
    await new Promise<void>((resolve) => appEvents.server.listen(0, '127.0.0.1', resolve))
    const eventsPort = (appEvents.server.address() as AddressInfo).port
    await fetch('http://127.0.0.1:' + String(eventsPort) + '/nope')
    await new Promise((r) => setTimeout(r, 20))
    await new Promise<void>((resolve) => appEvents.server.close(() => resolve()))
    expect(events.some((e) => e.event === 'http_request_completed')).toBe(true)
    expect(legacySpy).toHaveLength(0)
  })
})
