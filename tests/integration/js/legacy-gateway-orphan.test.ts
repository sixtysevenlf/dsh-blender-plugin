/** Issue #152: a real v3.0.6-shaped detached orphan must be replaced, never adopted by the current host. */
import { afterEach, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as plugin from '../../../src/index'
import { freePort } from '../../helpers/backend'
import { createFakeContext } from '../../helpers/fake-context'
import { GATEWAY_PATH } from '../../../src/constants.js'
import { createSupervisor } from '../../../src/supervisor.js'
import { productionDeps } from '../../../src/host/supervisor-wiring.js'
import { createGatewayClient } from '../../../src/gateway-client/index.js'

const closers: Array<() => void> = []
const livePids = new Set<number>()
const windowsOnly = process.platform === 'win32' ? describe : describe.skip

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitUntil<T>(fn: () => Promise<T | null>, timeoutMs: number): Promise<T | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await fn().catch(() => null)
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return null
}

async function waitGone(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!alive(pid)) return true
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return !alive(pid)
}

function killBestEffort(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL')
  } catch {}
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      })
    } catch {}
  }
}

afterEach(() => {
  for (const pid of livePids) killBestEffort(pid)
  livePids.clear()
  while (closers.length) {
    try {
      closers.pop()!()
    } catch {}
  }
})

