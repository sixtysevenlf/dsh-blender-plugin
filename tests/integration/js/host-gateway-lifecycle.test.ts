/**
 * 2.10: the Gateway is a host-owned child. Host apply auto-starts it and host
 * dispose stops it; no detached Gateway survives the plugin.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as plugin from '../../../src/index'
import { gatewayBindingFor } from '../../../src/host/supervisor-wiring.js'
import { freePort } from '../../helpers/backend'
import { createFakeContext } from '../../helpers/fake-context'

const closers: Array<() => void> = []

afterEach(() => {
  while (closers.length) {
    try {
      closers.pop()!()
    } catch {
      /* best effort */
    }
  }
})

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0)
    } catch {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return false
}

async function waitUntil<T>(fn: () => Promise<T | null>, timeoutMs: number): Promise<T | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await fn().catch(() => null)
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return null
}

describe('host-owned Gateway lifecycle', () => {
  it('starts on apply and leaves no Gateway listener behind after dispose', async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host-gw-'))
    const previous = process.env.DSH_BLENDER_WORKDIR
    const previousNoSpawn = process.env.DSH_BLENDER_TEST_NO_SPAWN
    process.env.DSH_BLENDER_WORKDIR = workDir
    delete process.env.DSH_BLENDER_TEST_NO_SPAWN
    const port = await freePort()
    const fake = createFakeContext()
    try {
      plugin.apply(fake.ctx, { autoStart: true, tui: false, port })
      const health = await waitUntil(async () => {
        const response = await fetch('http://127.0.0.1:' + String(port) + '/health')
        return response.ok ? ((await response.json()) as any) : null
      }, 15000)
      expect(health?.ok).toBe(true)
      expect(health.gateway.pid).not.toBe(process.pid)
      expect(health.gateway.port).toBe(port)

      fake.dispose()
      const closed = await waitUntil(async () => {
        try {
          await fetch('http://127.0.0.1:' + String(port) + '/health')
          return null
        } catch {
          return true
        }
      }, 8000)
      expect(closed).toBe(true)
      expect(await waitForExit(health.gateway.pid, 10000)).toBe(true)

      const reloaded = createFakeContext()
      try {
        plugin.apply(reloaded.ctx, { autoStart: true, tui: false, port })
        const secondHealth = await waitUntil(async () => {
          const response = await fetch('http://127.0.0.1:' + String(port) + '/health')
          return response.ok ? ((await response.json()) as any) : null
        }, 15000)
        expect(secondHealth?.ok).toBe(true)
        expect(secondHealth.gateway.pid).not.toBe(health.gateway.pid)
      } finally {
        reloaded.dispose()
      }
    } finally {
      try {
        fake.dispose()
      } catch {
        /* already disposed */
      }
      if (previous === undefined) delete process.env.DSH_BLENDER_WORKDIR
      else process.env.DSH_BLENDER_WORKDIR = previous
      if (previousNoSpawn === undefined) delete process.env.DSH_BLENDER_TEST_NO_SPAWN
      else process.env.DSH_BLENDER_TEST_NO_SPAWN = previousNoSpawn
      try {
        fs.rmSync(workDir, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
    closers.length = 0
  }, 30000)
  it('keeps a usable binding when overlapping stops settle out of order', async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host-gw-overlap-'))
    const previous = process.env.DSH_BLENDER_WORKDIR
    const previousNoSpawn = process.env.DSH_BLENDER_TEST_NO_SPAWN
    process.env.DSH_BLENDER_WORKDIR = workDir
    delete process.env.DSH_BLENDER_TEST_NO_SPAWN
    const port = await freePort()
    const fake = createFakeContext()
    let reloaded: ReturnType<typeof createFakeContext> | null = null
    try {
      plugin.apply(fake.ctx, { autoStart: true, tui: false, port })
      const health = await waitUntil(async () => {
        const response = await fetch('http://127.0.0.1:' + String(port) + '/health')
        return response.ok ? ((await response.json()) as any) : null
      }, 15000)
      expect(health?.ok).toBe(true)
      const first = gatewayBindingFor(port)
      expect(first.supervisor).toBeDefined()

      // Old stop is still waiting for the real child; a reload creates the next
      // binding, which is then stopped before the old stop settles.
      const oldStop = first.supervisor.stop()
      const next = gatewayBindingFor(port)
      expect(next).toBeDefined()
      expect(next).not.toBe(first)
      await next.supervisor.stop()
      await oldStop

      const after = gatewayBindingFor(port)
      expect(after).toBeDefined()
      expect(after.supervisor).toBeDefined()
      expect(after.endpoint().port).toBe(port)
      expect(after).not.toBe(first)
      expect(after).not.toBe(next)

      reloaded = createFakeContext()
      plugin.apply(reloaded.ctx, { autoStart: true, tui: false, port })
      const secondHealth = await waitUntil(async () => {
        const response = await fetch('http://127.0.0.1:' + String(port) + '/health')
        return response.ok ? ((await response.json()) as any) : null
      }, 15000)
      expect(secondHealth?.ok).toBe(true)
      expect(secondHealth.gateway.pid).not.toBe(health.gateway.pid)
    } finally {
      try {
        fake.dispose()
      } catch {
        /* already disposed */
      }
      if (reloaded) {
        try {
          reloaded.dispose()
        } catch {
          /* already disposed */
        }
      }
      if (previous === undefined) delete process.env.DSH_BLENDER_WORKDIR
      else process.env.DSH_BLENDER_WORKDIR = previous
      if (previousNoSpawn === undefined) delete process.env.DSH_BLENDER_TEST_NO_SPAWN
      else process.env.DSH_BLENDER_TEST_NO_SPAWN = previousNoSpawn
      try {
        fs.rmSync(workDir, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
  }, 30000)

  it('propagates the effective port into Gateway runtime config and /doctor', async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host-gw-port-'))
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host-gw-home-'))
    const keys = [
      'DSH_BLENDER_WORKDIR',
      'DSH_BLENDER_TEST_NO_SPAWN',
      'DSH_BLENDER_GATEWAY_PORT',
      'DSH_BLENDER_HTTP_PORT',
      'DSH_BLENDER_HOME',
      'DSH_BLENDER_PROFILE_HOME',
      'DSH_BLENDER_SHARED_HOME',
      'DSH_BLENDER_PROFILE',
      'DSH_HOME',
    ]
    const saved: Record<string, string | undefined> = {}
    for (const key of keys) saved[key] = process.env[key]
    const port = await freePort()
    const fake = createFakeContext()
    try {
      process.env.DSH_BLENDER_WORKDIR = workDir
      delete process.env.DSH_BLENDER_TEST_NO_SPAWN
      process.env.DSH_BLENDER_GATEWAY_PORT = 'not-the-listening-port'
      delete process.env.DSH_BLENDER_HTTP_PORT
      process.env.DSH_BLENDER_HOME = homeDir
      process.env.DSH_HOME = path.join(homeDir, '.dsh')
      delete process.env.DSH_BLENDER_PROFILE_HOME
      delete process.env.DSH_BLENDER_SHARED_HOME
      delete process.env.DSH_BLENDER_PROFILE
      plugin.apply(fake.ctx, { autoStart: true, tui: false, port })
      const doctor = await waitUntil(async () => {
        const response = await fetch('http://127.0.0.1:' + String(port) + '/doctor')
        if (!response.ok) return null
        const body = (await response.json()) as any
        return body?.config ? body : null
      }, 15000)
      expect(doctor?.config?.gateway).toBe('127.0.0.1:' + String(port))
      expect(doctor?.config?.http).toBe('127.0.0.1:' + String(port))
    } finally {
      try {
        fake.dispose()
      } catch {
        /* already disposed */
      }
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key]
        else process.env[key] = saved[key]
      }
      try {
        fs.rmSync(workDir, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
      try {
        fs.rmSync(homeDir, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
  }, 30000)
})
