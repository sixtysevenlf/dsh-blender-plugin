import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import * as paths from '../../../runtime/paths.js'
import { createPaths } from '../../../runtime/paths/create.js'
import { readPyManifest } from '../../../runtime/paths/manifest.js'
import { CFG, IS_WSL } from '../../../runtime/config.js'

const FIXTURE = JSON.parse(fs.readFileSync('tests/fixtures/paths-characterization.json', 'utf8'))

function normalize(value: unknown): unknown {
  const root = process.cwd()
  const home = process.env.HOME || process.env.USERPROFILE || ''
  if (Array.isArray(value)) return value.map(normalize)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key,
        normalize(entry),
      ]),
    )
  }
  if (typeof value !== 'string') return value
  return value
    .split(root)
    .join('<pkg>')
    .split(root.split(path.sep).join('/'))
    .join('<pkg>')
    .split(home)
    .join('<home>')
    .split(home.split(path.sep).join('/'))
    .join('<home>')
}

describe('runtime path characterization', () => {
  it('createPaths reproduces the façade exports field by field', () => {
    const manifest = readPyManifest(
      JSON.parse(
        fs.readFileSync(path.join(paths.PY_ROOT, 'dsh_blender_runtime', 'modules.json'), 'utf8'),
      ),
    )
    const created = createPaths({
      pyRoot: paths.PY_ROOT,
      config: CFG,
      env: process.env,
      isWsl: IS_WSL,
      distro: process.env.WSL_DISTRO_NAME || 'Ubuntu',
      hasWindowsMount: fs.existsSync('/mnt/c'),
      manifest,
      exists: fs.existsSync,
    })
    for (const key of Object.keys(FIXTURE.values)) {
      const createdValue = (created as unknown as Record<string, unknown>)[key]
      if (createdValue === undefined) continue
      expect(createdValue, key).toEqual((paths as unknown as Record<string, unknown>)[key])
    }
  })

  it('keeps the pre-migration values', () => {
    for (const [key, expected] of Object.entries(FIXTURE.values)) {
      expect(normalize((paths as unknown as Record<string, unknown>)[key]), key).toEqual(expected)
    }
  })
})