windowsOnly('legacy Gateway orphan retirement (real Windows processes)', () => {
  it('replaces a verified detached v3.0.6 orphan with a current owned Gateway', async () => {
    const previousNoSpawn = process.env.DSH_BLENDER_TEST_NO_SPAWN
    delete process.env.DSH_BLENDER_TEST_NO_SPAWN
    closers.push(() => {
      if (previousNoSpawn === undefined) delete process.env.DSH_BLENDER_TEST_NO_SPAWN
      else process.env.DSH_BLENDER_TEST_NO_SPAWN = previousNoSpawn
    })
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-legacy-orphan-'))
    const fixture = path.join(root, 'legacy-backend.mjs')
    const launcher = path.join(root, 'old-host.mjs')
    const infoPath = path.join(root, 'legacy.json')
    fs.writeFileSync(
      fixture,
      [
        "import http from 'node:http'",
        "import fs from 'node:fs'",
        'const info = process.argv[2]',
        'const port = Number(process.argv[process.argv.indexOf("--port") + 1])',
        "const server = http.createServer((req, res) => { if (req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, backend: { pid: process.pid, rssMB: 1, uptimeMs: 10 } })); return } res.writeHead(404); res.end() })",
        "server.listen(port, '127.0.0.1', () => fs.writeFileSync(info, JSON.stringify({ pid: process.pid, parentPid: process.ppid, port })))",
        'setInterval(() => {}, 1 << 30)',
      ].join('\n'),
    )
    fs.writeFileSync(
      launcher,
      [
        "import { spawn } from 'node:child_process'",
        'const child = spawn(process.execPath, process.argv.slice(2), { detached: true, stdio: "ignore", windowsHide: true })',
        'child.unref()',
      ].join('\n'),
    )
    const port = await freePort()
    const legacyEntry = path.join(path.dirname(GATEWAY_PATH), 'server.js')
    // The extra legacy entry token gives the fixture the same argv identity as a real 3.0.6 backend.
    const launched = spawnSync(
      process.execPath,
      [launcher, fixture, infoPath, legacyEntry, '--port', String(port)],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 },
    )
    expect(launched.status).toBe(0)
    const info = await waitUntil(async () => {
      const parsed = JSON.parse(fs.readFileSync(infoPath, 'utf8')) as {
        pid: number
        parentPid: number
        port: number
      }
      return parsed.pid > 0 ? parsed : null
    }, 5000)
    expect(info).not.toBeNull()
    const oldPid = info!.pid
    livePids.add(oldPid)
    expect(alive(info!.parentPid)).toBe(false)
    expect(info!.port).toBe(port)
    const legacyHealth = (await (
      await fetch('http://127.0.0.1:' + String(port) + '/health')
    ).json()) as Record<string, any>
    expect(legacyHealth.gateway).toBeUndefined()
    expect(legacyHealth.backend.pid).toBe(oldPid)
    const fake = createFakeContext()
    closers.push(() => fake.dispose())
    plugin.apply(fake.ctx, { autoStart: true, tui: false, port })
    let lastSeen: unknown = null
    const health = await waitUntil(async () => {
      const response = await fetch('http://127.0.0.1:' + String(port) + '/health')
      if (!response.ok) return null
      const body = (await response.json()) as Record<string, any>
      lastSeen = {
        ok: body.ok,
        keys: Object.keys(body),
        gateway: body.gateway,
        backendPid: body.backend?.pid,
      }
      return typeof body.gateway?.pid === 'number' ? body : null
    }, 8000)
    expect(health?.gateway?.pid, JSON.stringify(lastSeen)).toBeTypeOf('number')
    const newPid = health!.gateway.pid as number
    livePids.add(newPid)
    expect(newPid).not.toBe(oldPid)
    expect(await waitGone(oldPid, 3000)).toBe(true)
    livePids.delete(oldPid)
    expect(health!.gateway.hostId).toBeTruthy()
    fake.dispose()
    expect(await waitGone(newPid, 8000)).toBe(true)
    livePids.delete(newPid)
    const closed = await waitUntil(async () => {
      try {
        await fetch('http://127.0.0.1:' + String(port) + '/health')
        return null
      } catch {
        return true
      }
    }, 5000)
    expect(closed).toBe(true)
    fs.rmSync(root, { recursive: true, force: true })
  }, 30000)

  it('fails closed and preserves the legacy backend while its creator is still alive', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-legacy-owned-'))
    const fixture = path.join(root, 'legacy-backend.mjs')
    const infoPath = path.join(root, 'legacy.json')
    fs.writeFileSync(
      fixture,
      [
        "import http from 'node:http'",
        "import fs from 'node:fs'",
        'const info = process.argv[2]',
        'const port = Number(process.argv[process.argv.indexOf("--port") + 1])',
        "const server = http.createServer((req, res) => { if (req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, backend: { pid: process.pid, rssMB: 1, uptimeMs: 10 } })); return } res.writeHead(404); res.end() })",
        "server.listen(port, '127.0.0.1', () => fs.writeFileSync(info, JSON.stringify({ pid: process.pid, parentPid: process.ppid, port })))",
        'setInterval(() => {}, 1 << 30)',
      ].join('\n'),
    )
    const port = await freePort()
    const legacyEntry = path.join(path.dirname(GATEWAY_PATH), 'server.js')
    // Direct child of this live test host: it has the legacy argv identity but is NOT an orphan.
    const child = spawn(
      process.execPath,
      [fixture, infoPath, legacyEntry, '--port', String(port)],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      },
    )
    child.unref()
    if (child.pid) livePids.add(child.pid)
    try {
      const info = await waitUntil(async () => {
        const parsed = JSON.parse(fs.readFileSync(infoPath, 'utf8')) as {
          pid: number
          parentPid: number
          port: number
        }
        return parsed.pid > 0 ? parsed : null
      }, 5000)
      expect(info).not.toBeNull()
      const oldPid = info!.pid
      livePids.add(oldPid)
      expect(info!.parentPid).toBe(process.pid)
      let client: ReturnType<typeof createGatewayClient> | null = null
      const deps = productionDeps(port, () => client)
      client = createGatewayClient({ baseUrl: 'http://127.0.0.1:' + String(port) })
      const supervisor = createSupervisor(deps)
      const result = await supervisor.ensureReady()
      expect(result.ok).toBe(false)
      expect(result.failure).toMatchObject({
        code: 'GATEWAY_IN_USE',
        stage: 'config',
        evidence: {
          port,
          legacyRetirement: {
            code: 'legacy_owner_alive',
            evidence: { pid: oldPid, parentPid: process.pid },
          },
        },
      })
      expect(alive(oldPid)).toBe(true)
      const health = (await (
        await fetch('http://127.0.0.1:' + String(port) + '/health')
      ).json()) as Record<string, any>
      expect(health.gateway).toBeUndefined()
      expect(health.backend.pid).toBe(oldPid)
      await supervisor.stop()
      expect(alive(oldPid)).toBe(true)
      livePids.delete(oldPid)
      killBestEffort(oldPid)
      expect(await waitGone(oldPid, 5000)).toBe(true)
    } finally {
      if (child.pid) killBestEffort(child.pid)
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 45000)
})
