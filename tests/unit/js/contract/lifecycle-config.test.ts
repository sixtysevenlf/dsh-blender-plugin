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
import { createRuntimeEnv } from '../../../../runtime/app-context.js'
import { describeConfig, loadConfig } from '../../../../runtime/config/load.js'
import * as backendPort from '../../../../src/host/backend/index.js'

const CFG = createRuntimeEnv().config
import { closedPort, startFakeBackend } from '../../../helpers/fake-backend.mjs'
import { createFakeContext } from '../../../helpers/fake-context'
import { pkgPath } from '../../../helpers/pkg'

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
    const d = describeConfig(CFG, {}, process.env)
    expect(CFG.addonHost).toBe('127.0.0.1')
    expect(CFG.addonPort).toBe(9876)
    expect(CFG.httpPort).toBe(29877)
    expect(CFG.gatewayPort).toBe(29877)
    expect(CFG.leaseTtlMs).toBe(600000)
    expect(CFG.workerPort).toBe(9879)
    expect(d.addon).toBe('127.0.0.1:9876')
    expect(d.http).toBe('127.0.0.1:29877')
    expect(d.gateway).toBe('127.0.0.1:29877')
    expect(d.leaseTtlMs).toBe(600000)
    expect(d.workerPort).toBe(9879)
  })

  it('uses 9877 only when the Gateway port is explicitly configured', () => {
    const code =
      'import(' +
      JSON.stringify(pathToFileURL(pkgPath('lib', 'runtime', 'app-context.js')).href) +
      ').then(m => console.log(JSON.stringify({ gateway: m.createRuntimeEnv().config.gatewayPort })))'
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
    expect(run({}).gateway).toBe(29877)
    expect(run({ DSH_BLENDER_GATEWAY_PORT: '9877' }).gateway).toBe(9877)
  })

  it('lets the command-line port override the summary only', () => {
    expect(describeConfig(CFG, { httpPort: 19999 }, process.env).http).toBe('127.0.0.1:19999')
    expect(describeConfig(CFG, {}, process.env).http).toBe('127.0.0.1:29877')
  })

  it('reads a config file when no environment override is present', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t14-config-'))
    const file = path.join(dir, 'dsh-t14-config.json')
    fs.writeFileSync(file, JSON.stringify({ httpPort: 19876, workerPort: 19877 }), 'utf8')
    try {
      const code =
        'import(' +
        JSON.stringify(pathToFileURL(pkgPath('lib', 'runtime', 'app-context.js')).href) +
        ').then(m => console.log(JSON.stringify({ http: m.createRuntimeEnv().config.httpPort, worker: m.createRuntimeEnv().config.workerPort })))'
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
      JSON.stringify(pathToFileURL(pkgPath('lib', 'runtime', 'app-context.js')).href) +
      ').then(m => console.log(JSON.stringify({ addon: m.createRuntimeEnv().config.addonPort, http: m.createRuntimeEnv().config.httpPort, ttl: m.createRuntimeEnv().config.leaseTtlMs })))'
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
      http: 29877,
      ttl: 600000,
    })
  })

  it('honors every DSH_BLENDER_* environment override', () => {
    const code =
      'import(' +
      JSON.stringify(pathToFileURL(pkgPath('lib', 'runtime', 'app-context.js')).href) +
      ').then(async m => { const c = m.createRuntimeEnv().config; const { describeConfig } = await import(' +
      JSON.stringify(pathToFileURL(pkgPath('lib', 'runtime', 'config', 'load.js')).href) +
      '); console.log(JSON.stringify({ cfg: { host: c.addonHost, addonPort: c.addonPort, httpPort: c.httpPort, leaseTtlMs: c.leaseTtlMs, workerPort: c.workerPort, holder: c.holder }, summary: describeConfig(c, {}, process.env) })) })'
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
    // The watchdog now belongs to src/supervisor.ts, so the plugin registers one
    // backend effect (stop) and must do that before any tool.
    const backend = f.events.indexOf('effect:dsh-blender-plugin: backend')
    const firstTool = f.events.findIndex((e) => e.startsWith('tool:'))
    expect(backend).toBeGreaterThanOrEqual(0)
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

describe('profile config layers', () => {
  it('reads only profile home config and never legacy user/shared layers', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-profile-config-'))
    try {
      const profileHome = path.join(root, '.dsh', 'dsh-blender', 'profiles', 'web-12345678')
      const dshHome = path.join(root, '.dsh')
      fs.mkdirSync(profileHome, { recursive: true })
      fs.mkdirSync(path.join(dshHome, 'dsh-blender'), { recursive: true })
      const profileConfigText = JSON.stringify({ addonPort: 9998, features: { dnn: true } })
      fs.writeFileSync(path.join(profileHome, 'dsh-blender.config.json'), profileConfigText)
      fs.writeFileSync(
        path.join(dshHome, 'dsh-blender', 'dsh-blender.config.json'),
        JSON.stringify({ addonPort: 1111 }),
      )
      const env = {
        DSH_HOME: dshHome,
        DSH_BLENDER_PROFILE_HOME: profileHome,
        DSH_BLENDER_SHARED_HOME: path.join(root, 'shared'),
        DSH_BLENDER_PROFILE: 'web',
      }
      const requested: string[] = []
      const loaded = loadConfig({
        env,
        home: profileHome,
        pkgRoot: pkgPath(''),
        readFile: (file) => {
          requested.push(file)
          if (file === path.join(profileHome, 'dsh-blender.config.json')) {
            return profileConfigText
          }
          throw new Error('ENOENT ' + file)
        },
        detectBlender: (() => ({ exe: null, from: 'test' })) as never,
      })
      expect(loaded.config.addonPort).toBe(9998)
      expect(loaded.config.features.dnn).toBe(true)
      expect(requested).not.toContain(path.join(os.homedir(), '.dsh', 'dsh-blender.config.json'))
      expect(requested).not.toContain(path.join(dshHome, 'dsh-blender', 'dsh-blender.config.json'))
      expect(loaded.config.source.home).toMatchObject({ source: 'profile' })
      const d: any = describeConfig(loaded.config, {}, env)
      expect(d.home).toMatchObject({
        path: profileHome,
        source: 'profile',
        profile: 'web',
        sharedRoot: path.resolve(path.join(root, 'shared')),
        legacy: false,
      })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('effective port resolution priority (4.1)', () => {
  function resolvePort(options: any): any {
    const fn = (backendPort as any).resolveEffectivePort
    expect(typeof fn).toBe('function')
    return fn(options)
  }

  function fixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-port-priority-'))
    const homedir = path.join(root, 'user')
    const dshHome = path.join(root, '.dsh')
    const profileHome = path.join(dshHome, 'dsh-blender', 'profiles', 'web-test')
    const pkgRoot = path.join(root, 'pkg')
    const explicitFile = path.join(root, 'explicit.json')
    fs.mkdirSync(profileHome, { recursive: true })
    fs.mkdirSync(pkgRoot, { recursive: true })
    const env = {
      DSH_HOME: dshHome,
      DSH_BLENDER_PROFILE_HOME: profileHome,
      DSH_BLENDER_PROFILE: 'web',
    } as NodeJS.ProcessEnv
    const profileConfig = path.join(profileHome, 'dsh-blender.config.json')
    const packageConfig = path.join(pkgRoot, 'dsh-blender.config.json')
    return {
      root,
      homedir,
      dshHome,
      profileHome,
      pkgRoot,
      explicitFile,
      env,
      profileConfig,
      packageConfig,
    }
  }

  it('applies env > env_alias > plugin > explicit file > profile config > package config > default', () => {
    const f = fixture()
    try {
      fs.writeFileSync(f.packageConfig, JSON.stringify({ gatewayPort: 41006 }))
      fs.writeFileSync(f.profileConfig, JSON.stringify({ gatewayPort: 41005 }))
      fs.writeFileSync(f.explicitFile, JSON.stringify({ gatewayPort: 41004 }))
      const base = { homedir: f.homedir, pkgRoot: f.pkgRoot, home: f.profileHome }
      const env = (extra: Record<string, string>) => ({ ...f.env, ...extra })

      expect(
        resolvePort({
          ...base,
          env: env({
            DSH_BLENDER_GATEWAY_PORT: '41001',
            DSH_BLENDER_HTTP_PORT: '41002',
            DSH_BLENDER_CONFIG: f.explicitFile,
          }),
          explicitPort: 41003,
        }),
      ).toMatchObject({ port: 41001, source: 'env', locked: true })

      expect(
        resolvePort({
          ...base,
          env: env({ DSH_BLENDER_HTTP_PORT: '41002', DSH_BLENDER_CONFIG: f.explicitFile }),
          explicitPort: 41003,
        }),
      ).toMatchObject({ port: 41002, source: 'env_alias', locked: true })

      expect(
        resolvePort({
          ...base,
          env: env({ DSH_BLENDER_CONFIG: f.explicitFile }),
          explicitPort: 41003,
        }),
      ).toMatchObject({ port: 41003, source: 'plugin', locked: true })

      expect(
        resolvePort({ ...base, env: env({ DSH_BLENDER_CONFIG: f.explicitFile }) }),
      ).toMatchObject({ port: 41004, source: 'config_file', locked: true })

      expect(resolvePort({ ...base, env: env({}) })).toMatchObject({
        port: 41005,
        source: 'profile_config',
        locked: false,
      })

      fs.rmSync(f.profileConfig, { force: true })
      expect(resolvePort({ ...base, env: env({}) })).toMatchObject({
        port: 41006,
        source: 'package_default',
        locked: false,
      })

      fs.rmSync(f.packageConfig, { force: true })
      expect(resolvePort({ ...base, env: env({}) })).toMatchObject({
        port: 29877,
        source: 'default',
        locked: false,
      })
    } finally {
      fs.rmSync(f.root, { recursive: true, force: true })
    }
  })

  it('accepts compat httpPort in explicit, profile and package layers', () => {
    const f = fixture()
    try {
      fs.writeFileSync(f.packageConfig, JSON.stringify({ httpPort: 41009 }))
      fs.writeFileSync(f.profileConfig, JSON.stringify({ httpPort: 41007 }))
      fs.writeFileSync(f.explicitFile, JSON.stringify({ httpPort: 41008 }))
      const base = { homedir: f.homedir, pkgRoot: f.pkgRoot, home: f.profileHome }
      expect(resolvePort({ ...base, env: f.env })).toMatchObject({
        port: 41007,
        source: 'profile_config',
      })
      expect(
        resolvePort({ ...base, env: { ...f.env, DSH_BLENDER_CONFIG: f.explicitFile } }),
      ).toMatchObject({ port: 41008, source: 'config_file', locked: true })
      fs.rmSync(f.profileConfig, { force: true })
      expect(resolvePort({ ...base, env: f.env })).toMatchObject({
        port: 41009,
        source: 'package_default',
      })
    } finally {
      fs.rmSync(f.root, { recursive: true, force: true })
    }
  })

  it('only accepts explicit plugin port as a 1..65535 integer source', () => {
    const f = fixture()
    try {
      fs.writeFileSync(f.profileConfig, JSON.stringify({ gatewayPort: 41005 }))
      const base = { homedir: f.homedir, pkgRoot: f.pkgRoot, home: f.profileHome, env: f.env }
      for (const invalid of [0, 65536, 1.5, NaN, -1, '41003']) {
        expect(resolvePort({ ...base, explicitPort: invalid })).toMatchObject({
          port: 41005,
          source: 'profile_config',
          locked: false,
        })
      }
      expect(resolvePort({ ...base, explicitPort: 1 })).toMatchObject({
        port: 1,
        source: 'plugin',
        locked: true,
      })
      expect(resolvePort({ ...base, explicitPort: 65535 })).toMatchObject({
        port: 65535,
        source: 'plugin',
        locked: true,
      })
    } finally {
      fs.rmSync(f.root, { recursive: true, force: true })
    }
  })

  it('ignores port/listen keys in old user and old shared configs before and after migration', () => {
    const f = fixture()
    try {
      const oldUser = path.join(f.homedir, '.dsh', 'dsh-blender.config.json')
      const oldShared = path.join(f.dshHome, 'dsh-blender', 'dsh-blender.config.json')
      fs.mkdirSync(path.dirname(oldUser), { recursive: true })
      fs.mkdirSync(path.dirname(oldShared), { recursive: true })
      fs.writeFileSync(oldUser, JSON.stringify({ gatewayPort: 42001, httpPort: 42001 }))
      fs.writeFileSync(oldShared, JSON.stringify({ gatewayPort: 42002, httpPort: 42003 }))
      fs.writeFileSync(f.packageConfig, JSON.stringify({ gatewayPort: 42004 }))
      const base = { homedir: f.homedir, pkgRoot: f.pkgRoot, home: f.profileHome }
      expect(resolvePort({ ...base, env: f.env })).toMatchObject({
        port: 42004,
        source: 'package_default',
      })
      // A marker (completed migration) plus a migrated profile config without
      // ports still does not expose old config ports.
      fs.writeFileSync(
        path.join(f.profileHome, '.dsh-blender-config-migration.json'),
        JSON.stringify({
          version: 1,
          completedAt: 1,
          sources: [],
          ignoredPortKeys: [],
          ignoredKeys: [],
        }),
      )
      fs.writeFileSync(f.profileConfig, JSON.stringify({ features: { dnn: true } }))
      expect(resolvePort({ ...base, env: f.env })).toMatchObject({
        port: 42004,
        source: 'package_default',
      })
      // Legacy fallback and explicit home also only read package + explicit layer.
      expect(
        resolvePort({
          homedir: f.homedir,
          pkgRoot: f.pkgRoot,
          home: path.join(f.dshHome, 'dsh-blender'),
          env: { DSH_HOME: f.dshHome },
        }),
      ).toMatchObject({ port: 42004, source: 'package_default' })
      expect(
        resolvePort({
          homedir: f.homedir,
          pkgRoot: f.pkgRoot,
          home: path.join(f.root, 'explicit-home'),
          env: { ...f.env, DSH_BLENDER_HOME: path.join(f.root, 'explicit-home') },
        }),
      ).toMatchObject({ port: 42004, source: 'package_default' })
    } finally {
      fs.rmSync(f.root, { recursive: true, force: true })
    }
  })

  it('rejects invalid port values in config files and falls back to the next layer', () => {
    const f = fixture()
    try {
      fs.writeFileSync(f.packageConfig, JSON.stringify({ gatewayPort: 41006 }))
      fs.writeFileSync(f.profileConfig, JSON.stringify({ gatewayPort: 70000 }))
      fs.writeFileSync(f.explicitFile, JSON.stringify({ httpPort: 'not-a-port' }))
      expect(
        resolvePort({
          homedir: f.homedir,
          pkgRoot: f.pkgRoot,
          home: f.profileHome,
          env: { ...f.env, DSH_BLENDER_CONFIG: f.explicitFile },
        }),
      ).toMatchObject({ port: 41006, source: 'package_default' })
    } finally {
      fs.rmSync(f.root, { recursive: true, force: true })
    }
  })

  it('leaves plugin schema port optional without a startup default', () => {
    const schema = plugin.Config as unknown as (input: unknown) => Record<string, unknown>
    const parsed = schema({})
    expect(parsed.port).toBeUndefined()
    expect(schema({ port: 41001 }).port).toBe(41001)
  })
})
