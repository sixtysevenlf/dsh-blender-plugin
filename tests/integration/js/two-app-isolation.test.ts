import { afterEach, describe, expect, it, vi } from 'vitest'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import { createApp } from '../../../runtime/app.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'

const opened: Array<{ stop: () => void }> = []

const runtimeEnv = createRuntimeEnv()

interface SendCall {
  type: string
  params: Record<string, unknown>
  timeoutMs?: number
  opts?: unknown
}

function fakeClient(instances: Array<Record<string, unknown>> = []) {
  const calls: SendCall[] = []
  const client = {
    gatewayId: 'gw-test',
    instances,
    supports: () => false,
    send: async (type: string, params: unknown, timeoutMs?: number, opts?: unknown) => {
      calls.push({ type, params: params as Record<string, unknown>, timeoutMs, opts })
      return {}
    },
    onEvent: () => {},
  }
  return { client, calls }
}

function fakeApp(client = fakeClient().client) {
  const app = createApp({
    runtimeEnv,
    engine: { stop: () => {} } as never,
    jobQueue: { close: () => {} } as never,
    addonGateway: {
      gatewayId: 'gw-test',
      attach: () => {},
      close: () => {},
    } as never,
    addonClient: client as never,
    port: 0,
    host: '127.0.0.1',
    homeLayout: { ok: true } as never,
  })
  opened.push(app)
  return app
}

const marker = {
  source: 'blender-addon',
  sent_at: 1710000000000,
  selection: { kind: 'objects', names: ['Cube'], active: 'Cube', mode: 'OBJECT' },
  scene: { name: 'Scene', file: '/tmp/marker.blend' },
}

const caller = (session: string) => ({
  hostId: 'host-test',
  dshSessionId: session,
  agentId: 'agent-main',
  role: 'main' as const,
})

afterEach(() => {
  while (opened.length) opened.pop()?.stop()
  vi.restoreAllMocks()
})

describe('two Apps in one process', () => {
  it('constructs without filesystem, network, child-process or timer calls', () => {
    const fsRead = vi.spyOn(fs, 'readFileSync')
    const fsExists = vi.spyOn(fs, 'existsSync')
    const netServer = vi.spyOn(net, 'createServer')
    const spawn = vi.spyOn(childProcess, 'spawn')
    const execFile = vi.spyOn(childProcess, 'execFile')
    const interval = vi.spyOn(globalThis, 'setInterval')
    const timeout = vi.spyOn(globalThis, 'setTimeout')

    fakeApp()

    expect(fsRead).not.toHaveBeenCalled()
    expect(fsExists).not.toHaveBeenCalled()
    expect(netServer).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
    expect(execFile).not.toHaveBeenCalled()
    expect(interval).not.toHaveBeenCalled()
    expect(timeout).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it('keeps leases, host stats and presence per App', async () => {
    const aClient = fakeClient([{ instanceId: 'inst-a', kind: 'user-gui', ready: true }])
    const bClient = fakeClient([{ instanceId: 'inst-b', kind: 'user-gui', ready: true }])
    const a = fakeApp(aClient.client)
    await new Promise((resolve) => setTimeout(resolve, 2))
    const b = fakeApp(bClient.client)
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

    const hostA = 'http://127.0.0.1:' + String(a.port)
    const hostB = 'http://127.0.0.1:' + String(b.port)
    expect((await fetch(hostA + '/host/state')).status).toBe(200)
    expect((await fetch(hostB + '/host/state')).status).toBe(200)
    const selected = await fetch(hostA + '/host/selection', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(marker),
    })
    expect(selected.status).toBe(200)
    expect(a.context.httpState.stats.selections).toBe(1)
    expect(b.context.httpState.stats.selections).toBe(0)
    expect(a.context.httpState.stats.startedAt).not.toBe(b.context.httpState.stats.startedAt)

    // The fake engine has no hostSceneItems: the host edge records the error
    // only on A, never on B.
    expect((await fetch(hostA + '/host/scene-items')).status).toBe(502)
    expect(a.context.httpState.stats.lastError).toBeTruthy()
    expect(b.context.httpState.stats.lastError).toBeNull()

    const callerA = caller('dsh-a')
    const callerB = caller('dsh-b')
    expect(a.context.sessions.attach(callerA, { instanceId: 'inst-a' }).ok).toBe(true)
    expect(b.context.sessions.attach(callerB, { instanceId: 'inst-b' }).ok).toBe(true)
    const sessionA = a.context.sessions.findForCaller(callerA)
    const sessionB = b.context.sessions.findForCaller(callerB)
    if (!sessionA || !sessionB) throw new Error('sessions were not attached')

    expect(a.context.sessions.updateSelection(callerA, sessionA.id, ['Cube']).ok).toBe(true)
    expect(aClient.calls).toHaveLength(1)
    expect(bClient.calls).toHaveLength(0)
    expect(JSON.parse(String(aClient.calls[0].params.presence))).toMatchObject({
      instanceId: 'inst-a',
      agents: [{ displayName: 'agent-main' }],
    })

    expect(b.context.sessions.updateSelection(callerB, sessionB.id, ['Lamp']).ok).toBe(true)
    expect(aClient.calls).toHaveLength(1)
    expect(bClient.calls).toHaveLength(1)
    expect(JSON.parse(String(bClient.calls[0].params.presence))).toMatchObject({
      instanceId: 'inst-b',
    })
  })
})
