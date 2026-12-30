import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pkgPath, PKG_ROOT } from '../../helpers/pkg'
import { ensureBuild } from '../../helpers/ensure-build'
import {
  OFFLINE_CACHE_ENV,
  prepareOfflineDependencyCache,
  requirePreparedOfflineCache,
} from '../../../scripts/checks/install-smoke-contract.mjs'

ensureBuild()
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t14-pack-'))
const rootPkg = JSON.parse(fs.readFileSync(pkgPath('package.json'), 'utf8'))
const EXPECTED_RUNTIME_DEPENDENCIES: Record<string, string> = {
  '@napi-rs/keyring': '2.1.3',
  pino: '10.4.0',
  'pino-roll': '4.0.0',
  'prom-client': '15.1.3',
}
const INSTALLED_LOGGER_PROBE = `
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const installed = process.env.SMOKE_INSTALLED
const logDir = process.env.SMOKE_LOG_DIR
const { createLocalLogger } = await import(
  pathToFileURL(path.join(installed, 'lib', 'shared', 'observability', 'logger.js')).href
)
const logger = createLocalLogger({ service: 'smoke', dir: logDir, level: 'info', readyTimeoutMs: 10000 })
if (!(await logger.whenReady(10000)))
  throw new Error('installed logger not ready: ' + JSON.stringify(logger.status()))
logger.info('smoke_logger_jsonl', { check: 'installed-cwd' })
if (!(await logger.flush(5000)))
  throw new Error('installed logger flush failed: ' + JSON.stringify(logger.status()))
await logger.close(5000)
console.log(JSON.stringify({ logDir, cwd: process.cwd() }))
`
/**
 * Environment for the child npm. Strip every inherited npm_config_* /
 * npm_lifecycle_* entry: when the whole suite runs under `npm test`, npm
 * exports npm config with BOTH cases (NPM_CONFIG_CACHE="..." and
 * npm_config_cache="..."). Spreading process.env then keeps the uppercase
 * value, and on Windows (case-insensitive environment) the inherited default
 * cache wins over the per-test cache override -> EPERM on the user profile.
 */
function npmEnvFor(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    const lower = key.toLowerCase()
    if (lower.startsWith('npm_config_') || lower.startsWith('npm_lifecycle_')) continue
    env[key] = value
  }
  return { ...env, ...extra }
}

function nodeEnvFor(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toLowerCase() === 'node_path') continue
    env[key] = value
  }
  return { ...env, ...extra }
}

function readInstalledDependency(
  name: string,
  requireFromInstalled: NodeRequire,
  appRoot: string,
): { entry: string; pkg: any } {
  const entry = requireFromInstalled.resolve(name)
  expect(fs.existsSync(entry), name + ' entry').toBe(true)
  const resolvedApp = path.resolve(appRoot)
  expect(path.resolve(entry).startsWith(resolvedApp + path.sep), name + ' resolves in app').toBe(
    true,
  )
  let dir = path.dirname(entry)
  let pkg: any = null
  while (path.resolve(dir).startsWith(resolvedApp)) {
    const candidate = path.join(dir, 'package.json')
    if (fs.existsSync(candidate)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'))
        if (parsed && parsed.name === name) {
          pkg = parsed
          break
        }
      } catch {
        // keep walking to the dependency package metadata
      }
    }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  expect(pkg, name + ' package metadata').toBeTruthy()
  return { entry, pkg }
}

const configuredOfflineCache = process.env[OFFLINE_CACHE_ENV]?.trim()
const offlineCache = configuredOfflineCache
  ? requirePreparedOfflineCache(configuredOfflineCache)
  : prepareOfflineDependencyCache(path.join(tmpRoot, 'offline-npm-cache')).cacheDir

const npmEnv = npmEnvFor({
  TEMP: tmpRoot,
  TMP: tmpRoot,
  // Dedicated registry cache holding the pinned keyring packuments/tarballs;
  // never trust a developer/default cache and never contact the network offline.
  npm_config_cache: offlineCache,
  npm_config_offline: 'true',
  npm_config_audit: 'false',
  npm_config_fund: 'false',
  npm_config_ignore_scripts: 'true',
  npm_config_legacy_peer_deps: 'true',
})

