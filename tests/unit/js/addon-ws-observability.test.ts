import http from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { createRuntimeEnv } from '../../../runtime/app-context.js'
import { AddonGateway, GatewayChannelError } from '../../../runtime/transport/addon-ws.js'
import { AddonRequestBroker } from '../../../runtime/transport/addon-requests.js'
import { runWithObservationContext } from '../../../shared/observability/context.js'
import type { EventLogger } from '../../../shared/observability/types.js'

function fakeLogger(): {
  logger: EventLogger
  events: Array<{ level: string; event: string; fields: Record<string, unknown> }>
} {
  const events: Array<{ level: string; event: string; fields: Record<string, unknown> }> = []
  const make = (): EventLogger => ({
    debug: (event, fields) => events.push({ level: 'debug', event, fields: fields || {} }),
    info: (event, fields) => events.push({ level: 'info', event, fields: fields || {} }),
    warn: (event, fields) => events.push({ level: 'warn', event, fields: fields || {} }),
    error: (event, fields) => events.push({ level: 'error', event, fields: fields || {} }),
    child: () => make(),
    whenReady: async () => true,
    flush: async () => true,
    close: async () => {},
    status: () => ({
      service: 'gateway',
      level: 'debug',
      ready: true,
      degraded: false,
      dir: null,
      file: null,
      maxBytes: 1024,
      keep: 1,
      lastError: null,
    }),
  })
  return { logger: make(), events }
}

function settingsAck(settings: any): any {
  const runtime = settings?.runtime || {}
  return {
    applied: ['runtime'],
    pending: [],
    ignored: [],
    failed: [],
    blocked: [],
    runtime: {
      root: String(runtime.root || ''),
      form: String(runtime.form || 'posix'),
      manifest_mismatch: [],
      manifest_ms: 1,
      import_ms: 1,
    },
    loaded_versions: runtime.versions || {},
  }
}

