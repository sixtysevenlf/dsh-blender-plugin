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
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const REQUIRED_FILES = [
  'lib/index.js',
  'lib/client.js',
  'lib/runtime/gateway.js',
  'lib/runtime/catalog/index.js',
  'blender/addon/dsh_blender_bridge.zip',
  'blender/addon/README.md',
  'blender/addon/LICENSE',
  'runtime/vision/worker/main.py',
  'runtime/vision/requirements.lock',
  'runtime/vision/assets/GPU-DIY.md',
  'vendor/win-hidden-desktop/dsh-blender-hidden-desktop.exe',
  'vendor/win-hidden-desktop/build.json',
]

export const ALLOWED_RUNTIME_DEPENDENCIES = []

export const FIX_HINTS = {
  'lib/index.js': 'run npm run build',
  'lib/client.js': 'run npm run build',
  'lib/runtime/gateway.js': 'run npm run build',
  'lib/runtime/catalog/index.js': 'run npm run build',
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
  const dependencies = Object.keys((pkg && pkg.dependencies) || {})
  for (const dependency of dependencies) {
    if (!ALLOWED_RUNTIME_DEPENDENCIES.includes(dependency)) {
      errors.push('tarball adds runtime dependency: ' + dependency)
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
  }
  const valid = [
    'package.json',
    'lib/index.js',
    'lib/client.js',
    'lib/runtime/gateway.js',
    'lib/runtime/catalog/index.js',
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
  expectCase(
    'undeclared file',
    checkPackFiles([...valid, 'src/secret.ts'], pkg),
    false,
  )
  expectCase(
    'missing asset',
    checkPackFiles(
      valid.filter((file) => file !== 'blender/addon/dsh_blender_bridge.zip'),
      pkg,
    ),
    false,
  )
  expectCase(
    'excluded client.next',
    checkPackFiles([...valid, 'lib/client.next.js'], pkg),
    false,
  )
  expectCase('wrong version', checkVersion('3.1.0-alpha.2', '3.1.0-alpha.1'), false)
  expectCase('matching version', checkVersion('3.1.0-alpha.2', '3.1.0-alpha.2'), true)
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

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main()
}
