import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ALLOWED_RUNTIME_DEPENDENCIES,
  REQUIRED_DEV_DEPENDENCIES,
  REQUIRED_RUNTIME_DEPENDENCIES,
  diagnoseTarball,
  keyringNativePackage,
  offlineDependencySpecs,
  readTarballEntries,
  requirePreparedOfflineCache,
  REQUIRED_FILES,
} from '../../../scripts/checks/install-smoke-contract.mjs'
import { pkgPath } from '../../helpers/pkg'
import { writeTarGz } from '../../helpers/tar-fixture'

const pkg = JSON.parse(fs.readFileSync(pkgPath('package.json'), 'utf8'))
const dirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-smoke-diag-'))
  dirs.push(dir)
  return dir
}

function fixtureEntries(): Array<[string, Buffer]> {
  const names = Array.from(new Set([...REQUIRED_FILES, 'package.json']))
  return names.map((name) => [name, Buffer.from('fixture:' + name + '\n')])
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('install smoke tarball diagnosis fixtures', () => {
  it('reads a fixture tarball, removes assets, and reports structured failures', () => {
    const dir = tempDir()
    const complete = path.join(dir, 'complete.tgz')
    const entries = fixtureEntries()
    writeTarGz(complete, entries)

    const read = readTarballEntries(complete)
    expect(read).toEqual(entries.map(([name]) => name).sort())
    const clean = diagnoseTarball(complete, pkg)
    expect(clean.ok).toBe(true)
    expect(clean.files).toEqual(read)

    const cases = [
      ['blender/addon/dsh_blender_bridge.zip', 'build:extension'],
      ['lib/client.js', 'npm run build'],
      ['lib/runtime/diagnostics/cli.js', 'npm run build'],
      ['runtime/vision/assets/GPU-DIY.md', 'restore'],
    ] as const
    for (const [missing, fix] of cases) {
      const variant = path.join(dir, missing.replaceAll('/', '_') + '.tgz')
      writeTarGz(
        variant,
        entries.filter(([name]) => name !== missing),
      )
      const variantEntries = readTarballEntries(variant)
      expect(variantEntries, missing).not.toContain(missing)

      const result = diagnoseTarball(variant, pkg)
      expect(result.ok, missing).toBe(false)
      const text = result.errors.join('\n')
      expect(text, missing).toContain(missing)
      expect(text, missing).toContain(fix)
      expect(text, missing).not.toMatch(/ENOENT/)
    }
  })

  it('requires the pinned approved production runtime dependencies and dev-only pino-pretty', () => {
    expect(ALLOWED_RUNTIME_DEPENDENCIES).toEqual([
      '@napi-rs/keyring',
      'pino',
      'pino-roll',
      'prom-client',
    ])
    expect(REQUIRED_RUNTIME_DEPENDENCIES).toEqual({
      '@napi-rs/keyring': '2.1.3',
      pino: '10.4.0',
      'pino-roll': '4.0.0',
      'prom-client': '15.1.3',
    })
    expect(REQUIRED_DEV_DEPENDENCIES).toEqual({ 'pino-pretty': '13.2.0' })

    const dir = tempDir()
    const complete = path.join(dir, 'deps.tgz')
    writeTarGz(complete, fixtureEntries())

    const missing = diagnoseTarball(complete, { ...pkg, dependencies: {} })
    expect(missing.ok).toBe(false)
    const missingText = missing.errors.join('\n')
    for (const [dependency, version] of Object.entries(REQUIRED_RUNTIME_DEPENDENCIES)) {
      expect(missingText).toContain(
        'missing required runtime dependency: ' + dependency + '@' + version,
      )
    }

    for (const [dependency, version] of Object.entries(REQUIRED_RUNTIME_DEPENDENCIES)) {
      const wrongPin = diagnoseTarball(complete, {
        ...pkg,
        dependencies: { ...pkg.dependencies, [dependency]: '0.0.1' },
      })
      expect(wrongPin.ok, dependency).toBe(false)
      expect(wrongPin.errors.join('\n'), dependency).toContain(
        dependency + ' must be pinned to ' + version,
      )
    }

    const unapproved = diagnoseTarball(complete, {
      ...pkg,
      dependencies: { ...pkg.dependencies, 'unapproved-runtime': '1.0.0' },
    })
    expect(unapproved.ok).toBe(false)
    expect(unapproved.errors.join('\n')).toContain(
      'tarball adds runtime dependency: unapproved-runtime',
    )

    const prettyRuntime = diagnoseTarball(complete, {
      ...pkg,
      dependencies: { ...pkg.dependencies, 'pino-pretty': '13.2.0' },
    })
    expect(prettyRuntime.ok).toBe(false)
    expect(prettyRuntime.errors.join('\n')).toContain(
      'tarball adds runtime dependency: pino-pretty',
    )

    const devDependencies = { ...pkg.devDependencies }
    delete devDependencies['pino-pretty']
    const missingPretty = diagnoseTarball(complete, { ...pkg, devDependencies })
    expect(missingPretty.ok).toBe(false)
    expect(missingPretty.errors.join('\n')).toContain('devDependencies missing pino-pretty@13.2.0')

    const wrongPretty = diagnoseTarball(complete, {
      ...pkg,
      devDependencies: { ...pkg.devDependencies, 'pino-pretty': '13.2.1' },
    })
    expect(wrongPretty.ok).toBe(false)
    expect(wrongPretty.errors.join('\n')).toContain(
      'devDependency pino-pretty must be pinned to 13.2.0',
    )
  })

  it('selects pinned runtime dependencies, keyring native package and transitive cache specs', () => {
    const win = offlineDependencySpecs({ platform: 'win32', arch: 'x64' })
    expect(win.packages.slice(0, 2)).toEqual([
      '@napi-rs/keyring',
      '@napi-rs/keyring-win32-x64-msvc',
    ])
    expect(win.specs.slice(0, 2)).toEqual([
      '@napi-rs/keyring@2.1.3',
      '@napi-rs/keyring-win32-x64-msvc@2.1.3',
    ])
    for (const spec of [
      'pino@10.4.0',
      'pino-roll@4.0.0',
      'prom-client@15.1.3',
      'thread-stream@4.2.1',
      'date-fns@4.4.0',
      'tdigest@0.1.3',
    ]) {
      expect(win.specs, spec).toContain(spec)
    }
    expect(win.specs).not.toContain('pino-pretty@13.2.0')
    expect(win.packages).not.toContain('pino-pretty')

    const linuxGnu = offlineDependencySpecs({ platform: 'linux', arch: 'x64', libc: 'glibc' })
    expect(linuxGnu.packages.slice(0, 2)).toEqual([
      '@napi-rs/keyring',
      '@napi-rs/keyring-linux-x64-gnu',
    ])
    expect(linuxGnu.specs.slice(0, 2)).toEqual([
      '@napi-rs/keyring@2.1.3',
      '@napi-rs/keyring-linux-x64-gnu@2.1.3',
    ])
    expect(linuxGnu.specs).toContain('pino@10.4.0')

    const linuxMusl = offlineDependencySpecs({ platform: 'linux', arch: 'x64', libc: 'musl' })
    expect(linuxMusl.packages.slice(0, 2)).toEqual([
      '@napi-rs/keyring',
      '@napi-rs/keyring-linux-x64-musl',
    ])
    expect(linuxMusl.specs.slice(0, 2)).toEqual([
      '@napi-rs/keyring@2.1.3',
      '@napi-rs/keyring-linux-x64-musl@2.1.3',
    ])
    expect(linuxMusl.specs).toContain('prom-client@15.1.3')
    expect(keyringNativePackage({ platform: 'darwin', arch: 'arm64' })).toBe(
      '@napi-rs/keyring-darwin-arm64',
    )
    expect(() => keyringNativePackage({ platform: 'aix', arch: 'ppc64' })).toThrow(
      /unsupported @napi-rs\/keyring native platform/,
    )
  })

  it('requires a prepared non-empty offline cache directory', () => {
    const dir = tempDir()
    expect(() => requirePreparedOfflineCache(dir)).toThrow(/empty/)
    const cache = path.join(dir, 'prepared-cache')
    fs.mkdirSync(cache)
    fs.writeFileSync(path.join(cache, 'entry'), 'prepared')
    expect(requirePreparedOfflineCache(cache)).toBe(path.resolve(cache))
    expect(() => requirePreparedOfflineCache(path.join(dir, 'missing'))).toThrow(/missing/)
  })
})
