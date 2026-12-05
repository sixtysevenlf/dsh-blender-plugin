import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createActApi } from '../../../runtime/core/engine-api/act.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'
import { createViewApi } from '../../../runtime/core/engine-api/view.js'

interface SendCall {
  type: string
  params: unknown
  timeoutMs: number | undefined
  opts: unknown
}

afterEach(() => {
  // no shared state
})

describe('per-instance routing from the engine API', () => {
  it('forwards the caller instance on act and cmd', async () => {
    const calls: SendCall[] = []
    const api = createActApi({
      paths: createRuntimeEnv().paths,
      kernelBootstrap: 'K = 1',
      bootPayload: {},
      pythonInvoker: { act: (src: string) => src },
      addon: {
        async send(type: string, params: unknown, timeoutMs?: number, opts?: unknown) {
          calls.push({ type, params, timeoutMs, opts })
          return { result: 'DSH_ACT_OK {"stdout":"ok","stderr":"","epoch":"e1"}' }
        },
      },
    } as any)

    await api.act('print(1)', 1234, null, 'inst-a')
    await api.cmd('scene_stats', {}, 999, 'inst-b')

    expect(calls).toHaveLength(2)
    expect(calls[0]).toMatchObject({
      type: 'execute_code',
      timeoutMs: 1234,
      opts: { instanceId: 'inst-a' },
    })
    expect(calls[1]).toMatchObject({
      type: 'scene_stats',
      timeoutMs: 999,
      opts: { instanceId: 'inst-b' },
    })
  })

  it('unwraps the addon execute_code envelope before parsing act markers', async () => {
    const api = createActApi({
      paths: createRuntimeEnv().paths,
      kernelBootstrap: 'K = 1',
      bootPayload: {},
      pythonInvoker: { act: (src: string) => src },
      addon: {
        async send() {
          return {
            status: 'success',
            result: {
              executed: true,
              result: 'DSH_ACT_OK {"stdout":"nested","stderr":"","epoch":"e1"}',
            },
          }
        },
      },
    } as any)

    const out = await api.act('print(1)')
    expect(out.stdout).toBe('nested')
    expect(out.marker_missing).toBeUndefined()
  })

  it('captures through the read-only command and routes the instance', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-view-'))
    const png = path.join(dir, 'frame.png')
    fs.writeFileSync(png, Buffer.from([137, 80, 78, 71]))
    const sends: SendCall[] = []
    const metrics = { views: 0, lastView: null as unknown }
    const api = createViewApi({
      paths: createRuntimeEnv().paths,
      kernelBootstrap: 'K = 1',
      addon: {
        async send(type: string, params: unknown, timeoutMs?: number, opts?: unknown) {
          sends.push({ type, params, timeoutMs, opts })
          return { ok: true, ms: 1, mode: 'viewport', path: png }
        },
      },
      metrics,
    } as any)

    try {
      const out = await api.view({ width: 32, height: 32 }, 'inst-c')
      expect(out.png.length).toBe(4)
      expect(sends).toHaveLength(1)
      expect(sends[0].type).toBe('get_viewport_screenshot')
      const spec = (sends[0].params as { spec: Record<string, unknown> }).spec
      expect(spec).toMatchObject({ width: 32, height: 32 })
      expect(typeof spec.path).toBe('string')
      expect(sends[0].opts).toEqual({ instanceId: 'inst-c' })
      expect(metrics.views).toBe(1)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('captures during a human pause without any kernel round-trip', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-view-'))
    const png = path.join(dir, 'frame.png')
    fs.writeFileSync(png, Buffer.from([137, 80, 78, 71]))
    const sends: SendCall[] = []
    const api = createViewApi({
      paths: createRuntimeEnv().paths,
      kernelBootstrap: 'K = 1',
      addon: {
        async send(type: string, params: unknown, timeoutMs?: number, opts?: unknown) {
          sends.push({ type, params, timeoutMs, opts })
          return { ok: true, ms: 2, mode: 'camera', path: png }
        },
      },
      metrics: { views: 0, lastView: null as unknown },
    } as any)

    try {
      const out = await api.view({ mode: 'camera', max_size: 544 }, 'inst-p')
      expect(out.png.length).toBe(4)
      expect(sends).toHaveLength(1)
      expect(sends[0].type).toBe('get_viewport_screenshot')
      expect(sends[0].opts).toEqual({ instanceId: 'inst-p' })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('decodes the JSON string returned by the capture kernel', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-view-json-'))
    const png = path.join(dir, 'frame.png')
    fs.writeFileSync(png, Buffer.from([137, 80, 78, 71]))
    const api = createViewApi({
      paths: createRuntimeEnv().paths,
      kernelBootstrap: 'K = 1',
      addon: {
        async send() {
          return JSON.stringify({ ok: true, ms: 3, mode: 'viewport', path: png })
        },
      },
      metrics: { views: 0, lastView: null as unknown },
    } as any)

    try {
      const out = await api.view({ width: 16, height: 16 })
      expect(out.png.length).toBe(4)
      expect(out.meta.path).toBe(png)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a capture without a path instead of reading "undefined"', async () => {
    const api = createViewApi({
      paths: createRuntimeEnv().paths,
      kernelBootstrap: 'K = 1',
      addon: {
        async send() {
          return { ok: true, ms: 1, mode: 'viewport' }
        },
      },
      metrics: { views: 0, lastView: null as unknown },
    } as any)

    let message = ''
    try {
      await api.view({})
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).toContain('缺少 path')
    expect(message).not.toContain('undefined')
  })

  it('reports kernel_not_loaded with the connect hint instead of faking success', async () => {
    const sends: SendCall[] = []
    const api = createViewApi({
      paths: createRuntimeEnv().paths,
      kernelBootstrap: 'K = 1',
      addon: {
        async send(type: string, params: unknown, timeoutMs?: number, opts?: unknown) {
          sends.push({ type, params, timeoutMs, opts })
          return {
            ok: false,
            code: 'kernel_not_loaded',
            error: 'view capture needs the shared kernel; resume AI operations once and retry',
          }
        },
      },
      metrics: { views: 0, lastView: null as unknown },
    } as any)

    await expect(api.view({ mode: 'camera' }, 'inst-p')).rejects.toThrow(
      /kernel_not_loaded|恢复|连接/,
    )
    expect(sends).toHaveLength(1)
  })
})
