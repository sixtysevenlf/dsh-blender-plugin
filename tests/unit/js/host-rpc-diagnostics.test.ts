import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { withRpcDiagnostics } from '../../../shared/observability/rpc.js'
import type { EventLogger, LogFields } from '../../../shared/observability/types.js'
import {
  handleUiDiagnosticsEvent,
  withHostRpcDiagnostics,
  UI_EVENT_MAX_ACCEPTED,
  UI_EVENT_WINDOW_MS,
} from '../../../src/host/ui-diagnostics.js'
import { wireHostRpcDiagnostics } from '../../../src/host/rpc-wiring.js'
import { registerVirtualGuiPermissionRpc } from '../../../src/host/virtual-gui-permission.js'
import { RUNTIME_RPC_CHANNEL, registerRuntimeRpc } from '../../../runtime/vision/runtime-rpc.js'

interface Row {
  level: string
  event: string
  fields: LogFields
}

function fakeLogger(): { logger: EventLogger; rows: Row[] } {
  const rows: Row[] = []
  const logger: EventLogger = {
    debug: () => {},
    info: (event, fields) => rows.push({ level: 'info', event, fields: fields || {} }),
    warn: (event, fields) => rows.push({ level: 'warn', event, fields: fields || {} }),
    error: (event, fields) => rows.push({ level: 'error', event, fields: fields || {} }),
    child: () => logger,
    whenReady: async () => true,
    flush: async () => true,
    close: async () => {},
    status: () => ({
      service: 'host',
      ready: true,
      degraded: false,
      dir: null,
      file: null,
      level: 'info',
      maxBytes: 1,
      keep: 1,
      lastError: null,
    }),
  }
  return { logger, rows }
}

const OWNER = { principal: { kind: 'owner' } }
const AGENT = { principal: { kind: 'agent' } }

describe('shared RPC diagnostics wrapper', () => {
  it('logs success/failure and annotates failures without changing success shape', async () => {
    const { logger, rows } = fakeLogger()
    let tick = 100
    const okHandler = withRpcDiagnostics(async () => ({ ok: true, value: { x: 1 } }), {
      channel: '/dsh-blender',
      logger,
      now: () => (tick += 5),
      classify: () => ({ endpoint: 'web', op: 'host-state' }),
      nextRequestId: () => 'req-test-1',
    })
    const ok = await okHandler('web', { op: 'host-state' })
    expect(ok).toEqual({ ok: true, value: { x: 1 } })
    expect(rows.at(-1)).toMatchObject({
      level: 'info',
      event: 'host_rpc_completed',
      fields: {
        channel: '/dsh-blender',
        endpoint: 'web',
        op: 'host-state',
        outcome: 'success',
        requestId: 'req-test-1',
        durationMs: 5,
      },
    })

    const failed = withRpcDiagnostics(
      async () => ({
        ok: false,
        error: { code: 'forbidden', message: 'no token=secret123', details: { required: 'owner' } },
      }),
      {
        channel: '/dsh-blender',
        logger,
        classify: () => ({ endpoint: 'permission', op: 'status' }),
        nextRequestId: () => 'req-test-2',
      },
    )
    const failure = (await failed('permission', {}, undefined, AGENT)) as any
    expect(failure.error.details).toEqual({ required: 'owner', requestId: 'req-test-2' })
    expect(rows.at(-1)).toMatchObject({
      level: 'warn',
      event: 'host_rpc_completed',
      fields: { outcome: 'failure', errorCode: 'forbidden', requestId: 'req-test-2' },
    })
    expect(JSON.stringify(rows.at(-1)?.fields)).not.toContain('secret123')

    const thrown = withRpcDiagnostics(
      async () => {
        throw new Error('boom token=secret123')
      },
      {
        channel: '/dsh-blender',
        logger,
        classify: () => ({ endpoint: 'dnn', op: 'apply' }),
        nextRequestId: () => 'req-test-3',
      },
    )
    const caught = (await thrown('dnn', {})) as any
    expect(caught).toEqual({
      ok: false,
      error: {
        code: 'internal_error',
        message: 'internal RPC error',
        details: { requestId: 'req-test-3' },
      },
    })
    expect(rows.at(-1)).toMatchObject({
      level: 'error',
      event: 'host_rpc_completed',
      fields: {
        outcome: 'exception',
        errorCode: 'internal_error',
        requestId: 'req-test-3',
      },
    })
    expect(JSON.stringify(caught)).not.toContain('stack')
    expect(JSON.stringify(rows.at(-1)?.fields)).not.toContain('secret123')
  })

  it('classifies unknown endpoints/ops safely and no-ops without logger', async () => {
    const { logger, rows } = fakeLogger()
    const wrapped = withHostRpcDiagnostics(async () => ({ ok: true, value: null }), {
      logger,
      classify: () => ({ endpoint: 'evil-endpoint', op: 'x'.repeat(500) }),
    })
    await wrapped('evil-endpoint', { op: 'x'.repeat(500) })
    expect(rows.at(-1)?.fields.endpoint).toBe('other')
    expect(String(rows.at(-1)?.fields.op).length).toBeLessThanOrEqual(128)
    await expect(withHostRpcDiagnostics(async () => ({ ok: true }))('web', {})).resolves.toEqual({
      ok: true,
    })
  })
})