async function startGateway(
  opts: { logger?: EventLogger; onEvent?: (e: Record<string, unknown>) => void } = {},
) {
  const gateway = new AddonGateway({
    runtime: createRuntimeEnv(),
    ...(opts.logger ? { events: opts.logger } : {}),
    ...(opts.onEvent ? { onEvent: opts.onEvent } : {}),
  })
  const server = http.createServer((_req, res) => res.end('ok'))
  gateway.attach(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  return {
    gateway,
    port,
    async close() {
      gateway.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

function openAddon(
  port: number,
  opts: {
    instanceId?: string
    protocol?: number
    behavior?: (msg: any, ws: WebSocket) => void
    autoHandshake?: boolean
  } = {},
) {
  const ws = new WebSocket('ws://127.0.0.1:' + String(port) + '/addon')
  const messages: any[] = []
  const waiters: Array<() => void> = []
  const notify = () => {
    for (const w of waiters.splice(0)) w()
  }
  ws.addEventListener('open', () => {
    if (opts.autoHandshake !== false) {
      ws.send(
        JSON.stringify({
          type: 'handshake',
          instanceId: opts.instanceId || 'inst-1',
          kind: 'user-gui',
          version: '2.2.0',
          protocol: opts.protocol ?? 13,
          project: '',
          capabilities: ['viewport.capture'],
        }),
      )
    }
  })
  ws.addEventListener('message', (ev) => {
    let msg: any
    try {
      msg = JSON.parse(String(ev.data))
    } catch {
      return
    }
    messages.push(msg)
    if (msg.type === 'handshake_ok' && opts.autoHandshake !== false) {
      ws.send(JSON.stringify({ type: 'settings_ack', settings: settingsAck(msg.settings) }))
    }
    opts.behavior?.(msg, ws)
    notify()
  })
  return {
    ws,
    messages,
    async waitFor(pred: (msgs: any[]) => boolean, timeoutMs = 3000): Promise<any[]> {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (pred(messages)) return messages
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 25)
          waiters.push(() => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
      throw new Error('timeout waiting for addon message: ' + JSON.stringify(messages))
    },
    close() {
      try {
        ws.close()
      } catch {
        /* ignore */
      }
    },
  }
}

async function waitUntil(pred: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pred()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('timeout waiting for condition')
}

const closers: Array<() => Promise<void>> = []
afterEach(async () => {
  while (closers.length) {
    const close = closers.pop()!
    try {
      await close()
    } catch {
      /* ignore */
    }
  }
})

describe('AddonRequestBroker structured pending failures', () => {
  it('timeout/write-fail/disconnect/close retain both IDs, instanceId and structured fields without leaking', async () => {
    const events: Array<Record<string, unknown>> = []
    const conn = { instanceId: 'broker-inst' }
    let write: (body: string) => void = () => {}
    const broker = new AddonRequestBroker<typeof conn>({
      resolve: () => ({ instance: { instanceId: 'broker-inst' }, connection: conn }),
      write: (_c, body) => write(body),
      clock: () => 1000,
      onEvent: (e) => events.push(e),
    })
    const pending = broker.send('slow', {}, 15, {}, { requestId: 'ctx-1' })
    await expect(pending).rejects.toMatchObject({
      name: 'GatewayChannelError',
      code: 'addon_timeout',
      stage: 'addon',
      retryable: true,
      instanceId: 'broker-inst',
      requestId: 'ctx-1',
    })
    const timeoutErr = (await pending.catch((e) => e)) as any
    expect(timeoutErr.addonRequestId).toMatch(/^req-/)
    expect(timeoutErr.fix).toBeTruthy()
    expect(timeoutErr.evidence).toMatchObject({
      type: 'slow',
      addonRequestId: timeoutErr.addonRequestId,
    })
    expect(broker.pendingCount).toBe(0)

    write = () => {
      throw new Error('socket write failed')
    }
    const writeErr = (await broker
      .send('write', {}, 100, {}, { requestId: 'ctx-2' })
      .catch((e) => e)) as any
    expect(writeErr).toMatchObject({
      code: 'addon_write_failed',
      stage: 'transport',
      retryable: true,
      instanceId: 'broker-inst',
      requestId: 'ctx-2',
    })
    expect(writeErr.addonRequestId).toMatch(/^req-/)
    expect(writeErr.fix).toBeTruthy()
    expect(broker.pendingCount).toBe(0)

    write = () => {}
    const p1 = broker.send('disconnect', {}, 500, {}, { requestId: 'ctx-3' })
    const p2 = broker.send('disconnect2', {}, 500, {}, { requestId: 'ctx-4' })
    expect(broker.failForInstance('broker-inst', 'addon 连接已断开：broker-inst')).toBe(2)
    for (const p of [p1, p2]) {
      const err = (await p.catch((e) => e)) as any
      expect(err).toMatchObject({
        code: 'instance_disconnected',
        stage: 'transport',
        retryable: true,
        instanceId: 'broker-inst',
      })
      expect(err.requestId).toMatch(/^ctx-/)
      expect(err.addonRequestId).toMatch(/^req-/)
    }
    expect(broker.pendingCount).toBe(0)
    expect(
      events.some((e) => e.type === 'addon_request_failed' && e.code === 'instance_disconnected'),
    ).toBe(true)

    const p3 = broker.send('close', {}, 500, {}, { requestId: 'ctx-5' })
    broker.close()
    const closedErr = (await p3.catch((e) => e)) as any
    expect(closedErr).toMatchObject({
      code: 'gateway_closed',
      stage: 'transport',
      instanceId: 'broker-inst',
      requestId: 'ctx-5',
    })
    expect(closedErr.addonRequestId).toMatch(/^req-/)
    expect(broker.pendingCount).toBe(0)
  })
})

describe('AddonGateway public structured observability', () => {
  it('keeps two-level IDs on timeout and structured failure responses and rejects invalid response quickly', async () => {
    const started = await startGateway()
    closers.push(started.close)
    const addon = openAddon(started.port, {
      instanceId: 'inst-a',
      behavior: (msg, ws) => {
        if (msg.type === 'fail_struct') {
          ws.send(
            JSON.stringify({
              requestId: msg.requestId,
              ok: false,
              status: 'error',
              stage: 'bpy',
              code: 'bpy_failed',
              message: 'bpy structured failure',
              root_cause: 'root cause text',
              fix: 'fix it',
              retryable: false,
              evidence: { hint: 'keep-me' },
            }),
          )
        }
        if (msg.type === 'bad_shape') {
          ws.send(JSON.stringify({ requestId: msg.requestId, whatever: true }))
        }
        if (msg.type === 'empty') {
          ws.send(JSON.stringify({}))
        }
      },
    })
    closers.push(async () => addon.close())
    await waitUntil(() => started.gateway.list().some((x) => x.instanceId === 'inst-a' && x.ready))

    const timeoutErr = (await runWithObservationContext({ requestId: 'ctx-timeout' }, () =>
      started.gateway.send('slow', {}, 15),
    ).catch((e) => e)) as any
    expect(timeoutErr).toBeInstanceOf(GatewayChannelError)
    expect(timeoutErr).toMatchObject({
      code: 'addon_timeout',
      stage: 'addon',
      instanceId: 'inst-a',
      requestId: 'ctx-timeout',
      retryable: true,
    })
    expect(timeoutErr.addonRequestId).toMatch(/^req-/)
    expect(timeoutErr.fix).toBeTruthy()
    expect(timeoutErr.evidence).toMatchObject({ type: 'slow' })

    const failure = (await runWithObservationContext({ requestId: 'ctx-fail' }, () =>
      started.gateway.send('fail_struct', {}, 500),
    ).catch((e) => e)) as any
    expect(failure).toMatchObject({
      code: 'bpy_failed',
      stage: 'bpy',
      instanceId: 'inst-a',
      requestId: 'ctx-fail',
      retryable: false,
      fix: 'fix it',
      rootCause: 'root cause text',
      root_cause: 'root cause text',
    })
    expect(failure.evidence).toEqual({ hint: 'keep-me' })
    expect(failure.addonRequestId).toMatch(/^req-/)

    const badShape = (await runWithObservationContext({ requestId: 'ctx-bad' }, () =>
      started.gateway.send('bad_shape', {}, 200),
    ).catch((e) => e)) as any
    expect(badShape).toMatchObject({
      code: 'invalid_response',
      stage: 'transport',
      requestId: 'ctx-bad',
      instanceId: 'inst-a',
      retryable: true,
    })
    expect(badShape.addonRequestId).toMatch(/^req-/)

    const empty = (await runWithObservationContext({ requestId: 'ctx-empty' }, () =>
      started.gateway.send('empty', {}, 200),
    ).catch((e) => e)) as any
    expect(empty).toMatchObject({
      code: 'invalid_response',
      stage: 'transport',
      requestId: 'ctx-empty',
      instanceId: 'inst-a',
    })
    expect(empty.message).not.toBe('addon error')
    expect(empty.message).toContain('empty')
    expect(empty.addonRequestId).toBeTruthy()
  })

  async function openEarlyAddon(gatewayPort: number, instanceId: string) {
    const addon = openAddon(gatewayPort, { autoHandshake: false, instanceId })
    closers.push(async () => addon.close())
    await waitUntil(() => addon.ws.readyState === 1)
    addon.ws.send(
      JSON.stringify({
        type: 'handshake',
        instanceId,
        kind: 'user-gui',
        version: '2.2.0',
        protocol: 13,
        project: '',
        capabilities: ['viewport.capture'],
      }),
    )
    const messages = await addon.waitFor((msgs) => msgs.some((m) => m.type === 'handshake_ok'))
    const hs = messages.find((m) => m.type === 'handshake_ok')
    return { addon, handshakeOk: hs }
  }

  function logStateEvent(instanceId: string, overrides: Record<string, unknown> = {}) {
    const payload = {
      logDir: 'C:\\logs\\addon',
      logPath: 'C:\\logs\\addon\\' + instanceId + '\\addon-4242.log',
      pid: 4242,
      level: 'info',
      maxBytes: 5000000,
      keep: 3,
      degraded: false,
      lastError: null,
      instanceId,
      ...overrides,
    }
    return { frame: { type: 'event', name: 'log_state', payload }, payload }
  }

  it('retains log_state received before settings_ack and replaces it on later updates', async () => {
    const started = await startGateway()
    closers.push(started.close)
    const { addon, handshakeOk } = await openEarlyAddon(started.port, 'inst-early')
    const initial = logStateEvent('inst-early')
    addon.ws.send(JSON.stringify(initial.frame))
    addon.ws.send(
      JSON.stringify({ type: 'settings_ack', settings: settingsAck(handshakeOk.settings) }),
    )
    await waitUntil(() =>
      started.gateway.list().some((x) => x.instanceId === 'inst-early' && x.ready),
    )
    expect(started.gateway.list().find((x) => x.instanceId === 'inst-early')?.logState).toEqual(
      initial.payload,
    )

    const updated = logStateEvent('inst-early', {
      logPath: 'C:\\logs\\addon\\inst-early\\addon-4242.log.1',
      level: 'debug',
      degraded: true,
      lastError: 'disk full',
    })
    addon.ws.send(JSON.stringify(updated.frame))
    await waitUntil(
      () =>
        started.gateway.list().find((x) => x.instanceId === 'inst-early')?.logState?.level ===
        'debug',
    )
    expect(started.gateway.list().find((x) => x.instanceId === 'inst-early')?.logState).toEqual(
      updated.payload,
    )
  })

  it('exposes a degraded log_state received before registration and logs addon_log_degraded once', async () => {
    const { logger, events: logEvents } = fakeLogger()
    const onEvents: Array<Record<string, unknown>> = []
    const started = await startGateway({ logger, onEvent: (e) => onEvents.push(e) })
    closers.push(started.close)
    const { addon, handshakeOk } = await openEarlyAddon(started.port, 'inst-degraded')
    const degraded = logStateEvent('inst-degraded', { degraded: true, lastError: 'disk full' })
    addon.ws.send(JSON.stringify(degraded.frame))
    addon.ws.send(
      JSON.stringify({ type: 'settings_ack', settings: settingsAck(handshakeOk.settings) }),
    )
    await waitUntil(() =>
      started.gateway.list().some((x) => x.instanceId === 'inst-degraded' && x.ready),
    )
    expect(started.gateway.list().find((x) => x.instanceId === 'inst-degraded')?.logState).toEqual(
      degraded.payload,
    )
    expect(logEvents.filter((e) => e.event === 'addon_log_degraded')).toHaveLength(1)
    expect(onEvents.filter((e) => e.type === 'addon_log_degraded')).toHaveLength(1)
  })

  it('keeps log_state on reconnect when a stale view exists for the same instance', async () => {
    const started = await startGateway()
    closers.push(started.close)
    const first = await openEarlyAddon(started.port, 'inst-reconnect')
    const initial = logStateEvent('inst-reconnect', {
      logPath: 'C:\\logs\\addon\\inst-reconnect\\addon-100.log',
      pid: 100,
    })
    first.addon.ws.send(JSON.stringify(initial.frame))
    first.addon.ws.send(
      JSON.stringify({ type: 'settings_ack', settings: settingsAck(first.handshakeOk.settings) }),
    )
    await waitUntil(() =>
      started.gateway.list().some((x) => x.instanceId === 'inst-reconnect' && x.ready),
    )
    const firstView = started.gateway.list().find((x) => x.instanceId === 'inst-reconnect')!
    expect(firstView.logState).toEqual(initial.payload)
    const firstEpoch = firstView.epoch
    first.addon.close()
    await waitUntil(
      () => started.gateway.list().find((x) => x.instanceId === 'inst-reconnect')?.ready === false,
    )
    await new Promise((resolve) => setTimeout(resolve, 60))

    const second = await openEarlyAddon(started.port, 'inst-reconnect')
    const next = logStateEvent('inst-reconnect', {
      logPath: 'C:\\logs\\addon\\inst-reconnect\\addon-200.log',
      pid: 200,
      level: 'debug',
    })
    second.addon.ws.send(JSON.stringify(next.frame))
    second.addon.ws.send(
      JSON.stringify({ type: 'settings_ack', settings: settingsAck(second.handshakeOk.settings) }),
    )
    await waitUntil(() => {
      const view = started.gateway.list().find((x) => x.instanceId === 'inst-reconnect')
      return view?.ready === true && view.epoch > firstEpoch
    })
    const current = started.gateway.list().find((x) => x.instanceId === 'inst-reconnect')!
    expect(current.logState).toEqual(next.payload)
  })
  it('does not leak pending log_state from a connection that closed before registration', async () => {
    const started = await startGateway()
    closers.push(started.close)
    const stale = await openEarlyAddon(started.port, 'inst-reuse')
    stale.addon.ws.send(
      JSON.stringify(
        logStateEvent('inst-reuse', { logPath: 'C:\\stale.log', degraded: true }).frame,
      ),
    )
    await new Promise((resolve) => setTimeout(resolve, 40))
    stale.addon.close()
    await new Promise((resolve) => setTimeout(resolve, 60))
    const fresh = openAddon(started.port, { instanceId: 'inst-reuse' })
    closers.push(async () => fresh.close())
    await waitUntil(() =>
      started.gateway.list().some((x) => x.instanceId === 'inst-reuse' && x.ready),
    )
    expect(
      started.gateway.list().find((x) => x.instanceId === 'inst-reuse')?.logState ?? null,
    ).toBeNull()
  })
  it('records handshake rejections in history/view/events and clears sticky state on success', async () => {
    const { logger, events: logEvents } = fakeLogger()
    const onEvents: Array<Record<string, unknown>> = []
    const started = await startGateway({ logger, onEvent: (e) => onEvents.push(e) })
    closers.push(started.close)
    const first = openAddon(started.port, { instanceId: 'inst-h' })
    closers.push(async () => first.close())
    await waitUntil(() => started.gateway.list().some((x) => x.instanceId === 'inst-h' && x.ready))

    const dup = openAddon(started.port, { instanceId: 'inst-h' })
    closers.push(async () => dup.close())
    await dup.waitFor((msgs) => msgs.some((m) => m.code === 'instance_in_use'))
    await waitUntil(() =>
      (started.gateway as any).handshakeHistory?.some((e: any) => e.code === 'instance_in_use'),
    )
    const history = (started.gateway as any).handshakeHistory as Array<Record<string, unknown>>
    expect(history.at(-1)).toMatchObject({ code: 'instance_in_use' })
    expect(history.at(-1)?.instanceIds).toContain('inst-h')
    expect(history.at(-1)?.reason || history.at(-1)?.message).toBeTruthy()
    expect(
      (started.gateway.list().find((x) => x.instanceId === 'inst-h') as any)?.lastHandshakeFailure,
    ).toMatchObject({ code: 'instance_in_use' })
    expect(
      onEvents.some(
        (e) =>
          e.type === 'addon_handshake_rejected' &&
          e.code === 'instance_in_use' &&
          Array.isArray(e.instanceIds) &&
          (e.instanceIds as string[]).includes('inst-h'),
      ),
    ).toBe(true)
    expect(
      logEvents.some(
        (e) => e.event === 'addon_handshake_rejected' && e.fields.code === 'instance_in_use',
      ),
    ).toBe(true)
    expect(started.gateway.list().find((x) => x.instanceId === 'inst-h')?.ready).toBe(true)

    first.close()
    await waitUntil(
      () => started.gateway.list().find((x) => x.instanceId === 'inst-h')?.ready === false,
    )
    const offline = started.gateway.list().find((x) => x.instanceId === 'inst-h') as any
    expect(offline.lastDisconnect).toMatchObject({ code: 'connection_closed' })
    expect(typeof offline.lastDisconnect.at).toBe('number')
    expect(onEvents.some((e) => e.type === 'addon_disconnected' && e.instanceId === 'inst-h')).toBe(
      true,
    )
    expect(
      logEvents.some((e) => e.event === 'addon_disconnected' && e.fields.instanceId === 'inst-h'),
    ).toBe(true)

    const recovered = openAddon(started.port, { instanceId: 'inst-h' })
    closers.push(async () => recovered.close())
    await waitUntil(
      () => started.gateway.list().find((x) => x.instanceId === 'inst-h')?.ready === true,
    )
    expect(started.gateway.lastHandshakeError).toBeNull()
    const restored = started.gateway.list().find((x) => x.instanceId === 'inst-h') as any
    expect(restored.connected).toBe(true)
    expect(restored.lastHandshakeFailure ?? null).toBeNull()
    expect(onEvents.some((e) => e.type === 'addon_connected' && e.instanceId === 'inst-h')).toBe(
      true,
    )
    expect(
      logEvents.some((e) => e.event === 'addon_connected' && e.fields.instanceId === 'inst-h'),
    ).toBe(true)
  })
})
