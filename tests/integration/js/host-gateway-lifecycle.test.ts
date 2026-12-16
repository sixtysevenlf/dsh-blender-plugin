/**
 * 2.10: the Gateway is a host-owned child. Host apply auto-starts it and host
 * dispose stops it; no detached Gateway survives the plugin.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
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

async function canBindPort(port: number): Promise<boolean> {
  return await new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => {
      try {
        server.close()
      } catch {
        /* ignore */
      }
      resolve(false)
    })
    server.listen(port, '127.0.0.1', () => {
      server.close(() => resolve(true))
    })
  })
}

async function waitForPortBindable(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await canBindPort(port)) return true
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return false
}

async function waitForHostExit(
  host: ReturnType<typeof spawn>,
  timeoutMs: number,
): Promise<boolean> {
  if (host.exitCode !== null || host.signalCode !== null) return true
  return await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs)
    host.once('exit', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}

function killPidBestEffort(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    try {
      if (process.platform === 'win32')
        spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        })
    } catch {
      /* ignore */
    }
  }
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
      expect(await waitForPortBindable(port, 5000)).toBe(true)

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

  it.each(['exit', 'crash'] as const)(
    'reaps the Gateway child and frees its port when the host process %s abruptly',
    async (mode) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host-death-'))
      const workDir = path.join(root, 'work')
      const homeDir = path.join(root, 'home')
      fs.mkdirSync(workDir, { recursive: true })
      fs.mkdirSync(homeDir, { recursive: true })
      const port = await freePort()
      const pidFile = path.join(root, 'gateway.pid')
      const controlFile = path.join(root, 'exit-host')
      const scriptFile = path.join(root, 'host.mjs')
      const spawnUrl = pathToFileURL(
        path.resolve(process.cwd(), 'lib', 'host', 'backend', 'spawn.js'),
      ).href
      fs.writeFileSync(
        scriptFile,
        [
          "import fs from 'node:fs'",
          'const [, , gatePort, pidFile, controlFile] = process.argv',
          'const { spawnGatewayChild } = await import(' + JSON.stringify(spawnUrl) + ')',
          'const child = spawnGatewayChild(Number(gatePort))',
          'fs.writeFileSync(pidFile, JSON.stringify({ pid: child.pid }))',
          'setInterval(() => {',
          '  if (fs.existsSync(controlFile)) process.exit(0)',
          '}, 25)',
        ].join('\n'),
        'utf8',
      )
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        DSH_BLENDER_WORKDIR: workDir,
        DSH_HOME: path.join(homeDir, '.dsh'),
        DSH_BLENDER_HOME: homeDir,
      }
      delete env.DSH_BLENDER_TEST_NO_SPAWN
      delete env.DSH_BLENDER_PROFILE
      delete env.DSH_BLENDER_PROFILE_HOME
      delete env.DSH_BLENDER_SHARED_HOME
      delete env.DSH_BLENDER_GATEWAY_PORT
      delete env.DSH_BLENDER_HTTP_PORT
      delete env.DSH_HOST_ID
      const host = spawn(process.execPath, [scriptFile, String(port), pidFile, controlFile], {
        env,
        stdio: 'ignore',
        windowsHide: true,
      })
      let gatewayPid: number | null = null
      try {
        const health = await waitUntil(async () => {
          const response = await fetch('http://127.0.0.1:' + String(port) + '/health')
          if (!response.ok) return null
          return (await response.json()) as Record<string, unknown>
        }, 15000)
        expect(health?.ok).toBe(true)
        const pidDeadline = Date.now() + 5000
        while (Date.now() < pidDeadline && gatewayPid === null) {
          try {
            const parsed = JSON.parse(fs.readFileSync(pidFile, 'utf8')) as { pid?: number }
            if (typeof parsed.pid === 'number') gatewayPid = parsed.pid
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 50))
          }
        }
        expect(gatewayPid).toBeTypeOf('number')
        expect(gatewayPid).not.toBe(host.pid)
        if (mode === 'exit') {
          fs.writeFileSync(controlFile, 'exit', 'utf8')
          expect(await waitForHostExit(host, 5000)).toBe(true)
        } else {
          killPidBestEffort(host.pid!)
          expect(await waitForHostExit(host, 5000)).toBe(true)
        }
        expect(await waitForExit(gatewayPid!, 5000)).toBe(true)
        expect(await waitForPortBindable(port, 3000)).toBe(true)
      } finally {
        killPidBestEffort(host.pid ?? 0)
        if (gatewayPid !== null) killPidBestEffort(gatewayPid)
        try {
          fs.rmSync(root, { recursive: true, force: true })
        } catch {
          /* ignore */
        }
      }
    },
    25000,
  )

  it('restarts from the committed profile port after host crash and rebuilds shared record without sessions', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host-committed-port-'))
    const workDir = path.join(root, 'work')
    const profileHome = path.join(root, 'profile')
    const sharedHome = path.join(root, 'shared')
    fs.mkdirSync(workDir, { recursive: true })
    fs.mkdirSync(profileHome, { recursive: true })
    fs.mkdirSync(sharedHome, { recursive: true })
    const portA = await freePort()
    let portB = await freePort()
    while (portB === portA) portB = await freePort()
    const configFile = path.join(profileHome, 'dsh-blender.config.json')
    const scriptFile = path.join(root, 'host.mjs')
    const pidFile = path.join(root, 'host-child.json')
    const spawnUrl = pathToFileURL(
      path.resolve(process.cwd(), 'lib', 'host', 'backend', 'spawn.js'),
    ).href
    const portUrl = pathToFileURL(
      path.resolve(process.cwd(), 'lib', 'host', 'backend', 'index.js'),
    ).href
    fs.writeFileSync(
      scriptFile,
      [
        "import fs from 'node:fs'",
        'const [, , pidFile] = process.argv',
        'const { resolveEffectivePort } = await import(' + JSON.stringify(portUrl) + ')',
        'const { spawnGatewayChild } = await import(' + JSON.stringify(spawnUrl) + ')',
        'const resolved = resolveEffectivePort({ env: process.env, home: process.env.DSH_BLENDER_PROFILE_HOME })',
        'const child = spawnGatewayChild(resolved.port)',
        'fs.writeFileSync(pidFile, JSON.stringify({ pid: child.pid, port: resolved.port, source: resolved.source }))',
        'setInterval(() => {}, 1000)',
      ].join('\n'),
      'utf8',
    )
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DSH_BLENDER_WORKDIR: workDir,
      DSH_BLENDER_PROFILE_HOME: profileHome,
      DSH_BLENDER_PROFILE: 'work',
      DSH_BLENDER_SHARED_HOME: sharedHome,
    }
    delete env.DSH_BLENDER_HOME
    delete env.DSH_BLENDER_GATEWAY_PORT
    delete env.DSH_BLENDER_HTTP_PORT
    delete env.DSH_BLENDER_TEST_NO_SPAWN
    delete env.DSH_HOST_ID
    delete env.DSH_HOME

    const children: Array<{ host?: ReturnType<typeof spawn>; gatewayPid?: number }> = []
    const startOnce = async (port: number) => {
      fs.writeFileSync(configFile, JSON.stringify({ gatewayPort: port }, null, 2) + '\n')
      try {
        fs.rmSync(pidFile, { force: true })
      } catch {
        /* ignore */
      }
      const host = spawn(process.execPath, [scriptFile, pidFile], {
        env,
        stdio: 'ignore',
        windowsHide: true,
      })
      const slot: { host?: ReturnType<typeof spawn>; gatewayPid?: number } = { host }
      children.push(slot)
      const health = await waitUntil(async () => {
        const response = await fetch('http://127.0.0.1:' + String(port) + '/health')
        if (!response.ok) return null
        return (await response.json()) as Record<string, any>
      }, 15000)
      expect(health?.ok).toBe(true)
      let info: { pid?: number; port?: number; source?: string } = {}
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        try {
          info = JSON.parse(fs.readFileSync(pidFile, 'utf8')) as typeof info
          if (typeof info.pid === 'number') break
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
      }
      expect(info.port).toBe(port)
      expect(info.source).toBe('profile_config')
      slot.gatewayPid = info.pid
      expect(info.pid).toBeTypeOf('number')
      expect(info.pid).not.toBe(host.pid)
      // Shared runtime/owner record is rebuilt and no sessions are synthesized.
      const records = fs
        .readdirSync(path.join(sharedHome, 'runtime'))
        .filter((name) => name.startsWith('host-') && name.endsWith('.json'))
        .map((name) =>
          JSON.parse(fs.readFileSync(path.join(sharedHome, 'runtime', name), 'utf8')),
        )
      expect(records).toContainEqual(
        expect.objectContaining({ port, gatewayId: health!.gateway.gatewayId }),
      )
      const occupancy = await fetch('http://127.0.0.1:' + String(port) + '/lease', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-dsh-host-id': String(health!.gateway.hostId),
        },
        body: JSON.stringify({ action: 'switch_occupancy' }),
      })
      const occBody = (await occupancy.json()) as Record<string, any>
      expect(occBody.ok).toBe(true)
      expect(occBody.occupancy.sessions).toEqual([])
      expect(occBody.occupancy.counts).toEqual({ userGui: 0, virtualGui: 0, activePy: 0 })
      return { host, gatewayPid: info.pid!, health: health! }
    }
    try {
      const first = await startOnce(portA)
      // Simulate an abrupt host crash: only the host dies; the child must exit on
      // its parent-death watch, leaving no guard or listener behind.
      first.host.kill('SIGKILL')
      expect(await waitForHostExit(first.host, 5000)).toBe(true)
      expect(await waitForExit(first.gatewayPid, 6000)).toBe(true)
      expect(await waitForPortBindable(portA, 4000)).toBe(true)
      // Restart with the new committed profile port value.
      const second = await startOnce(portB)
      expect(second.gatewayPid).not.toBe(first.gatewayPid)
      second.host.kill('SIGKILL')
      expect(await waitForHostExit(second.host, 5000)).toBe(true)
      expect(await waitForExit(second.gatewayPid, 6000)).toBe(true)
      expect(await waitForPortBindable(portB, 4000)).toBe(true)
    } finally {
      for (const slot of children) {
        killPidBestEffort(slot.host?.pid ?? 0)
        if (slot.gatewayPid !== undefined) killPidBestEffort(slot.gatewayPid)
      }
      try {
        fs.rmSync(root, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
  }, 45000)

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
