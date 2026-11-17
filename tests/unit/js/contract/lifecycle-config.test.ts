import { describe, expect, it } from 'vitest'
import * as plugin from '../../../../src/index'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import {
  decideStart,
  probeTcp,
  probeHttp,
  waitHttp,
} from '../../../../shared/platform/http-probe.js'
import { CFG, describeConfig } from '../../../../runtime/config.js'
import { closedPort, startFakeBackend } from '../../../helpers/fake-backend.mjs'
import { createFakeContext } from '../../../helpers/fake-context'
import { pkgPath } from '../../../helpers/pkg'

function readTree(dir: string, ext: string): string {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .map((entry) => {
      const full = path.join(dir, entry.name)
      return entry.isDirectory()
        ? readTree(full, ext)
        : entry.name.endsWith(ext)
          ? fs.readFileSync(full, 'utf8')
          : ''
    })
    .join('\n')
}
const indexSource = readTree(pkgPath('src'), '.ts')
const engineSource = [
  readTree(pkgPath('runtime', 'execution', 'workers'), '.ts'),
  readTree(pkgPath('runtime', 'core', 'engine'), '.ts'),
].join('\n')
const addonSource = readTree(pkgPath('blender', 'addon', 'dsh_blender_bridge'), '.py')
const gatewayLifecycleSource = readTree(pkgPath('runtime', 'gateway'), '.ts')

describe('backend start decision table', () => {
  it('prefers a listening port over a stale child handle', () => {
    expect(decideStart({ portUp: true, childAlive: false })).toBe('already-running')
    expect(decideStart({ portUp: true, childAlive: true })).toBe('already-running')
    expect(decideStart({ portUp: false, childAlive: true })).toBe('stale-handle')
    expect(decideStart({ portUp: false, childAlive: false })).toBe('spawn')
  })

  it('probes TCP and HTTP with bounded timeouts', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(200)
      res.end('ok')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address() as any
    try {
      expect(await probeTcp('127.0.0.1', addr.port, 500)).toBe(true)
      expect(await probeHttp('http://127.0.0.1:' + addr.port + '/health', 500)).toBe(true)
      expect(await waitHttp('http://127.0.0.1:' + addr.port + '/health', 1500, 50)).toBe(true)
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
    const dead = await closedPort()
    expect(await probeTcp('127.0.0.1', dead, 200)).toBe(false)
    expect(await probeHttp('http://127.0.0.1:' + dead + '/health', 200)).toBe(false)
    expect(await waitHttp('http://127.0.0.1:' + dead + '/health', 150, 50)).toBe(false)
  })
})

describe('configuration contract', () => {
  it('defaults allowVirtualGui to false in the plugin schema', () => {
    const schema = plugin.Config as unknown as (input: unknown) => { allowVirtualGui: boolean }
    expect(schema({}).allowVirtualGui).toBe(false)
  })

  it('publishes the documented defaults', () => {
    const d = describeConfig()
    expect(CFG.addonHost).toBe('127.0.0.1')
    expect(CFG.addonPort).toBe(9876)
    expect(CFG.httpPort).toBe(39877)
    expect(CFG.gatewayPort).toBe(39877)
    expect(CFG.leaseTtlMs).toBe(600000)
    expect(CFG.workerPort).toBe(9879)
    expect(d.addon).toBe('127.0.0.1:9876')
    expect(d.http).toBe('127.0.0.1:39877')
    expect(d.gateway).toBe('127.0.0.1:39877')
    expect(d.leaseTtlMs).toBe(600000)
    expect(d.workerPort).toBe(9879)
  })

  it('uses 9877 only when the Gateway port is explicitly configured', () => {
    const code =
      'import(' +
      JSON.stringify(pathToFileURL(pkgPath('lib', 'runtime', 'config.js')).href) +
      ').then(m => console.log(JSON.stringify({ gateway: m.CFG.gatewayPort })))'
    const run = (extra: Record<string, string>) =>
      JSON.parse(
        execFileSync(process.execPath, ['--input-type=module', '-e', code], {
          encoding: 'utf8',
          env: {
            ...process.env,
            DSH_BLENDER_CONFIG: pkgPath('tmp', 'does-not-exist.json'),
            ...extra,
          },
        })
          .trim()
          .split('\n')
          .pop()!,
      )
    expect(run({}).gateway).toBe(39877)
    expect(run({ DSH_BLENDER_GATEWAY_PORT: '9877' }).gateway).toBe(9877)
  })

  it('lets the command-line port override the summary only', () => {
    expect(describeConfig({ httpPort: 19999 }).http).toBe('127.0.0.1:19999')
    expect(describeConfig().http).toBe('127.0.0.1:39877')
  })

  it('reads a config file when no environment override is present', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t14-config-'))
    const file = path.join(dir, 'dsh-t14-config.json')
    fs.writeFileSync(file, JSON.stringify({ httpPort: 19876, workerPort: 19877 }), 'utf8')
    try {
      const code =
        'import(' +
        JSON.stringify(pathToFileURL(pkgPath('lib', 'runtime', 'config.js')).href) +
        ').then(m => console.log(JSON.stringify({ http: m.CFG.httpPort, worker: m.CFG.workerPort })))'
      const raw = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
        encoding: 'utf8',
        env: { ...process.env, DSH_BLENDER_CONFIG: file },
      })
      expect(JSON.parse(raw.trim().split('\n').pop()!)).toEqual({ http: 19876, worker: 19877 })
    } finally {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch (e) {}
    }
  })

  it('falls back to defaults for invalid numeric overrides', () => {
    const code =
      'import(' +
      JSON.stringify(pathToFileURL(pkgPath('lib', 'runtime', 'config.js')).href) +
      ').then(m => console.log(JSON.stringify({ addon: m.CFG.addonPort, http: m.CFG.httpPort, ttl: m.CFG.leaseTtlMs })))'
    const raw = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
      encoding: 'utf8',
      env: {
        ...process.env,
        DSH_BLENDER_CONFIG: pkgPath('tmp', 'does-not-exist.json'),
        DSH_BLENDER_ADDON_PORT: 'not-a-port',
        DSH_BLENDER_HTTP_PORT: '-1',
        DSH_BLENDER_LEASE_TTL_MS: 'NaN',
      },
    })
    expect(JSON.parse(raw.trim().split('\n').pop()!)).toEqual({
      addon: 9876,
      http: 39877,
      ttl: 600000,
    })
  })

  it('honors every DSH_BLENDER_* environment override', () => {
    const code =
      'import(' +
      JSON.stringify(pathToFileURL(pkgPath('lib', 'runtime', 'config.js')).href) +
      ').then(m => console.log(JSON.stringify({ cfg: { host: m.CFG.addonHost, addonPort: m.CFG.addonPort, httpPort: m.CFG.httpPort, leaseTtlMs: m.CFG.leaseTtlMs, workerPort: m.CFG.workerPort, holder: m.CFG.holder }, summary: m.describeConfig() })))'
    const raw = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
      encoding: 'utf8',
      env: {
        ...process.env,
        DSH_BLENDER_CONFIG: pkgPath('tmp', 'does-not-exist.json'),
        DSH_BLENDER_ADDON_HOST: '127.0.0.2',
        DSH_BLENDER_ADDON_PORT: '19996',
        DSH_BLENDER_HTTP_PORT: '19995',
        DSH_BLENDER_LEASE_TTL_MS: '1234',
        DSH_BLENDER_WORKER_PORT: '19994',
        DSH_BLENDER_HOLDER: 'test-holder',
      },
    })
    const out = JSON.parse(raw.trim().split('\n').pop()!)
    expect(out.cfg).toMatchObject({
      host: '127.0.0.2',
      addonPort: 19996,
      httpPort: 19995,
      leaseTtlMs: 1234,
      workerPort: 19994,
      holder: 'test-holder',
    })
    expect(out.summary.addon).toBe('127.0.0.2:19996')
    expect(out.summary.http).toBe('127.0.0.1:19995')
  })
})

