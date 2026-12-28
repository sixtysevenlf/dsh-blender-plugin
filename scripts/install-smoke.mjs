#!/usr/bin/env node
/**
 * Clean-install smoke for the packaged plugin.
 *
 *   npm run build            -> lib/index.js + compiled lib/runtime JS (prepack too)
 *   npm pack                 -> tarball in a temp dir
 *   npm install --offline    -> install that tarball into an empty prefix
 *   node driver              -> entry metadata + syntax, GATEWAY_PATH resolves to
 *                               lib/runtime/gateway.js, then boot the packaged
 *                               lib/runtime/gateway.js, connect a packaged fake
 *                               WS addon, and assert /health, /status, and
 *                               /doctor agree on a ready protocol-13 instance.
 *
 * All child npm calls run with npm_config_* stripped and use an isolated
 * prepared registry cache (TRIPO_OFFLINE_NPM_CACHE) or a fresh temp cache
 * explicitly warmed from the public registry for the pinned native dependency,
 * so strict --offline installs resolve without trusting developer caches.
 * Prints SMOKE lines; exits non-zero on any failure. Nothing is left behind
 * except a cache explicitly requested via --prepare-offline-cache.
 */
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureBuild } from './ensure-build.mjs'
import {
  OFFLINE_CACHE_ENV,
  REQUIRED_DEV_DEPENDENCIES,
  REQUIRED_RUNTIME_DEPENDENCIES,
  checkVersion,
  diagnoseTarball,
  offlineDependencySpecs,
  prepareOfflineDependencyCache,
  requirePreparedOfflineCache,
  selfTest,
} from './checks/install-smoke-contract.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const prepareIndex = args.indexOf('--prepare-offline-cache')
if (prepareIndex !== -1) {
  const cacheDir = args[prepareIndex + 1]
  if (!cacheDir) {
    console.error('SMOKE cache FAIL --prepare-offline-cache requires a directory')
    process.exit(2)
  }
  try {
    const prepared = prepareOfflineDependencyCache(cacheDir)
    console.log(
      'SMOKE cache-prepared ' +
        JSON.stringify({ cacheDir: prepared.cacheDir, packages: prepared.packages }),
    )
    process.exit(0)
  } catch (error) {
    console.error('SMOKE cache FAIL ' + String((error && error.message) || error))
    process.exit(1)
  }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-install-smoke-'))
let offlineNpmCache = ''

function resolveOfflineNpmCache() {
  const configured = process.env[OFFLINE_CACHE_ENV]?.trim()
  if (configured) {
    const cacheDir = requirePreparedOfflineCache(configured)
    console.log(
      'SMOKE cache ' +
        JSON.stringify({
          cacheDir,
          source: 'prepared-env',
          packages: offlineDependencySpecs().packages,
        }),
    )
    return cacheDir
  }
  const prepared = prepareOfflineDependencyCache(path.join(tmp, 'offline-npm-cache'))
  console.log(
    'SMOKE cache ' +
      JSON.stringify({
        cacheDir: prepared.cacheDir,
        source: 'fresh-temp',
        packages: prepared.packages,
      }),
  )
  return prepared.cacheDir
}

const DRIVER = `
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const pkgRoot = path.join(process.cwd(), 'node_modules', 'dsh-blender-plugin')
const out = (label, value) =>
  console.log('SMOKE ' + label + ' ' + (typeof value === 'string' ? value : JSON.stringify(value)))

const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'))
out('package-entry', { main: pkg.main, exports: Object.keys(pkg.exports || {}) })
const syntax = spawnSync(process.execPath, ['--check', path.join(pkgRoot, 'lib', 'index.js')], {
  encoding: 'utf8',
})
if (syntax.status !== 0) throw new Error('node --check lib/index.js failed: ' + syntax.stderr)
out('entry-syntax', 'ok')

import vm from 'node:vm'
let loadedClient = null
vm.runInNewContext(fs.readFileSync(path.join(pkgRoot, 'lib', 'client.js'), 'utf8'), {
  window: { __ModuleLoader__: { load: (entry) => { loadedClient = entry } } },
  console,
})
if (!loadedClient || loadedClient.id !== 'dsh-blender-plugin' || typeof loadedClient.factory !== 'function')
  throw new Error('lib/client.js did not register the dsh-blender-plugin loader entry')
const fakeReact = {
  createElement: () => null,
  useState: (value) => [value, () => {}],
  useEffect: () => {},
  useRef: (value) => ({ current: value }),
  useMemo: (fn) => fn(),
  useCallback: (fn) => fn,
}
const materialized = loadedClient.factory((name) => {
  if (name === 'react') return fakeReact
  throw new Error('unexpected client require: ' + name)
})
if (
  !materialized ||
  typeof materialized.apply !== 'function' ||
  !Array.isArray(materialized.inject) ||
  !materialized.__selftest ||
  typeof materialized.__selftest !== 'object'
)
  throw new Error('lib/client.js factory did not return apply/inject/__selftest')
out('client-export', {
  inject: materialized.inject,
  selftestKeys: Object.keys(materialized.__selftest).length,
})

const entry = await import(pathToFileURL(path.join(pkgRoot, 'lib', 'index.js')).href)
if (
  !entry ||
  entry.name !== 'dsh-blender-plugin' ||
  typeof entry.apply !== 'function' ||
  !Array.isArray(entry.inject)
)
  throw new Error('lib/index.js export shape is incomplete')
const home = path.join(process.cwd(), 'home')
fs.mkdirSync(home, { recursive: true })
process.env.DSH_BLENDER_HOME = home
const registered = []
const fakeCtx = {
  inject: () => ({}),
  effect: (fn) => {
    const dispose = fn()
    return typeof dispose === 'function' ? dispose : () => {}
  },
  tools: {
    register: (tool) => {
      registered.push(tool)
      return tool
    },
    guard: () => () => {},
  },
  logger: { info() {}, warn() {}, error() {}, debug() {} },
  get: () => undefined,
}
entry.apply(fakeCtx, { autoStart: false, tui: false, port: 29877 })
const registeredNames = registered.map((tool) => tool && tool.name).filter(Boolean)
if (registeredNames.length === 0)
  throw new Error('lib/index.js apply registered no tools')
out('entry-apply', {
  count: registeredNames.length,
  first: registeredNames[0],
  degraded: !entry.Config,
})

const constants = await import(pathToFileURL(path.join(pkgRoot, 'lib', 'constants.js')).href)
out('GATEWAY_PATH', constants.GATEWAY_PATH)
if (!fs.existsSync(constants.GATEWAY_PATH))
  throw new Error('GATEWAY_PATH does not exist: ' + constants.GATEWAY_PATH)
if (!/lib[\\\\/]runtime[\\\\/]gateway\\.js$/.test(constants.GATEWAY_PATH))
  throw new Error('GATEWAY_PATH is not lib/runtime/gateway.js: ' + constants.GATEWAY_PATH)

const fakeAddonPath = process.env.SMOKE_FAKE_ADDON
if (!fakeAddonPath || !fs.existsSync(fakeAddonPath))
  throw new Error('smoke fake addon missing at ' + String(fakeAddonPath) + ' (repo tests/helpers/fake-ws-addon.mjs)')
const { startFakeWsAddon } = await import(pathToFileURL(fakeAddonPath).href)

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const address = s.address()
      const port = address && typeof address === 'object' ? address.port : 0
      s.close(() => resolve(port))
    })
  })

const gatewayPort = await freePort()
const workdir = path.join(process.cwd(), 'work')
fs.mkdirSync(workdir, { recursive: true })
const env = {
  ...process.env,
  DSH_BLENDER_GATEWAY_PORT: String(gatewayPort),
  DSH_BLENDER_WORKDIR: workdir,
}
const gateway = spawn(process.execPath, [constants.GATEWAY_PATH, '--port', String(gatewayPort)], {
  cwd: process.cwd(),
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
})
let stdout = ''
let stderr = ''
gateway.stdout.on('data', (d) => {
  stdout += String(d)
})
gateway.stderr.on('data', (d) => {
  stderr += String(d)
})
const waitHealth = async () => {
  const deadline = Date.now() + 45000
  while (Date.now() < deadline) {
    try {
      const r = await fetch('http://127.0.0.1:' + gatewayPort + '/health')
      if (r.ok) return await r.json()
    } catch (e) {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error('gateway /health timeout; stderr=' + stderr.slice(-800))
}
let addon = null
try {
  const health = await waitHealth()
  out('health', { ok: health.ok, plugin: health.plugin && health.plugin.version })

  addon = await startFakeWsAddon({ gatewayPort })
  await addon.ready

  const statusResponse = await fetch('http://127.0.0.1:' + gatewayPort + '/status')
  const status = await statusResponse.json()
  out('status', {
    version: status.plugin && status.plugin.version,
    runtimeKeys: status.plugin && status.plugin.runtime && Object.keys(status.plugin.runtime).length,
    addonError: status.addonError,
  })
  if (!statusResponse.ok) throw new Error('/status failed ' + statusResponse.status)
  if (status.addonError) throw new Error('/status addonError: ' + status.addonError)

  const doctorResponse = await fetch('http://127.0.0.1:' + gatewayPort + '/doctor')
  const doctor = await doctorResponse.json()
  out('doctor', {
    ok: doctor.ok,
    kind: doctor.addon && doctor.addon.kind,
    connected: doctor.addon && doctor.addon.connected,
    protocol: doctor.addon && doctor.addon.protocol,
  })
  if (!doctor.ok || !doctor.addon || doctor.addon.kind !== 'ok')
    throw new Error('doctor not ok')
  if (doctor.addon.protocol !== 13) throw new Error('doctor protocol is not 13')
  if (doctor.addon.connected !== true) throw new Error('doctor did not report a connected addon')
} finally {
  if (addon) await addon.close()
  gateway.kill('SIGTERM')
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      gateway.kill('SIGKILL')
      resolve()
    }, 8000)
    gateway.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}
out('gateway-stdout-tail', stdout.slice(-700))
out('gateway-stderr', stderr.slice(-400))
`

const LOGGER_PROBE = `
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const installed = process.env.SMOKE_INSTALLED
const logDir = process.env.SMOKE_LOG_DIR
const { createLocalLogger } = await import(
  pathToFileURL(path.join(installed, 'lib', 'shared', 'observability', 'logger.js')).href
)
const logger = createLocalLogger({
  service: 'smoke',
  dir: logDir,
  level: 'info',
  readyTimeoutMs: 10000,
})
const ready = await logger.whenReady(10000)
if (!ready) throw new Error('installed logger not ready: ' + JSON.stringify(logger.status()))
logger.info('smoke_logger_jsonl', { check: 'installed-cwd', cwd: process.cwd() })
const flushed = await logger.flush(5000)
await logger.close(5000)
if (!flushed) throw new Error('installed logger flush failed: ' + JSON.stringify(logger.status()))
const files = fs
  .readdirSync(logDir)
  .map((name) => path.join(logDir, name))
  .filter((file) => fs.statSync(file).isFile())
const lines = []
for (const file of files) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\\r?\\n/)) {
    if (line.trim()) lines.push(line)
  }
}
if (lines.length === 0) throw new Error('installed logger wrote no JSONL')
let matched = false
for (const line of lines) {
  const event = JSON.parse(line)
  if (event.event !== 'smoke_logger_jsonl') continue
  if (event.service !== 'smoke' || event.level !== 'info' || typeof event.pid !== 'number')
    throw new Error('invalid JSONL base fields: ' + line)
  if (!event.ts || new Date(String(event.ts)).toISOString() !== event.ts)
    throw new Error('invalid JSONL ts: ' + line)
  if (event.check !== 'installed-cwd') throw new Error('invalid JSONL field: ' + line)
  if (event.cwd !== process.cwd()) throw new Error('unexpected JSONL cwd: ' + line)
  matched = true
}
if (!matched) throw new Error('smoke_logger_jsonl event missing from installed logger JSONL')
console.log(
  'SMOKE logger-jsonl ' +
    JSON.stringify({
      dir: logDir,
      cwd: process.cwd(),
      files: files.length,
      lines: lines.length,
      event: 'smoke_logger_jsonl',
    }),
)
`

function cleanEnv(extra = {}) {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    const lower = key.toLowerCase()
    if (
      lower.startsWith('npm_config_') ||
      lower.startsWith('npm_lifecycle_') ||
      lower === 'node_path'
    )
      continue
    env[key] = value
  }
  return { ...env, TEMP: tmp, TMP: tmp, ...extra }
}

