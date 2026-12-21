import { afterEach, describe, expect, it, vi } from 'vitest'

// issue #51: spawn options and the async error listener are proven behaviorally
// against a mocked node:child_process. The legacy module-global child handle
// (spawnChild/childAlive/killChildHandle) is gone; supervisor.ts owns children.
const h = vi.hoisted(() => {
  const listeners: Record<string, Array<(...a: unknown[]) => void>> = {}
  const events: string[] = []
  const child: any = {
    pid: 4321,
    exitCode: null as number | null,
    signalCode: null as string | null,
    kill: vi.fn(),
    unref: vi.fn(() => events.push('unref')),
    on: vi.fn((ev: string, fn: (...a: unknown[]) => void) => {
      ;(listeners[ev] ||= []).push(fn)
      events.push('on:' + ev)
      return child
    }),
    once: vi.fn((ev: string, fn: (...a: unknown[]) => void) => {
      ;(listeners[ev] ||= []).push(fn)
      events.push('once:' + ev)
      return child
    }),
  }
  const spawn = vi.fn(() => child)
  return { listeners, events, child, spawn }
})
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, spawn: h.spawn }
})

import { spawnGatewayChild } from '../../../src/host/backend/spawn.js'
import { hostIdentity } from '../../../src/host/backend/host-id.js'

function emit(ev: string): void {
  for (const fn of h.listeners[ev] || []) fn(new Error('spawn EPERM'))
}

afterEach(() => {
  vi.restoreAllMocks()
  h.events.length = 0
  for (const k of Object.keys(h.listeners)) delete h.listeners[k]
  h.child.kill.mockClear()
  h.child.unref.mockClear()
  h.child.on.mockClear()
  h.spawn.mockClear()
  h.child.exitCode = null
  h.child.signalCode = null
})

describe('spawnGatewayChild spawn options (issue #51)', () => {
  it('spawns process.execPath with the built Gateway path and the port', () => {
    const spawned = spawnGatewayChild(9877)
    expect(spawned).toBe(h.child)
    expect(h.spawn).toHaveBeenCalledTimes(1)
    const [file, args, opts] = h.spawn.mock.calls[0] as unknown as [string, string[], any]
    expect(file).toBe(process.execPath)
    expect(args.slice(0, 2)).toEqual([expect.stringMatching(/gateway\.(mjs|js)$/), '--port'])
    expect(args[2]).toBe('9877')
    expect(opts.env.ELECTRON_RUN_AS_NODE).toBe('1')
    expect(opts.env.DSH_HOST_ID).toBe(hostIdentity())
    expect(opts.env.PATH).toBe(process.env.PATH)
    expect(Array.isArray(opts.stdio)).toBe(true)
    expect(opts.stdio[0]).toBe('ignore')
    expect(typeof opts.stdio[1]).toBe('number')
    expect(opts.detached).toBe(false)
    expect(opts.windowsHide).toBe(true)
  })

  it('overrides an inherited gateway port with the target port and still passes --port', () => {
    const prev = process.env.DSH_BLENDER_GATEWAY_PORT
    process.env.DSH_BLENDER_GATEWAY_PORT = '39999'
    try {
      spawnGatewayChild(9877)
      const [, args, opts] = h.spawn.mock.calls[0] as unknown as [string, string[], any]
      expect(args.slice(0, 3)).toEqual([
        expect.stringMatching(/gateway\.(mjs|js)$/),
        '--port',
        '9877',
      ])
      expect(opts.env.DSH_BLENDER_GATEWAY_PORT).toBe('9877')
    } finally {
      if (prev === undefined) delete process.env.DSH_BLENDER_GATEWAY_PORT
      else process.env.DSH_BLENDER_GATEWAY_PORT = prev
    }
  })

  it('attaches an error listener and keeps the Gateway in the host process group', () => {
    spawnGatewayChild(9877)
    expect(h.events.indexOf('on:error')).toBeGreaterThanOrEqual(0)
    expect(h.child.unref).not.toHaveBeenCalled()
  })

  it('turns an asynchronous spawn error into a degraded handle, not a host crash', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    spawnGatewayChild(9877)
    expect(() => emit('error')).not.toThrow()
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('Gateway 子进程启动失败'))
  })
})