describe('host ui-event validation and rate limit', () => {
  it('adopts valid clientRequestId, generates when missing, rejects invalid without logging payload', () => {
    const { logger, rows } = fakeLogger()
    const options = { logger, nextRequestId: () => 'req-host-generated' }
    const valid = handleUiDiagnosticsEvent(
      {
        view: 'presence',
        action: 'load',
        phase: 'rpc',
        errorName: 'Error',
        message: 'boom token=secret123',
        stack: 'Error: boom token=secret123\n    at x (app.js:1:1)',
        clientRequestId: 'ui-abc-123',
      },
      OWNER,
      options,
    ) as any
    expect(valid).toMatchObject({ ok: true, value: { logged: true, requestId: 'ui-abc-123' } })
    const ui = rows.find((row) => row.event === 'host_ui_error')
    expect(ui?.level).toBe('error')
    expect(ui?.fields).toMatchObject({
      source: 'web-ui',
      view: 'presence',
      action: 'load',
      phase: 'rpc',
      errorName: 'Error',
      requestId: 'ui-abc-123',
    })
    expect(JSON.stringify(ui?.fields)).not.toContain('secret123')
    expect(String(ui?.fields.stack)).toContain('Error: boom')

    const missing = handleUiDiagnosticsEvent(
      { view: 'presence', action: 'load', phase: 'render', errorName: 'Error', message: 'x' },
      OWNER,
      options,
    ) as any
    expect(missing).toMatchObject({
      ok: true,
      value: { logged: true, requestId: 'req-host-generated' },
    })

    const before = rows.length
    for (const bad of [
      { ...valid, clientRequestId: 'bad id!' },
      { ...valid, extra: 'nope' },
      { ...valid, phase: 'other' },
      { ...valid, message: 'x'.repeat(2049) },
      { ...valid, view: 'x'.repeat(129) },
    ]) {
      const result = handleUiDiagnosticsEvent(bad, OWNER, options) as any
      expect(result.ok).toBe(false)
      expect(result.error.code).toBe('invalid_params')
    }
    expect(rows.filter((r) => r.event === 'host_ui_error').length).toBe(
      rows.slice(0, before).filter((r) => r.event === 'host_ui_error').length,
    )
    expect((handleUiDiagnosticsEvent(valid, AGENT, options) as any).error.code).toBe('forbidden')
    const huge = handleUiDiagnosticsEvent(
      { ...valid, stack: 'x'.repeat(16385), clientRequestId: 'ui-huge' },
      OWNER,
      options,
    ) as any
    expect(huge.ok).toBe(false)
  })

  it('accepts at most 20 legal ui-events per 10s window and returns rate_limited', () => {
    const { logger, rows } = fakeLogger()
    let now = 1000
    const options = { logger, now: () => now }
    const payload = {
      view: 'presence',
      action: 'poll',
      phase: 'rpc',
      errorName: 'Error',
      message: 'same failure',
    }
    for (let i = 0; i < UI_EVENT_MAX_ACCEPTED; i += 1) {
      const out = handleUiDiagnosticsEvent(payload, OWNER, options) as any
      expect(out.value.logged).toBe(true)
    }
    const limited = handleUiDiagnosticsEvent(payload, OWNER, options) as any
    expect(limited).toMatchObject({
      ok: true,
      value: { logged: false, reason: 'rate_limited' },
    })
    expect(rows.filter((r) => r.event === 'host_ui_error')).toHaveLength(20)
    now += UI_EVENT_WINDOW_MS + 1
    const later = handleUiDiagnosticsEvent(payload, OWNER, options) as any
    expect(later.value.logged).toBe(true)
  })
})