function resolveInstalledDependency(appRoot, requireFromInstalled, name) {
  const entry = requireFromInstalled.resolve(name)
  if (!fs.existsSync(entry)) {
    throw new Error('installed ' + name + ' entry is missing: ' + entry)
  }
  const resolvedApp = path.resolve(appRoot)
  const resolvedEntry = path.resolve(entry)
  if (!resolvedEntry.startsWith(resolvedApp + path.sep)) {
    throw new Error('installed ' + name + ' resolved outside app root: ' + resolvedEntry)
  }
  let dir = path.dirname(resolvedEntry)
  let pkg = null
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
        // keep walking to the installed package metadata
      }
    }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  if (!pkg) throw new Error('installed ' + name + ' package metadata is missing')
  return { entry: resolvedEntry, pkg }
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    shell: cmd === 'npm',
    env: cleanEnv({ npm_config_cache: offlineNpmCache, npm_config_offline: 'true' }),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    ...opts,
  })
  if (r.status !== 0) {
    const detail = r.error
      ? String(r.error.message || r.error)
      : String(r.stderr || r.stdout || '').slice(-1600)
    throw new Error(cmd + ' ' + args.join(' ') + ' failed (' + r.status + '): ' + detail)
  }
  return r.stdout
}

function packMeta(stdout) {
  const start = stdout.search(/[[{]/)
  if (start < 0) throw new Error('npm pack printed no JSON: ' + stdout.slice(-500))
  const parsed = JSON.parse(stdout.slice(start))
  return Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0]
}

let exitCode = 0
try {
  const self = selfTest()
  if (!self.ok) throw new Error('install-smoke self-test failed: ' + self.errors.join('; '))
  offlineNpmCache = resolveOfflineNpmCache()
  ensureBuild()
  const packDir = path.join(tmp, 'pack')
  fs.mkdirSync(packDir, { recursive: true })
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const meta = packMeta(run('npm', ['pack', '--json', '--pack-destination', packDir]))
  const tgz = path.join(packDir, meta.filename)
  const packCheck = diagnoseTarball(tgz, rootPkg)
  if (!packCheck.ok) throw new Error('tarball contract failed: ' + packCheck.errors.join('; '))
  const files = packCheck.files
  const tarballVersion = checkVersion(rootPkg.version, meta.version, 'tarball version')
  if (!tarballVersion.ok) throw new Error(tarballVersion.errors.join('; '))
  console.log(
    'SMOKE pack ' +
      JSON.stringify({
        name: meta.name,
        version: meta.version,
        entries: meta.entryCount,
        size: meta.size,
      }),
  )
  const zips = files.filter((file) => file.endsWith('.zip'))
  if (zips.length !== 1 || zips[0] !== 'blender/addon/dsh_blender_bridge.zip') {
    throw new Error('tarball must ship exactly one extension zip: ' + JSON.stringify(zips))
  }
  if (files.some((f) => f.startsWith('runtime/') && /\.(?:ts|mts)$/.test(f)))
    throw new Error('tarball ships runtime TypeScript')
  if (files.some((f) => f.startsWith('lib/runtime/') && f.endsWith('.js.map')))
    console.log('SMOKE sourcemaps ok')

  const app = path.join(tmp, 'app')
  fs.mkdirSync(app, { recursive: true })
  run('npm', [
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
  const installed = path.join(app, 'node_modules', 'dsh-blender-plugin')
  const got = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8'))
  const installedVersion = checkVersion(meta.version, got.version, 'installed version')
  if (!installedVersion.ok) throw new Error(installedVersion.errors.join('; '))
  const gotDependencies = got.dependencies || {}
  for (const [name, expectedVersion] of Object.entries(REQUIRED_RUNTIME_DEPENDENCIES)) {
    if (gotDependencies[name] !== expectedVersion) {
      throw new Error(
        'installed package dependency ' +
          name +
          ' must be pinned to ' +
          expectedVersion +
          ', got ' +
          String(gotDependencies[name]),
      )
    }
  }
  for (const name of Object.keys(gotDependencies)) {
    if (!Object.prototype.hasOwnProperty.call(REQUIRED_RUNTIME_DEPENDENCIES, name)) {
      throw new Error('installed package adds unexpected runtime dependency: ' + name)
    }
  }
  if (gotDependencies['pino-pretty'] !== undefined) {
    throw new Error('installed package must not require pino-pretty at runtime')
  }
  for (const [name, expectedVersion] of Object.entries(REQUIRED_DEV_DEPENDENCIES)) {
    if ((got.devDependencies || {})[name] !== expectedVersion) {
      throw new Error(
        'installed package devDependency ' +
          name +
          ' must be pinned to ' +
          expectedVersion +
          ', got ' +
          String((got.devDependencies || {})[name]),
      )
    }
  }
  const requireFromInstalled = createRequire(path.join(installed, 'package.json'))
  const resolvedDependencies = {}
  for (const [name, expectedVersion] of Object.entries(REQUIRED_RUNTIME_DEPENDENCIES)) {
    const resolved = resolveInstalledDependency(app, requireFromInstalled, name)
    if (resolved.pkg.name !== name || resolved.pkg.version !== expectedVersion) {
      throw new Error(
        'installed ' +
          name +
          ' must be ' +
          expectedVersion +
          ', got ' +
          String(resolved.pkg.version),
      )
    }
    resolvedDependencies[name] = {
      version: resolved.pkg.version,
      entry: path.relative(app, resolved.entry).split(path.sep).join('/'),
    }
  }
  if (fs.existsSync(path.join(app, 'node_modules', 'pino-pretty'))) {
    throw new Error('production install unexpectedly includes pino-pretty')
  }
  let prettyResolved = null
  try {
    prettyResolved = requireFromInstalled.resolve('pino-pretty')
  } catch {
    // pino-pretty is dev-only and must not resolve in a production install
  }
  if (prettyResolved) {
    throw new Error('production install resolved dev-only pino-pretty: ' + prettyResolved)
  }
  const keyring = resolveInstalledDependency(app, requireFromInstalled, '@napi-rs/keyring')
  const keyringDir = path.dirname(keyring.entry)
  const keyringPkg = keyring.pkg
  const scopeDir = path.dirname(keyringDir)
  const nativePackages = fs.readdirSync(scopeDir).filter((name) => name.startsWith('keyring-'))
  const nativePackagesValid = nativePackages.filter((name) => {
    const dir = path.join(scopeDir, name)
    const nativePkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    return (
      nativePkg.version === '2.1.3' && fs.readdirSync(dir).some((file) => file.endsWith('.node'))
    )
  })
  if (nativePackagesValid.length === 0) {
    throw new Error('installed @napi-rs/keyring is missing its 2.1.3 native binary package')
  }
  console.log(
    'SMOKE install ' +
      JSON.stringify({ version: got.version, entry: got.main, files: meta.entryCount }),
  )
  console.log(
    'SMOKE runtime-dependencies ' +
      JSON.stringify({
        dependencies: resolvedDependencies,
        devOnly: { 'pino-pretty': got.devDependencies['pino-pretty'], installed: false },
      }),
  )
  console.log(
    'SMOKE native-dependency ' +
      JSON.stringify({
        keyringVersion: keyringPkg.version,
        entry: path.relative(app, keyring.entry).split(path.sep).join('/'),
        nativePackages: nativePackagesValid,
      }),
  )
  for (const [rel, fix] of [
    ['blender/addon/dsh_blender_bridge.zip', 'run npm run build:extension'],
    ['lib/runtime/diagnostics/cli.js', 'run npm run build'],
    ['runtime/vision/worker/main.py', 'restore runtime/vision/worker sources'],
    ['runtime/vision/requirements.lock', 'restore runtime/vision/requirements.lock'],
    ['runtime/vision/assets/GPU-DIY.md', 'restore runtime/vision/assets/GPU-DIY.md'],
    [
      'vendor/win-hidden-desktop/dsh-blender-hidden-desktop.exe',
      'stage the helper first: run npm run gate -- --only win-helper-check (or download the windows-helper artifact in CI)',
    ],
    [
      'vendor/win-hidden-desktop/build.json',
      'stage the helper first: run npm run gate -- --only win-helper-check (or download the windows-helper artifact in CI)',
    ],
  ]) {
    if (!fs.existsSync(path.join(installed, rel)))
      throw new Error('installed package is missing ' + rel + ' — ' + fix)
  }

  if (fs.existsSync(path.join(installed, 'runtime', 'server' + '.mjs')))
    throw new Error('tarball still ships the legacy runtime server entry')
  if (fs.existsSync(path.join(installed, 'runtime', 'catalog.mjs')))
    throw new Error('tarball still ships runtime/catalog.mjs')
  console.log('SMOKE no-runtime-mjs ok')

  const unrelated = path.join(tmp, 'unrelated-cwd')
  fs.mkdirSync(unrelated, { recursive: true })
  const cli = path.join(installed, 'lib', 'runtime', 'diagnostics', 'cli.js')
  const cliHelp = run(process.execPath, [cli, '--help'], {
    cwd: unrelated,
    env: cleanEnv(),
  })
  for (const token of ['summary', 'trace', 'collect', '--help']) {
    if (!cliHelp.includes(token)) {
      throw new Error('installed diagnostics CLI --help missing ' + token)
    }
  }
  console.log('SMOKE diagnostics-cli ' + JSON.stringify({ status: 0, help: true, cwd: unrelated }))

  const loggerDir = path.join(tmp, 'installed-logger-logs')
  const loggerProbe = run(process.execPath, ['--input-type=module', '-e', LOGGER_PROBE], {
    cwd: unrelated,
    env: cleanEnv({ SMOKE_INSTALLED: installed, SMOKE_LOG_DIR: loggerDir }),
  })
  console.log(loggerProbe.trim())
  if (!loggerProbe.includes('SMOKE logger-jsonl')) {
    throw new Error('installed logger did not write valid JSONL')
  }

  const stubRoot = path.join(app, 'node_modules', '@deepseek-ai', 'dsh-tools')
  if (!fs.existsSync(path.join(stubRoot, 'package.json'))) {
    fs.mkdirSync(stubRoot, { recursive: true })
    fs.writeFileSync(
      path.join(stubRoot, 'package.json'),
      JSON.stringify({
        name: '@deepseek-ai/dsh-tools',
        version: '0.0.0-smoke',
        type: 'module',
        main: 'index.js',
        exports: './index.js',
      }),
    )
    fs.writeFileSync(path.join(stubRoot, 'index.js'), 'export const defineTool = (tool) => tool\n')
  }

  const driver = run(process.execPath, ['--input-type=module', '-e', DRIVER], {
    cwd: app,
    env: cleanEnv({ SMOKE_FAKE_ADDON: path.join(ROOT, 'tests', 'helpers', 'fake-ws-addon.mjs') }),
  })
  console.log(driver.trim())
  if (!driver.includes('SMOKE doctor {"ok":true'))
    throw new Error('install smoke doctor was not ok')
  if (!driver.includes('SMOKE health')) throw new Error('install smoke never reached /health')
  console.log('SMOKE PASS')
} catch (e) {
  exitCode = 1
  console.error('SMOKE FAIL ' + String((e && e.message) || e))
} finally {
  try {
    fs.rmSync(tmp, { recursive: true, force: true })
  } catch {
    /* best effort */
  }
}
process.exit(exitCode)