function npm(args: string[]): string {
  return execFileSync('npm', args, {
    cwd: PKG_ROOT,
    env: npmEnv,
    encoding: 'utf8',
    shell: true,
    // Temporary watch period: npm update-notifier can hold a Windows runner past 60s.
    timeout: 120000,
  })
}

function packMeta(raw: string): any {
  const start = raw.search(/[[{]/)
  const parsed = JSON.parse(raw.slice(start))
  return Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0]
}

afterAll(() => {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  } catch (e) {}
})

describe('npm package install contract', () => {
  it('packs only the allowlisted runtime, addon, skills, and vendor assets', () => {
    const outDir = path.join(tmpRoot, 'pack')
    fs.mkdirSync(outDir, { recursive: true })
    const raw = npm(['pack', '--json', '--pack-destination', outDir])
    const meta = packMeta(raw)
    expect(meta.name).toBe('dsh-blender-plugin')
    expect(meta.version).toBe(JSON.parse(fs.readFileSync(pkgPath('package.json'), 'utf8')).version)
    const files = meta.files.map((f: any) => f.path)
    expect(files).toContain('lib/index.js')
    expect(files).toContain('lib/runtime/gateway.js')
    expect(files).toContain('lib/runtime/catalog/index.js')
    expect(files).toContain('blender/addon/dsh_blender_bridge.zip')
    // npm auto-includes the addon docs next to the zip; declare them explicitly so
    // the tarball has no undeclared path.
    expect(files).toContain('blender/addon/README.md')
    expect(files).toContain('blender/addon/LICENSE')
    expect(files.filter((f: string) => f.startsWith('blender/addon/')).sort()).toEqual([
      'blender/addon/LICENSE',
      'blender/addon/README.md',
      'blender/addon/dsh_blender_bridge.zip',
    ])
    expect(files.filter((f: string) => f.endsWith('.zip'))).toEqual([
      'blender/addon/dsh_blender_bridge.zip',
    ])
    expect(files).toContain('package.json')
    expect(files).toContain('icon.svg')
    expect(files).toContain('lib/client.js')
    expect(files).toContain('lib/client.js.map')
    expect(files).toContain('lib/runtime/tripo/module.js')
    expect(files).toContain('lib/runtime/tripo/os-keyring-vault.js')
    expect(files).toContain('lib/runtime/tripo/capabilities.generated.js')
    expect(files).toContain('lib/runtime/diagnostics/cli.js')
    expect(files).toContain('runtime/vision/worker/main.py')
    expect(files).toContain('runtime/vision/requirements.lock')
    expect(files).toContain('runtime/vision/assets/GPU-DIY.md')
    // vendor/ is gitignored and staged only by the Windows helper build; assert it
    // when present, and keep the allowlist assertion in addon-pack.test.ts.
    if (fs.existsSync(pkgPath('vendor/win-hidden-desktop/dsh-blender-hidden-desktop.exe'))) {
      expect(files).toContain('vendor/win-hidden-desktop/dsh-blender-hidden-desktop.exe')
      expect(files).toContain('vendor/win-hidden-desktop/build.json')
    }
    expect(files.some((f: string) => f.startsWith('skills/'))).toBe(true)
    expect(files.some((f: string) => f.startsWith('docs/'))).toBe(false)
    expect(files.some((f: string) => f.startsWith('tests/'))).toBe(false)
    expect(files.some((f: string) => f.startsWith('src/'))).toBe(false)
    expect(files.some((f: string) => f.startsWith('contracts/'))).toBe(false)
    expect(files.some((f: string) => f.startsWith('lib/surfaces/web/'))).toBe(false)
    expect(files.some((f: string) => f.includes('client.next'))).toBe(false)
    expect(files.some((f: string) => f.endsWith('.tsbuildinfo'))).toBe(false)
    expect(files.some((f: string) => f.includes('ext/venv'))).toBe(false)
    expect(files.some((f: string) => f.includes('node_modules'))).toBe(false)
    expect(files.some((f: string) => f.includes('pkg.tgz'))).toBe(false)
    expect(files.some((f: string) => f.endsWith('.pyc'))).toBe(false)
    // runtime/source TypeScript must not ship; .d.ts declarations are allowed (package types).
    expect(files.some((f: string) => f.endsWith('.ts') && !f.endsWith('.d.ts'))).toBe(false)
    expect(files.some((f: string) => f.startsWith('runtime/') && /\.(?:ts|mts)$/.test(f))).toBe(
      false,
    )
    expect(files.some((f: string) => f.startsWith('runtime/') && f.endsWith('.py'))).toBe(true)
    expect(meta.size).toBeLessThan(10 * 1024 * 1024)
    expect(meta.entryCount).toBeGreaterThan(200)
  }, 120000)

  it('declares a square SVG plugin icon within the manager limits', () => {
    const pkg = JSON.parse(fs.readFileSync(pkgPath('package.json'), 'utf8')) as { icon?: string }
    expect(pkg.icon).toBe('./icon.svg')

    const icon = pkgPath('icon.svg')
    expect(fs.existsSync(icon)).toBe(true)
    expect(fs.statSync(icon).size).toBeLessThanOrEqual(256 * 1024)

    const svg = fs.readFileSync(icon, 'utf8')
    const viewBox = /viewBox="([^"]+)"/.exec(svg)
    expect(viewBox).not.toBeNull()
    const [minX, minY, width, height] = (viewBox as RegExpExecArray)[1].split(/\s+/).map(Number)
    expect({ minX, minY, width, height }).toEqual({ minX: 0, minY: 0, width: 256, height: 256 })
  })

  it('installs the tarball offline and exposes a syntax-valid entry point', () => {
    const outDir = path.join(tmpRoot, 'install-pack')
    fs.mkdirSync(outDir, { recursive: true })
    const raw = npm(['pack', '--json', '--pack-destination', outDir])
    const meta = packMeta(raw)
    const tgz = path.join(outDir, meta.filename)
    expect(fs.existsSync(tgz)).toBe(true)

    const app = path.join(tmpRoot, 'app')
    fs.mkdirSync(app, { recursive: true })
    npm([
      'install',
      '--prefix',
      app,
      '--no-audit',
      '--no-fund',
      '--ignore-scripts',
      '--legacy-peer-deps',
      '--offline',
      tgz,
    ])

    const unrelated = path.join(tmpRoot, 'unrelated-cwd')
    fs.mkdirSync(unrelated, { recursive: true })
    const installed = path.join(app, 'node_modules', 'dsh-blender-plugin')
    const pkg = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8'))
    expect(pkg.name).toBe('dsh-blender-plugin')
    expect(pkg.dependencies).toEqual(EXPECTED_RUNTIME_DEPENDENCIES)
    expect(pkg.dependencies?.['pino-pretty']).toBeUndefined()
    expect(pkg.devDependencies?.['pino-pretty']).toBe('13.2.0')
    expect(rootPkg.dependencies).toEqual(EXPECTED_RUNTIME_DEPENDENCIES)
    expect(rootPkg.dependencies?.['pino-pretty']).toBeUndefined()
    expect(rootPkg.devDependencies?.['pino-pretty']).toBe('13.2.0')
    const requireFromInstalled = createRequire(path.join(installed, 'package.json'))
    for (const [name, version] of Object.entries(EXPECTED_RUNTIME_DEPENDENCIES)) {
      const dependency = readInstalledDependency(name, requireFromInstalled, app)
      expect(dependency.pkg.name, name).toBe(name)
      expect(dependency.pkg.version, name).toBe(version)
    }
    const keyring = readInstalledDependency('@napi-rs/keyring', requireFromInstalled, app)
    const keyringDir = path.dirname(keyring.entry)
    const scopeDir = path.dirname(keyringDir)
    const nativePackages = fs.readdirSync(scopeDir).filter((name) => name.startsWith('keyring-'))
    expect(nativePackages.length).toBeGreaterThan(0)
    let nativeBinaryFound = false
    for (const name of nativePackages) {
      const nativeDir = path.join(scopeDir, name)
      const nativePkg = JSON.parse(fs.readFileSync(path.join(nativeDir, 'package.json'), 'utf8'))
      expect(nativePkg.name).toBe('@napi-rs/' + name)
      expect(nativePkg.version).toBe('2.1.3')
      if (fs.readdirSync(nativeDir).some((entry) => entry.endsWith('.node'))) {
        nativeBinaryFound = true
      }
    }
    expect(nativeBinaryFound).toBe(true)
    expect(fs.existsSync(path.join(app, 'node_modules', 'pino-pretty'))).toBe(false)
    expect(() => requireFromInstalled.resolve('pino-pretty')).toThrow()
    expect(fs.existsSync(path.join(installed, 'lib', 'index.js'))).toBe(true)
    expect(fs.existsSync(path.join(installed, 'lib', 'runtime', 'gateway.js'))).toBe(true)
    expect(fs.existsSync(path.join(installed, 'lib', 'runtime', 'diagnostics', 'cli.js'))).toBe(
      true,
    )
    expect(fs.existsSync(path.join(installed, 'runtime', 'server.mjs'))).toBe(false)
    expect(fs.existsSync(path.join(installed, 'blender', 'addon', 'dsh_blender_bridge.zip'))).toBe(
      true,
    )
    expect(fs.existsSync(path.join(installed, 'skills', 'blender-modeling', 'SKILL.md'))).toBe(true)

    execFileSync(process.execPath, ['--check', path.join(installed, 'lib', 'index.js')], {
      cwd: unrelated,
      encoding: 'utf8',
    })

    const cli = path.join(installed, 'lib', 'runtime', 'diagnostics', 'cli.js')
    const cliHelp = execFileSync(process.execPath, [cli, '--help'], {
      cwd: unrelated,
      encoding: 'utf8',
      env: nodeEnvFor({}),
    })
    expect(cliHelp).toContain('summary')
    expect(cliHelp).toContain('trace')
    expect(cliHelp).toContain('collect')
    expect(cliHelp).toContain('--help')

    const logDir = path.join(tmpRoot, 'installed-logger-logs')
    const probeOut = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', INSTALLED_LOGGER_PROBE],
      {
        cwd: unrelated,
        encoding: 'utf8',
        env: nodeEnvFor({ SMOKE_INSTALLED: installed, SMOKE_LOG_DIR: logDir }),
        timeout: 30000,
      },
    )
    const probe = JSON.parse(probeOut.trim()) as { logDir: string; cwd: string }
    expect(probe.logDir).toBe(logDir)
    expect(probe.cwd).toBe(unrelated)
    const logFiles = fs
      .readdirSync(logDir)
      .map((name) => path.join(logDir, name))
      .filter((file) => fs.statSync(file).isFile())
    expect(logFiles.length).toBeGreaterThan(0)
    const events = logFiles.flatMap((file) =>
      fs
        .readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    )
    const smokeEvent = events.find((event) => event.event === 'smoke_logger_jsonl')
    expect(smokeEvent).toBeTruthy()
    expect(smokeEvent).toMatchObject({
      level: 'info',
      event: 'smoke_logger_jsonl',
      service: 'smoke',
      check: 'installed-cwd',
    })
    expect(typeof smokeEvent!.pid).toBe('number')
    expect(new Date(String(smokeEvent!.ts)).toISOString()).toBe(smokeEvent!.ts)

    const addonDir = path.join(installed, 'blender', 'addon')
    expect(fs.readdirSync(addonDir).filter((f) => f.endsWith('.py'))).toEqual([])
    expect(fs.statSync(path.join(addonDir, 'dsh_blender_bridge.zip')).size).toBeGreaterThan(100000)
  }, 180000)

  it('keeps the old-addon removal path documented', () => {
    const migrations = fs.readFileSync(pkgPath('MIGRATIONS.md'), 'utf8')
    expect(migrations).toContain('停用并移除旧 addon')
    expect(migrations).toContain('dsh_blender_bridge.py')
    expect(migrations).toContain('重启 DSH')
  })
})