describe('backend lifecycle operations', () => {
  it('keeps v2.6.2 apply order: lifecycle effects before the 6 tools', () => {
    const f = createFakeContext()
    plugin.apply(f.ctx, { autoStart: false, tui: false, port: 9898 })
    const watchdog = f.events.indexOf('effect:dsh-blender-plugin: watchdog')
    const backend = f.events.indexOf('effect:dsh-blender-plugin: backend')
    const firstTool = f.events.findIndex((e) => e.startsWith('tool:'))
    expect(watchdog).toBeGreaterThanOrEqual(0)
    expect(backend).toBeGreaterThan(watchdog)
    expect(firstTool).toBeGreaterThan(backend)
    f.dispose()
  })

  it('re-registers all 6 tools after a host dispose and reload', () => {
    const first = createFakeContext()
    plugin.apply(first.ctx, { autoStart: false, tui: false, port: 9898 })
    expect(first.tools).toHaveLength(6)
    first.dispose()
    const second = createFakeContext()
    plugin.apply(second.ctx, { autoStart: false, tui: false, port: 9898 })
    expect(second.tools).toHaveLength(6)
    second.dispose()
  })

  it('reports Gateway health through blender_session status and doctor', async () => {
    const backend = await startFakeBackend()
    const f = createFakeContext()
    plugin.apply(f.ctx, { autoStart: false, tui: false, port: backend.port })
    const session = f.tools.find((t) => t.name === 'blender_session')!
    try {
      const status = await (session.execute as any)({ action: 'status' }, {})
      expect(status.text).toContain('SESSION status')
      const doctor = await (session.execute as any)({ action: 'doctor' }, {})
      expect(doctor.text).toContain('SESSION doctor · ok=true')
    } finally {
      f.dispose()
      await backend.close()
    }
  }, 15000)
})

describe('lifecycle source contract', () => {
  it('keeps the watchdog cadence and two-miss threshold without a global lease renewal', () => {
    expect(indexSource).toContain('setInterval')
    expect(indexSource).toContain('15000')
    expect(indexSource).toContain('probeMisses >= 2')
    expect(indexSource).not.toContain('renewOnly')
    expect(indexSource).toContain('SIGKILL')
    expect(indexSource).toContain('backend')
  })

  it('reaps idle workers after the 15 minute default', () => {
    expect(engineSource).toContain('DSH_WORKER_TTL_MS')
    expect(engineSource).toContain('900000')
    expect(engineSource).toContain('workerReaper')
  })

  it('stops the addon server and removes handlers on unregister', () => {
    expect(addonSource).toContain('def unregister():')
    expect(addonSource).toContain('bpy.types.dshbb_server.stop()')
    expect(addonSource).toContain('unregister_activity_handlers()')
  })

  it('fails closed on an occupied Gateway port and cleans up on SIGTERM', () => {
    expect(gatewayLifecycleSource).toContain("code === 'EADDRINUSE'")
    expect(gatewayLifecycleSource).toContain('GATEWAY_IN_USE')
    expect(gatewayLifecycleSource).toContain('port_conflict')
    expect(gatewayLifecycleSource).toContain("process.once('SIGTERM', shutdown)")
    expect(gatewayLifecycleSource).toContain('stopGateway(app)')
  })
})
