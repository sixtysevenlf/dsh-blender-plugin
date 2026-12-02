import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { createPaths } from '../../../runtime/paths/create.js'
import { readPyManifest } from '../../../runtime/paths/manifest.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'
import { isWsl } from '../../../runtime/config/platform.js'

const RUNTIME = createRuntimeEnv()
const CONFIG = RUNTIME.config

// Linux records path separators as `/`; keep the Windows fixture byte-for-byte
// and select per platform instead of normalizing separators away.
const FIXTURE_FILE =
  process.platform === 'linux' ? 'paths-characterization.linux.json' : 'paths-characterization.json'
const FIXTURE = JSON.parse(fs.readFileSync(`tests/fixtures/${FIXTURE_FILE}`, 'utf8'))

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

function buildCreated() {
  const manifest = readPyManifest(
    JSON.parse(
      fs.readFileSync(
        path.join(RUNTIME.paths.PY_ROOT, 'dsh_blender_runtime', 'modules.json'),
        'utf8',
      ),
    ),
  )
  return createPaths({
    pyRoot: RUNTIME.paths.PY_ROOT,
    config: CONFIG,
    env: process.env,
    isWsl: isWsl(),
    distro: process.env.WSL_DISTRO_NAME || 'Ubuntu',
    hasWindowsMount: fs.existsSync('/mnt/c'),
    manifest,
    exists: fs.existsSync,
  })
}

describe('runtime path characterization', () => {
  it('keeps the pre-migration values', () => {
    const created = buildCreated() as unknown as Record<string, unknown>
    for (const [key, expected] of Object.entries(FIXTURE.values)) {
      // BLENDER_EXE is a config input (the machine's Blender install), not a
      // computed path; config-characterization pins the input/output pair.
      if (key === 'BLENDER_EXE') continue
      if (created[key] === undefined) continue
      expect(normalize(created[key]), key).toEqual(expected)
    }
    expect(created.BLENDER_EXE).toBe(CONFIG.blenderExe)
  })
})
