import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import { createApp } from '../../../runtime/app.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'

const opened: Array<{ stop: () => void }> = []

const runtimeEnv = createRuntimeEnv()

function fakeApp() {
  const app = createApp({
    runtimeEnv,
    engine: { stop: () => {} } as never,
    jobQueue: { close: () => {} } as never,
    addonGateway: {
      gatewayId: 'gw-test',
      attach: () => {},
      close: () => {},
    } as never,
    addonClient: {
      send: async () => ({}),
      onEvent: () => {},
      gatewayId: 'gw-test',
    } as never,
    port: 0,
    host: '127.0.0.1',
    homeLayout: { ok: true } as never,
  })
  opened.push(app)
  return app
}

afterEach(() => {
  while (opened.length) opened.pop()?.stop()
  vi.restoreAllMocks()
})

describe('two Apps in one process', () => {
  it('constructs without filesystem, network or child-process calls', () => {
    const fsSpy = vi.spyOn(fs, 'readFileSync')
    const existsSpy = vi.spyOn(fs, 'existsSync')
    const netSpy = vi.spyOn(net, 'createServer')
    fakeApp()
    expect(fsSpy).not.toHaveBeenCalled()
    expect(existsSpy).not.toHaveBeenCalled()
    expect(netSpy).not.toHaveBeenCalled()
  })

  it('keeps leases and HTTP counters per App and binds port 0', async () => {
    const a = fakeApp()
    const b = fakeApp()
    expect((await a.start()).ok).toBe(true)
    expect((await b.start()).ok).toBe(true)
    expect(a.port).toBeGreaterThan(0)
    expect(b.port).toBeGreaterThan(0)
    expect(a.port).not.toBe(b.port)

    a.context.leases.acquire('plugin-pid-1111', 60_000)
    expect(a.context.leases.view().active).toBe(true)
    expect(b.context.leases.view().active).toBe(false)

    a.context.httpState.bump('/health')
    expect(a.context.httpState.reqCounts.get('/health')).toBe(1)
    expect(b.context.httpState.reqCounts.get('/health')).toBeUndefined()
  })
})
