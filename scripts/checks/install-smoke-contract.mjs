#!/usr/bin/env node
/**
 * Pure checks for the clean-install smoke.
 *
 * `checkPackFiles` compares the npm tarball file list with `package.json#files`
 * (positive allowlist, including the npm auto-included package.json) and the
 * required fixed assets. `checkVersion` guards the version stamped into the
 * tarball/installed package. `selfTest` pins the failure cases so a missing
 * asset, wrong version, or undeclared file cannot silently pass.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'

const CACHE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export const REQUIRED_FILES = [
  'lib/index.js',
  'lib/client.js',
  'lib/runtime/gateway.js',
  'lib/runtime/catalog/index.js',
  'lib/runtime/diagnostics/cli.js',
  'lib/runtime/tripo/module.js',
  'lib/runtime/tripo/os-keyring-vault.js',
  'blender/addon/dsh_blender_bridge.zip',
  'blender/addon/README.md',
  'blender/addon/LICENSE',
  'runtime/vision/worker/main.py',
  'runtime/vision/requirements.lock',
  'runtime/vision/assets/GPU-DIY.md',
  'vendor/win-hidden-desktop/dsh-blender-hidden-desktop.exe',
  'vendor/win-hidden-desktop/build.json',
]

// Only the explicitly approved production dependencies may ship.
export const ALLOWED_RUNTIME_DEPENDENCIES = ['@napi-rs/keyring', 'pino', 'pino-roll', 'prom-client']

export const REQUIRED_RUNTIME_DEPENDENCIES = {
  '@napi-rs/keyring': '2.1.3',
  pino: '10.4.0',
  'pino-roll': '4.0.0',
  'prom-client': '15.1.3',
}

export const REQUIRED_DEV_DEPENDENCIES = {
  'pino-pretty': '13.2.0',
}

// Resolved production closure for pino/pino-roll/prom-client (from package-lock.json).
// The offline cache must contain every transitive package so `npm install --offline`
// never falls back to a developer cache or the network.
export const RUNTIME_TRANSITIVE_DEPENDENCIES = {
  '@opentelemetry/api': '1.10.0',
  '@pinojs/redact': '0.4.0',
  'atomic-sleep': '1.0.0',
  bintrees: '1.0.2',
  'date-fns': '4.4.0',
  'on-exit-leak-free': '2.1.2',
  'pino-abstract-transport': '3.0.0',
  'pino-std-serializers': '7.1.0',
  'process-warning': '5.1.1',
  'quick-format-unescaped': '4.0.4',
  'real-require': '1.0.0',
  'safe-stable-stringify': '2.5.0',
  'sonic-boom': '4.2.1',
  split2: '4.2.0',
  tdigest: '0.1.3',
  'thread-stream': '4.2.1',
}

export const OFFLINE_CACHE_ENV = 'TRIPO_OFFLINE_NPM_CACHE'

const KEYRING_PACKAGE = '@napi-rs/keyring'
const KEYRING_VERSION = REQUIRED_RUNTIME_DEPENDENCIES[KEYRING_PACKAGE]
const KEYRING_FIXED_PLATFORM_PACKAGES = {
  'win32-x64': '@napi-rs/keyring-win32-x64-msvc',
  'win32-arm64': '@napi-rs/keyring-win32-arm64-msvc',
  'win32-ia32': '@napi-rs/keyring-win32-ia32-msvc',
  'darwin-x64': '@napi-rs/keyring-darwin-x64',
  'darwin-arm64': '@napi-rs/keyring-darwin-arm64',
  'freebsd-x64': '@napi-rs/keyring-freebsd-x64',
}

function cleanNpmEnvironment() {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    const lower = key.toLowerCase()
    if (lower.startsWith('npm_config_') || lower.startsWith('npm_lifecycle_')) continue
    env[key] = value
  }
  return env
}

function detectNodeLibc() {
  if (process.platform !== 'linux') return 'gnu'
  try {
    const header = process.report && process.report.getReport && process.report.getReport().header
    return header && header.glibcVersionRuntime ? 'gnu' : 'musl'
  } catch {
    return 'musl'
  }
}

export function keyringNativePackage(options = {}) {
  const platform = options.platform || process.platform
  const arch = options.arch || process.arch
  const libc = String(options.libc || detectNodeLibc()).toLowerCase()
  if (platform === 'linux') {
    const suffix = libc.includes('musl') ? 'musl' : 'gnu'
    if (arch === 'x64') return '@napi-rs/keyring-linux-x64-' + suffix
    if (arch === 'arm64') return '@napi-rs/keyring-linux-arm64-' + suffix
    if (arch === 'arm') return '@napi-rs/keyring-linux-arm-gnueabihf'
    if (arch === 'riscv64') return '@napi-rs/keyring-linux-riscv64-gnu'
  }
  const fixed = KEYRING_FIXED_PLATFORM_PACKAGES[platform + '-' + arch]
  if (!fixed) {
    throw new Error(
      'unsupported @napi-rs/keyring native platform: ' +
        platform +
        '/' +
        arch +
        ' (libc=' +
        libc +
        ')',
    )
  }
  return fixed
}

export function offlineDependencySpecs(options = {}) {
  const nativePackage = keyringNativePackage(options)
  const entries = [
    [KEYRING_PACKAGE, KEYRING_VERSION],
    [nativePackage, KEYRING_VERSION],
    ...Object.entries(REQUIRED_RUNTIME_DEPENDENCIES).filter(([name]) => name !== KEYRING_PACKAGE),
    ...Object.entries(RUNTIME_TRANSITIVE_DEPENDENCIES),
  ]
  return {
    packages: entries.map(([name]) => name),
    specs: entries.map(([name, version]) => name + '@' + version),
  }
}

export function requirePreparedOfflineCache(cacheDir) {
  if (typeof cacheDir !== 'string' || cacheDir.trim().length === 0) {
    throw new Error('prepared offline npm cache path is required')
  }
  const resolved = path.resolve(cacheDir.trim())
  let stat
  try {
    stat = fs.statSync(resolved)
  } catch {
    throw new Error('prepared offline npm cache is missing at ' + resolved)
  }
  if (!stat.isDirectory()) {
    throw new Error('prepared offline npm cache is not a directory: ' + resolved)
  }
  if (fs.readdirSync(resolved).length === 0) {
    throw new Error('prepared offline npm cache is empty: ' + resolved)
  }
  return resolved
}

export function prepareOfflineDependencyCache(cacheDir, options = {}) {
  if (typeof cacheDir !== 'string' || cacheDir.trim().length === 0) {
    throw new Error('offline npm cache directory is required')
  }
  const resolved = path.resolve(cacheDir.trim())
  if (resolved === path.parse(resolved).root) {
    throw new Error('refusing to use the filesystem root as an offline npm cache')
  }
  const selection = offlineDependencySpecs(options)
  fs.rmSync(resolved, { recursive: true, force: true })
  fs.mkdirSync(resolved, { recursive: true })
  const result = spawnSync(
    'npm',
    ['cache', 'add', ...selection.specs, '--cache', resolved, '--no-audit', '--no-fund'],
    {
      cwd: CACHE_ROOT,
      env: cleanNpmEnvironment(),
      encoding: 'utf8',
      shell: true,
      timeout: 180000,
      maxBuffer: 64 * 1024 * 1024,
    },
  )
  if (result.status !== 0) {
    const detail = result.error
      ? String(result.error.message || result.error)
      : String(result.stderr || result.stdout || '').slice(-1200)
    throw new Error('npm cache add failed (' + result.status + '): ' + detail)
  }
  const prepared = requirePreparedOfflineCache(resolved)
  return { cacheDir: prepared, packages: selection.packages, specs: selection.specs }
}

export const FIX_HINTS = {
  'lib/index.js': 'run npm run build',
  'lib/client.js': 'run npm run build',
  'lib/runtime/gateway.js': 'run npm run build',
  'lib/runtime/catalog/index.js': 'run npm run build',
  'lib/runtime/diagnostics/cli.js': 'run npm run build',
  'lib/runtime/tripo/module.js': 'run npm run build',
  'lib/runtime/tripo/os-keyring-vault.js': 'run npm run build',
  'blender/addon/dsh_blender_bridge.zip': 'run npm run build:extension',
  'blender/addon/README.md': 'restore the committed addon docs',
  'blender/addon/LICENSE': 'restore the committed addon docs',
  'runtime/vision/worker/main.py': 'restore runtime/vision/worker sources',
  'runtime/vision/requirements.lock': 'restore runtime/vision/requirements.lock',
  'runtime/vision/assets/GPU-DIY.md': 'restore runtime/vision/assets/GPU-DIY.md',
  'vendor/win-hidden-desktop/dsh-blender-hidden-desktop.exe':
    'stage the helper first: run npm run gate -- --only win-helper-check (or download the windows-helper artifact in CI)',
  'vendor/win-hidden-desktop/build.json':
    'stage the helper first: run npm run gate -- --only win-helper-check (or download the windows-helper artifact in CI)',
}

function headerString(header, start, length) {
  const slice = header.subarray(start, start + length)
  const end = slice.indexOf(0)
  return slice
    .subarray(0, end < 0 ? slice.length : end)
    .toString('utf8')
    .trimEnd()
}

function octalSize(text) {
  const trimmed = String(text || '').trim()
  return trimmed ? parseInt(trimmed, 8) || 0 : 0
}

/** Read the file entries from a gzipped ustar tarball (test/smoke diagnostics). */
export function readTarballEntries(tarballPath) {
  const raw = gunzipSync(fs.readFileSync(tarballPath))
  const entries = []
  let paxPath = null
  let offset = 0
  while (offset + 512 <= raw.length) {
    const header = raw.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const type = String.fromCharCode(header[156] || 48)
    const size = octalSize(headerString(header, 124, 12))
    const dataStart = offset + 512
    const data = raw.subarray(dataStart, dataStart + size)
    offset = dataStart + Math.ceil(size / 512) * 512
    if (type === 'x') {
      const match = data.toString('utf8').match(/\d+ path=([^\n]+)\n/)
      if (match) paxPath = match[1].trim()
      continue
    }
    if (type !== '0' && type !== '\0' && type !== '') continue
    const name = headerString(header, 0, 100)
    const prefix = headerString(header, 345, 155)
    const full = paxPath || (prefix ? prefix + '/' + name : name)
    paxPath = null
    entries.push(full.replace(/^\.\//, '').replace(/^package\//, ''))
  }
  return entries.sort()
}

/** The tarball-level diagnostic path shared by install-smoke and its tests. */
export function diagnoseTarball(tarballPath, pkg) {
  let files
  try {
    files = readTarballEntries(tarballPath)
  } catch (error) {
    const message =
      error && error.code === 'ENOENT'
        ? 'missing fixture tarball: ' + tarballPath
        : 'unreadable fixture tarball: ' +
          tarballPath +
          ' (' +
          String(error && error.message ? error.message : error) +
          ')'
    return { ok: false, files: [], errors: [message] }
  }
  const result = checkPackFiles(files, pkg)
  return { ...result, files }
}

export function checkVersion(expected, actual, label = 'version') {
  const errors = []
  if (!expected || typeof expected !== 'string') errors.push(label + ': expected version missing')
  if (!actual || typeof actual !== 'string') errors.push(label + ': actual version missing')
  if (expected && actual && expected !== actual) {
    errors.push(label + ': expected ' + expected + ', actual ' + actual)
  }
  return { ok: errors.length === 0, errors }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function globToRegExp(pattern) {
  const normalized = pattern.replace(/\\/g, '/')
  let out = ''
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index]
    if (char === '*') {
      if (normalized[index + 1] === '*') {
        index += 1
        if (normalized[index + 1] === '/') {
          index += 1
          out += '(?:.*/)?'
        } else {
          out += '.*'
        }
      } else {
        out += '[^/]*'
      }
    } else {
      out += escapeRegExp(char)
    }
  }
  return new RegExp('^' + out + '$')
}

function matchesPattern(file, pattern) {
  const normalized = pattern.replace(/\\/g, '/')
  if (normalized.endsWith('/')) return file.startsWith(normalized)
  if (!normalized.includes('*')) return file === normalized
  return globToRegExp(normalized).test(file)
}

export function checkPackFiles(files, pkg) {
  const errors = []
  const list = Array.isArray(files) ? files.map((file) => String(file).replace(/\\/g, '/')) : []
  if (!Array.isArray(files)) errors.push('tarball file list is missing')
  if (!files || !Array.isArray(files)) return { ok: false, errors }

  const declarations = Array.isArray(pkg && pkg.files) ? pkg.files : null
  if (!declarations) {
    errors.push('package.json#files must declare the allowlist')
  } else {
    const positives = declarations.filter((entry) => !String(entry).startsWith('!'))
    const negatives = declarations
      .filter((entry) => String(entry).startsWith('!'))
      .map((entry) => String(entry).slice(1))
    for (const file of list) {
      if (file === 'package.json') continue
      if (file.startsWith('node_modules/')) {
        errors.push('tarball ships node_modules: ' + file)
        continue
      }
      const allowed =
        positives.some((pattern) => matchesPattern(file, pattern)) &&
        !negatives.some((pattern) => matchesPattern(file, pattern))
      if (!allowed) errors.push('tarball ships undeclared file: ' + file)
    }
  }

  if (!list.includes('package.json')) errors.push('tarball is missing package.json')
  for (const required of REQUIRED_FILES) {
    if (!list.includes(required)) {
      errors.push('tarball missing ' + required + ' — ' + (FIX_HINTS[required] || 'restore it'))
    }
  }
  const addonFiles = list.filter((file) => file.startsWith('blender/addon/')).sort()
  const expectedAddon = [
    'blender/addon/LICENSE',
    'blender/addon/README.md',
    'blender/addon/dsh_blender_bridge.zip',
  ]
  if (JSON.stringify(addonFiles) !== JSON.stringify(expectedAddon)) {
    errors.push('tarball blender/addon set is ' + JSON.stringify(addonFiles))
  }
  if (list.filter((file) => file.endsWith('.zip')).length !== 1) {
    errors.push('tarball must ship exactly one extension zip')
  }
  for (const prefix of ['docs/', 'tests/', 'src/', 'contracts/', 'blender/python/']) {
    if (prefix === 'blender/python/') continue
    if (list.some((file) => file.startsWith(prefix))) {
      errors.push('tarball ships development tree ' + prefix)
    }
  }
  if (list.some((file) => file.startsWith('lib/surfaces/web/'))) {
    errors.push('tarball ships lib/surfaces/web source')
  }
  if (list.some((file) => file.includes('client.next'))) {
    errors.push('tarball ships client.next artifact')
  }
  if (list.some((file) => file.endsWith('.ts') && !file.endsWith('.d.ts'))) {
    errors.push('tarball ships TypeScript source')
  }
  if (list.some((file) => file.startsWith('runtime/') && /\.(?:ts|mts)$/.test(file))) {
    errors.push('tarball ships runtime TypeScript')
  }
  const runtimeDependencies = (pkg && pkg.dependencies) || {}
  const dependencies = Object.keys(runtimeDependencies)
  for (const dependency of dependencies) {
    if (!ALLOWED_RUNTIME_DEPENDENCIES.includes(dependency)) {
      errors.push('tarball adds runtime dependency: ' + dependency)
    }
  }
  for (const [dependency, expectedVersion] of Object.entries(REQUIRED_RUNTIME_DEPENDENCIES)) {
    if (!Object.prototype.hasOwnProperty.call(runtimeDependencies, dependency)) {
      errors.push(
        'tarball missing required runtime dependency: ' + dependency + '@' + expectedVersion,
      )
      continue
    }
    if (runtimeDependencies[dependency] !== expectedVersion) {
      errors.push(
        'tarball runtime dependency ' +
          dependency +
          ' must be pinned to ' +
          expectedVersion +
          ' (found ' +
          String(runtimeDependencies[dependency]) +
          ')',
      )
    }
  }
  const devDependencies = (pkg && pkg.devDependencies) || {}
  for (const [dependency, expectedVersion] of Object.entries(REQUIRED_DEV_DEPENDENCIES)) {
    if (!Object.prototype.hasOwnProperty.call(devDependencies, dependency)) {
      errors.push(
        'devDependencies missing ' + dependency + '@' + expectedVersion + ' (dev-only viewer)',
      )
      continue
    }
    if (devDependencies[dependency] !== expectedVersion) {
      errors.push(
        'devDependency ' +
          dependency +
          ' must be pinned to ' +
          expectedVersion +
          ' (found ' +
          String(devDependencies[dependency]) +
          ')',
      )
    }
  }
  return { ok: errors.length === 0, errors }
}

export function selfTest() {
  const pkg = {
    files: [
      'lib/index.js',
      'lib/client.js',
      'lib/**/*.js',
      'blender/addon/dsh_blender_bridge.zip',
      'blender/addon/README.md',
      'blender/addon/LICENSE',
      'runtime/vision/worker/**/*.py',
      'runtime/vision/requirements.lock',
      'runtime/vision/assets/GPU-DIY.md',
      'vendor/win-hidden-desktop/dsh-blender-hidden-desktop.exe',
      'vendor/win-hidden-desktop/build.json',
      'skills/**',
      'README.md',
      'LICENSE',
      '!lib/surfaces/web/**',
      '!lib/client.next.js',
    ],
    dependencies: {
      '@napi-rs/keyring': '2.1.3',
      pino: '10.4.0',
      'pino-roll': '4.0.0',
      'prom-client': '15.1.3',
    },
    devDependencies: { 'pino-pretty': '13.2.0' },
  }
  const valid = [
    'package.json',
    'lib/index.js',
    'lib/client.js',
    'lib/runtime/gateway.js',
    'lib/runtime/catalog/index.js',
    'lib/runtime/diagnostics/cli.js',
    'lib/runtime/tripo/module.js',
    'lib/runtime/tripo/os-keyring-vault.js',
    'blender/addon/dsh_blender_bridge.zip',
    'blender/addon/README.md',
    'blender/addon/LICENSE',
    'runtime/vision/worker/main.py',
    'runtime/vision/requirements.lock',
    'runtime/vision/assets/GPU-DIY.md',
    'vendor/win-hidden-desktop/dsh-blender-hidden-desktop.exe',
    'vendor/win-hidden-desktop/build.json',
    'skills/blender-modeling/SKILL.md',
  ]
  const failures = []
  const expectCase = (name, result, shouldPass) => {
    if (result.ok !== shouldPass) failures.push(name + ': ' + result.errors.join('; '))
  }
  expectCase('valid fixture', checkPackFiles(valid, pkg), true)
  expectCase('undeclared file', checkPackFiles([...valid, 'src/secret.ts'], pkg), false)
  expectCase(
    'missing asset',
    checkPackFiles(
      valid.filter((file) => file !== 'blender/addon/dsh_blender_bridge.zip'),
      pkg,
    ),
    false,
  )
  expectCase('excluded client.next', checkPackFiles([...valid, 'lib/client.next.js'], pkg), false)
  expectCase(
    'missing required runtime dependency',
    checkPackFiles(valid, { ...pkg, dependencies: {} }),
    false,
  )
  expectCase(
    'wrong runtime dependency pin',
    checkPackFiles(valid, { ...pkg, dependencies: { ...pkg.dependencies, pino: '10.3.0' } }),
    false,
  )
  expectCase(
    'unapproved runtime dependency',
    checkPackFiles(valid, {
      ...pkg,
      dependencies: { ...pkg.dependencies, 'unapproved-runtime': '1.0.0' },
    }),
    false,
  )
  expectCase(
    'pino-pretty in runtime dependencies',
    checkPackFiles(valid, {
      ...pkg,
      dependencies: { ...pkg.dependencies, 'pino-pretty': '13.2.0' },
    }),
    false,
  )
  expectCase(
    'missing pino-pretty devDependency',
    checkPackFiles(valid, { ...pkg, devDependencies: {} }),
    false,
  )
  expectCase(
    'wrong pino-pretty dev pin',
    checkPackFiles(valid, { ...pkg, devDependencies: { 'pino-pretty': '13.2.1' } }),
    false,
  )
  expectCase(
    'missing diagnostics cli',
    checkPackFiles(
      valid.filter((file) => file !== 'lib/runtime/diagnostics/cli.js'),
      pkg,
    ),
    false,
  )
  expectCase('wrong version', checkVersion('3.1.0-alpha.2', '3.1.0-alpha.1'), false)
  expectCase('matching version', checkVersion('3.1.0-alpha.2', '3.1.0-alpha.2'), true)
  const linuxGnu = offlineDependencySpecs({ platform: 'linux', arch: 'x64', libc: 'glibc' })
  if (
    linuxGnu.specs[0] !== '@napi-rs/keyring@2.1.3' ||
    linuxGnu.specs[1] !== '@napi-rs/keyring-linux-x64-gnu@2.1.3'
  ) {
    failures.push('linux gnu platform cache specs mismatch: ' + linuxGnu.specs.join(', '))
  }
  for (const required of [
    'pino@10.4.0',
    'pino-roll@4.0.0',
    'prom-client@15.1.3',
    'thread-stream@4.2.1',
    'date-fns@4.4.0',
    'tdigest@0.1.3',
  ]) {
    if (!linuxGnu.specs.includes(required)) failures.push('linux gnu cache missing ' + required)
  }
  if (linuxGnu.specs.some((spec) => spec.startsWith('pino-pretty@'))) {
    failures.push('offline cache must not include dev-only pino-pretty')
  }
  const linuxMusl = offlineDependencySpecs({ platform: 'linux', arch: 'arm64', libc: 'musl' })
  if (linuxMusl.specs[1] !== '@napi-rs/keyring-linux-arm64-musl@2.1.3') {
    failures.push('linux musl platform cache specs mismatch: ' + linuxMusl.specs.join(', '))
  }
  const windows = offlineDependencySpecs({ platform: 'win32', arch: 'x64' })
  if (windows.specs[1] !== '@napi-rs/keyring-win32-x64-msvc@2.1.3') {
    failures.push('windows platform cache specs mismatch: ' + windows.specs.join(', '))
  }
  let unsupportedThrew = false
  try {
    keyringNativePackage({ platform: 'aix', arch: 'ppc64' })
  } catch {
    unsupportedThrew = true
  }
  if (!unsupportedThrew) failures.push('unsupported platform should fail')
  return { ok: failures.length === 0, errors: failures }
}

function main() {
  if (process.argv[2] === '--self-test') {
    const result = selfTest()
    if (!result.ok) {
      for (const error of result.errors) console.error('install-smoke-contract: ' + error)
      process.exit(1)
    }
    console.log('install-smoke-contract: self-test ok')
    return
  }
  console.error('install-smoke-contract: expected --self-test')
  process.exit(2)
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  main()
}
