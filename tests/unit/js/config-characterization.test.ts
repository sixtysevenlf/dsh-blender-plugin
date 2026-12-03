import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig } from '../../../runtime/config/load.js'
import { PKG_ROOT, pkgPath } from '../../helpers/pkg'

// Linux records path separators as `/`; keep the Windows fixture byte-for-byte
// and select per platform instead of normalizing separators away.
const FIXTURE_FILE =
  process.platform === 'linux'
    ? 'config-characterization.linux.json'
    : 'config-characterization.json'
const FIXTURE = JSON.parse(fs.readFileSync(pkgPath('tests', 'fixtures', FIXTURE_FILE), 'utf8'))

function normalize(value: unknown, root: string): unknown {
  if (Array.isArray(value)) return value.map((entry) => normalize(entry, root))
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key,
        normalize(entry, root),
      ]),
    )
  }
  if (typeof value !== 'string') return value
  return value
    .split(root)
    .join('<root>')
    .split(root.split(path.sep).join('/'))
    .join('<root>')
    .replace(/plugin-pid-\d+/, 'plugin-pid-<pid>')
}

describe('loadConfig characterization', () => {
  it('matches the pre-migration CFG for the same env, home and files', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cfgchar-'))
    try {
      fs.mkdirSync(path.join(root, 'home'), { recursive: true })
      fs.mkdirSync(path.join(root, 'fake-home'), { recursive: true })
      fs.mkdirSync(path.join(root, 'work'), { recursive: true })
      fs.writeFileSync(
        path.join(root, 'explicit.json'),
        JSON.stringify({
          httpPort: 40123,
          gatewayPort: 40124,
          leaseTtlMs: 1234,
          features: { virtualGui: 'off', dnn: false },
          workDir: path.join(root, 'work'),
        }),
      )
      fs.writeFileSync(
        path.join(root, 'home', 'dsh-blender.config.json'),
        JSON.stringify({ addonPort: 9999 }),
      )
      const env = {
        ...process.env,
        DSH_BLENDER_HOME: path.join(root, 'home'),
        DSH_BLENDER_CONFIG: path.join(root, 'explicit.json'),
        DSH_BLENDER_EXE: 'C:/Fake/Blender/blender.exe',
        DSH_BLENDER_HOLDER: 'fixed-holder',
        HOME: path.join(root, 'fake-home'),
        USERPROFILE: path.join(root, 'fake-home'),
      }
      const loaded = loadConfig({
        env,
        home: path.join(root, 'home'),
        pkgRoot: PKG_ROOT,
        readFile: (file) => fs.readFileSync(file, 'utf8'),
      })
      // fileConfig is a new composition field; the fixture pins the pre-split CFG shape.
      const config: Record<string, unknown> = { ...loaded.config }
      delete config.fileConfig
      expect(normalize(config, root)).toEqual(FIXTURE)
      expect(loaded.config.fileConfig.addonPort).toBe(9999)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