describe('host rpc wiring and registration failures', () => {
  it('wires both channels, logs calls, logs missing module/register failures, and disposes once', async () => {
    const { logger, rows } = fakeLogger()
    const handlers = new Map<
      string,
      (endpoint: string, payload: unknown, signal?: unknown, peer?: unknown) => Promise<unknown>
    >()
    const ctx = {
      inject: (_names: string[], cb: (scope: any) => void) => {
        cb({
          connection: {
            rpc: {
              handle: (channel: string, handler: any) => handlers.set(channel, handler),
            },
          },
        })
      },
      effect: (fn: () => unknown) => fn(),
    }
    const dispose = vi.fn()
    const loader = async () => ({
      registerRuntimeRpc: (c: any, _b: unknown, _d: unknown) => {
        c.inject(['connection', 'webServer'], (scope: any) => {
          scope.connection.rpc.handle(RUNTIME_RPC_CHANNEL, async () => ({
            ok: true,
            value: { ok: true },
          }))
        })
        return { dispose }
      },
    })
    const disposer = wireHostRpcDiagnostics(ctx as never, {} as never, {
      logger,
      loader,
      runtimeDeps: { sharedRoot: 'x', profileHome: 'y', env: {} },
    })
    await Promise.resolve()
    await Promise.resolve()
    expect([...handlers.keys()].sort()).toEqual(['/dsh-blender', RUNTIME_RPC_CHANNEL])
    const hostHandler = handlers.get('/dsh-blender')!
    const web = (await hostHandler('web', { op: 'host-state' }, undefined, OWNER)) as any
    expect(web.ok).toBe(false) // fake binding has no gateway state; wrapper must still log
    expect(rows.some((r) => r.event === 'host_rpc_completed' && r.fields.endpoint === 'web')).toBe(
      true,
    )
    const { logger: emptyLogger, rows: emptyRows } = fakeLogger()
    const missing = wireHostRpcDiagnostics(ctx as never, {} as never, {
      logger: emptyLogger,
      loader: async () => ({ nothing: true }),
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(
      emptyRows.some(
        (r) =>
          r.event === 'host_rpc_registration_failed' &&
          r.fields.channel === RUNTIME_RPC_CHANNEL &&
          r.fields.stage === 'resolve',
      ),
    ).toBe(true)
    const ctxNoConn = { inject: (_names: string[], cb: (scope: any) => void) => cb({}) }
    registerVirtualGuiPermissionRpc(ctxNoConn as never, {} as never, { logger })
    expect(
      rows.some(
        (r) =>
          r.event === 'host_rpc_registration_failed' &&
          r.fields.channel === '/dsh-blender' &&
          r.fields.stage === 'unavailable',
      ),
    ).toBe(true)
    disposer()
    disposer()
    missing()
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('runtime rpc wrapper logs runtime methods and catches thrown handlers', async () => {
    const { logger, rows } = fakeLogger()
    const handlers = new Map<string, any>()
    const ctx = {
      inject: (_names: string[], cb: (scope: any) => void) => {
        cb({
          connection: { rpc: { handle: (channel: string, fn: any) => handlers.set(channel, fn) } },
        })
      },
    }
    registerRuntimeRpc(ctx as never, {} as never, {
      logger,
      rpcNow: () => 100,
      sharedRoot: '/tmp/none',
      platform: 'win32-x64',
    })
    const handler = handlers.get(RUNTIME_RPC_CHANNEL)!
    await handler('runtime', { method: 'vision.runtime.catalog' }, undefined, OWNER)
    expect(rows.at(-1)).toMatchObject({
      event: 'host_rpc_completed',
      fields: {
        channel: RUNTIME_RPC_CHANNEL,
        endpoint: 'runtime',
        op: 'vision.runtime.catalog',
      },
    })
    await handler('runtime', { method: 'weird' }, undefined, OWNER)
    expect(rows.at(-1)?.fields.op).toBe('unknown')
    await handler('wrong', {}, undefined, OWNER)
    expect(rows.at(-1)?.fields.endpoint).toBe('runtime')
  })

  it('ui-event via dispatch logs host_ui_error with clientRequestId and separate access requestId', async () => {
    const { logger, rows } = fakeLogger()
    let captured: any = null
    const ctx = {
      inject: (_names: string[], cb: (scope: any) => void) => {
        cb({
          connection: {
            rpc: {
              handle: (_channel: string, fn: any) => {
                captured = fn
              },
            },
          },
        })
      },
      effect: (fn: () => unknown) => fn(),
    }
    wireHostRpcDiagnostics(ctx as never, {} as never, {
      logger,
      loader: async () => ({ registerRuntimeRpc: () => ({ dispose: () => {} }) }),
    })
    await Promise.resolve()
    await Promise.resolve()
    const result = (await captured(
      'ui-event',
      {
        view: 'presence',
        action: 'load',
        phase: 'rpc',
        errorName: 'Error',
        message: 'boom',
        clientRequestId: 'ui-client-1',
      },
      undefined,
      OWNER,
    )) as any
    expect(result.value).toMatchObject({ logged: true, requestId: 'ui-client-1' })
    const errorEvent = rows.find((r) => r.event === 'host_ui_error')
    const accessEvent = rows.find(
      (r) => r.event === 'host_rpc_completed' && r.fields.endpoint === 'ui-event',
    )
    expect(errorEvent?.fields.requestId).toBe('ui-client-1')
    expect(accessEvent?.fields.requestId).not.toBe('ui-client-1')
  })

  it('keeps dependency direction acyclic', () => {
    const ui = fs.readFileSync(path.resolve('src/host/ui-diagnostics.ts'), 'utf8')
    const wiring = fs.readFileSync(path.resolve('src/host/rpc-wiring.ts'), 'utf8')
    expect(ui).not.toContain('virtual-gui-permission')
    expect(wiring).toContain('virtual-gui-permission')
    expect(wiring).toContain('ui-diagnostics')
  })
})
