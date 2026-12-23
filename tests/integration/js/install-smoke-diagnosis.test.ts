import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  diagnoseTarball,
  readTarballEntries,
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

  it('requires the pinned approved production runtime dependency', () => {
    const dir = tempDir()
    const complete = path.join(dir, 'deps.tgz')
    writeTarGz(complete, fixtureEntries())

    const missing = diagnoseTarball(complete, { ...pkg, dependencies: {} })
    expect(missing.ok).toBe(false)
    expect(missing.errors.join('\n')).toContain(
      'missing required runtime dependency: @napi-rs/keyring@2.1.3',
    )

    const wrongPin = diagnoseTarball(complete, {
      ...pkg,
      dependencies: { '@napi-rs/keyring': '2.1.2' },
    })
    expect(wrongPin.ok).toBe(false)
    expect(wrongPin.errors.join('\n')).toContain('must be pinned to 2.1.3')

    const unapproved = diagnoseTarball(complete, {
      ...pkg,
      dependencies: { '@napi-rs/keyring': '2.1.3', 'unapproved-runtime': '1.0.0' },
    })
    expect(unapproved.ok).toBe(false)
    expect(unapproved.errors.join('\n')).toContain(
      'tarball adds runtime dependency: unapproved-runtime',
    )
  })
})
