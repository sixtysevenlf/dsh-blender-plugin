import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  RUNTIME_RPC_CHANNEL,
  RUNTIME_RPC_ENDPOINT,
  registerRuntimeRpc,
} from '../../../runtime/vision/runtime-rpc.js'
import { loadRuntimeRpcModule } from '../../../src/plugin.js'
import { wireHostRpcDiagnostics } from '../../../src/host/rpc-wiring.js'
import {
  callDnnRuntimeRpc,
  dnnRuntimeRpcPayload,
  RUNTIME_RPC_METHODS,
} from '../../../src/features/dnn/client.js'

const NOW = Date.parse('2026-12-25T02:10:00.000Z')
const OWNER = { principal: { kind: 'owner' } }
const AGENT = { principal: { kind: 'agent' } }
const temps: string[] = []

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-runtime-rpc-int-'))
  temps.push(dir)
  return dir
}

function rpcValue<T = any>(res: any): T {
  if (!res || res.ok !== true) throw new Error('RPC failed: ' + JSON.stringify(res))
  return res.value as T
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('vision runtime RPC wiring (task 6.1 integration)', () => {
  it('registers on the dedicated owner-only channel, routes client payloads, and disposes jobs on shutdown', async () => {
    const sharedRoot = tempRoot()
    let handler:
      | ((endpoint: string, payload: unknown, signal?: unknown, peer?: unknown) => Promise<unknown>)
      | null = null
    let channel = ''
    let effectCleanup: (() => void) | null = null
    const ctx = {
      inject(names: string[], callback: (scope: any) => void) {
        callback({
          connection: {
            rpc: {
              handle(name: string, fn: typeof handler) {
                channel = name
                handler = fn
              },
            },
          },
        })
      },
      effect(setup: () => () => void) {
        effectCleanup = setup()
      },
    }
    let installCalls = 0
    const registration = registerRuntimeRpc(ctx as never, {} as never, {
      sharedRoot,
      platform: 'win32-x64',
      now: () => NOW,
      install: async (options) => {
        installCalls += 1
        return await new Promise((resolve) => {
          options.signal?.addEventListener('abort', () =>
            resolve({
              ok: false,
              code: 'vision_runtime_install_cancelled',
              stage: 'cancelled',
              message: 'cancelled',
              installationId: 'int-cancelled',
              progress: [],
            } as never),
          )
        })
      },
    })
    expect(channel).toBe(RUNTIME_RPC_CHANNEL)
    expect(handler).toBeTypeOf('function')
    if (!handler) return
    const callHandler = handler as unknown as (
      endpoint: string,
      payload: unknown,
      signal?: unknown,
      peer?: unknown,
    ) => Promise<unknown>

    const forbidden = await callHandler(
      RUNTIME_RPC_ENDPOINT,
      { method: 'vision.runtime.catalog' },
      undefined,
      AGENT,
    )
    expect((forbidden as any).ok).toBe(false)
    expect((forbidden as any).error.code).toBe('forbidden')

    const rpc = (c: string, endpoint: string, payload: unknown) => {
      expect(c).toBe(RUNTIME_RPC_CHANNEL)
      expect(endpoint).toBe(RUNTIME_RPC_ENDPOINT)
      return callHandler(endpoint, payload, undefined, OWNER)
    }
    const payload = dnnRuntimeRpcPayload('vision.runtime.plan', { target: 'cpu' })
    expect(payload).toEqual({ method: 'vision.runtime.plan', target: 'cpu' })
    const planned = rpcValue<any>(
      await callDnnRuntimeRpc(rpc as never, 'vision.runtime.plan', { target: 'cpu' }),
    )
    expect(planned.plan.target).toBe('cpu')
    expect(RUNTIME_RPC_METHODS).toContain('vision.runtime.install')

    const installed = rpcValue<any>(
      await callDnnRuntimeRpc(rpc as never, 'vision.runtime.install', {
        target: 'cpu',
        confirmation: planned.confirmation,
      }),
    )
    expect(installed.status).toBe('running')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(installCalls).toBe(1)
    registration.dispose()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const status = rpcValue<any>(
      await callHandler(
        RUNTIME_RPC_ENDPOINT,
        { method: 'vision.runtime.status', target: 'cpu' },
        undefined,
        OWNER,
      ),
    )
    expect(status.jobs.cpu.status).toBe('cancelled')
    if (effectCleanup) (effectCleanup as () => void)()
  })

  it('keeps runtime install/remove out of the Agent tool and op catalogs', () => {
    const surface = fs.readFileSync(
      path.resolve('shared/protocol/tool-surface.generated.ts'),
      'utf8',
    )
    const opPolicy = fs.readFileSync(path.resolve('contracts/source/op-policy.json'), 'utf8')
    const visionSource = fs.readFileSync(path.resolve('contracts/source/vision.json'), 'utf8')
    for (const method of RUNTIME_RPC_METHODS) {
      expect(surface).not.toContain(method)
      expect(opPolicy).not.toContain(method)
      expect(visionSource).not.toContain(method)
    }
    expect(opPolicy).not.toMatch(/runtime\s*[._-]?(install|remove)/i)
    expect(visionSource).not.toMatch(/runtime\s*[._-]?(install|remove)/i)
  })
  it('registers through the real built runtime loader and logs RPC events', async () => {
    let handler:
      | ((endpoint: string, payload: unknown, signal?: unknown, peer?: unknown) => Promise<unknown>)
      | null = null
    let channel = ''
    const ctx = {
      inject: (names: string[], callback: (scope: any) => void) => {
        callback({
          connection: {
            rpc: {
              handle(name: string, fn: typeof handler) {
                channel = name
                handler = fn
              },
            },
          },
        })
      },
      effect: (fn: () => unknown) => fn(),
    }
    const rows: any[] = []
    const logger = {
      debug: () => {},
      info: (event: string, fields: any) => rows.push({ level: 'info', event, fields }),
      warn: (event: string, fields: any) => rows.push({ level: 'warn', event, fields }),
      error: (event: string, fields: any) => rows.push({ level: 'error', event, fields }),
      child: () => logger,
      whenReady: async () => true,
      flush: async () => true,
      close: async () => {},
      status: () => ({}),
    }
    const dispose = wireHostRpcDiagnostics(ctx as never, {} as never, {
      logger: logger as never,
      loader: loadRuntimeRpcModule,
      runtimeDeps: { sharedRoot: tempRoot(), platform: 'win32-x64', now: () => NOW },
    })
    await vi.waitFor(() => expect(channel).toBe(RUNTIME_RPC_CHANNEL), { timeout: 3000 })
    expect(handler).toBeTypeOf('function')
    if (!handler) return
    const callHandler = handler as unknown as (
      endpoint: string,
      payload: unknown,
      signal?: unknown,
      peer?: unknown,
    ) => Promise<any>
    const ok = await callHandler(
      RUNTIME_RPC_ENDPOINT,
      { method: 'vision.runtime.catalog' },
      undefined,
      OWNER,
    )
    expect(ok.ok).toBe(true)
    const logged = rows.find(
      (row) => row.event === 'host_rpc_completed' && row.fields.endpoint === 'runtime',
    )
    expect(logged).toMatchObject({
      level: 'info',
      fields: { outcome: 'success', op: 'vision.runtime.catalog' },
    })
    expect(typeof logged.fields.requestId).toBe('string')
    expect(logged.fields.requestId).toMatch(/^req-/)
    const failed = await callHandler(
      RUNTIME_RPC_ENDPOINT,
      { method: 'vision.runtime.catalog' },
      undefined,
      AGENT,
    )
    expect(failed.ok).toBe(false)
    expect(failed.error.details.requestId).toMatch(/^req-/)
    dispose()
    dispose()
  })
})
