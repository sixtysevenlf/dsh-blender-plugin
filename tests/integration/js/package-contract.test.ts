import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pkgPath, PKG_ROOT } from '../../helpers/pkg'
import { ensureBuild } from '../../helpers/ensure-build'

ensureBuild()
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t14-pack-'))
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

function resolveWarmedNpmCache(): string {
  const raw = execFileSync('npm', ['config', 'get', 'cache'], {
    cwd: PKG_ROOT,
    env: process.env,
    encoding: 'utf8',
    shell: true,
    timeout: 120000,
  })
  const cache = raw.trim().split(/\r?\n/).filter(Boolean).pop() || ''
  if (!cache) throw new Error('unable to resolve npm cache for offline install')
  const resolved = path.resolve(cache)
  if (!fs.existsSync(resolved)) {
    throw new Error('warmed npm cache missing at ' + resolved + '; run npm ci first')
  }
  return resolved
}

const npmEnv = npmEnvFor({
  TEMP: tmpRoot,
  TMP: tmpRoot,
  // Reuse the real npm ci-warmed registry cache (CI runs npm ci before the gate);
  // never create an empty cache that forces ENOTCACHED in --offline installs.
  npm_config_cache: resolveWarmedNpmCache(),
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
    expect(files).toContain('lib/client.js')
    expect(files).toContain('lib/client.js.map')
    expect(files).toContain('lib/runtime/tripo/module.js')
    expect(files).toContain('lib/runtime/tripo/os-keyring-vault.js')
    expect(files).toContain('lib/runtime/tripo/capabilities.generated.js')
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

    const installed = path.join(app, 'node_modules', 'dsh-blender-plugin')
    const pkg = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8'))
    expect(pkg.name).toBe('dsh-blender-plugin')
    expect(pkg.dependencies).toMatchObject({ '@napi-rs/keyring': '2.1.3' })
    const requireFromInstalled = createRequire(path.join(installed, 'package.json'))
    const keyringEntry = requireFromInstalled.resolve('@napi-rs/keyring')
    expect(fs.existsSync(keyringEntry)).toBe(true)
    const keyringDir = path.dirname(keyringEntry)
    const keyringPkg = JSON.parse(fs.readFileSync(path.join(keyringDir, 'package.json'), 'utf8'))
    expect(keyringPkg.name).toBe('@napi-rs/keyring')
    expect(keyringPkg.version).toBe('2.1.3')
    const scopeDir = path.dirname(keyringDir)
    const nativePackages = fs
      .readdirSync(scopeDir)
      .filter((name) => name.startsWith('keyring-'))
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
    expect(fs.existsSync(path.join(installed, 'lib', 'index.js'))).toBe(true)
    expect(fs.existsSync(path.join(installed, 'lib', 'runtime', 'gateway.js'))).toBe(true)
    expect(fs.existsSync(path.join(installed, 'runtime', 'server.mjs'))).toBe(false)
    expect(fs.existsSync(path.join(installed, 'blender', 'addon', 'dsh_blender_bridge.zip'))).toBe(
      true,
    )
    expect(fs.existsSync(path.join(installed, 'skills', 'blender-modeling', 'SKILL.md'))).toBe(true)

    execFileSync(process.execPath, ['--check', path.join(installed, 'lib', 'index.js')], {
      encoding: 'utf8',
    })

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
