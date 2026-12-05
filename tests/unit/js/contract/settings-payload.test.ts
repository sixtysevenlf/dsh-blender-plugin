import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  buildManifest,
  buildSettings,
  settingsFormOf,
  validateSettings,
  validateSettingsAck,
  validateSettingsUpdateAck,
} from '../../../../runtime/transport/settings.js'
import { createRuntimeEnv } from '../../../../runtime/app-context.js'

const RUNTIME = createRuntimeEnv()

const roots: string[] = []

function scratch(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-payload-'))
  roots.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true })
})

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
}

const ONE_PY = `"""one."""
__version__ = "1.0.0"
`
const PKG_INIT = `"""pkg."""
__version__ = "2.0.0"
`

function seedPackage(): string {
  const dir = scratch()
  write(
    path.join(dir, 'modules.json'),
    JSON.stringify({
      version: 1,
      domains: ['core'],
      packages: ['pkg'],
      modules: { one: 'core', pkg: 'core' },
    }),
  )
  write(path.join(dir, 'core', 'one.py'), '"""one."""\n__version__ = "1.0.0"\n')
  write(path.join(dir, 'core', 'pkg', '__init__.py'), '"""pkg."""\n__version__ = "2.0.0"\n')
  return dir
}

function hashText(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex')
}

function runtimePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runtime: {
      root: 'D:\\work\\py',
      form: 'drive',
      manifest: { 'core/one.py': 'a'.repeat(64) },
      versions: { one: '1.0.0' },
      manifest_ms: 12,
      ...overrides,
    },
  }
}

describe('settingsFormOf', () => {
  it('classifies drive, unc and posix roots', () => {
    expect(settingsFormOf('D:\\work\\py')).toBe('drive')
    expect(settingsFormOf('d:/work/py')).toBe('drive')
    expect(settingsFormOf('\\\\wsl.localhost\\Ubuntu\\work\\py')).toBe('unc')
    expect(settingsFormOf('/mnt/d/work/py')).toBe('posix')
    expect(settingsFormOf('relative/py')).toBe('posix')
  })
})

describe('buildManifest', () => {
  it('hashes every shipped .py file with module versions', () => {
    const dir = seedPackage()
    const built = buildManifest(dir)
    expect(Object.keys(built.manifest).sort()).toEqual(['core/one.py', 'core/pkg/__init__.py'])
    expect(built.manifest['core/one.py']).toBe(hashText(ONE_PY))
    expect(built.manifest['core/pkg/__init__.py']).toBe(hashText(PKG_INIT))
    expect(built.versions).toEqual({ one: '1.0.0', pkg: '2.0.0' })
    expect(built.manifest_ms).toBeGreaterThanOrEqual(0)
  })

  it('hashes both a file and a package when both exist', () => {
    const dir = seedPackage()
    write(path.join(dir, 'core', 'pkg.py'), 'stale\n__version__ = "9.9.9"\n')
    const built = buildManifest(dir)
    expect(built.manifest['core/pkg/__init__.py']).toBeDefined()
    expect(built.manifest['core/pkg.py']).toBeDefined()
  })

  it('skips an entry whose file is missing instead of throwing', () => {
    const dir = seedPackage()
    fs.rmSync(path.join(dir, 'core', 'one.py'))
    const built = buildManifest(dir)
    expect(built.manifest['core/one.py']).toBeUndefined()
    expect(built.manifest['core/pkg/__init__.py']).toBeDefined()
  })

  it('walks nested generated files and ignores bytecode', () => {
    const dir = seedPackage()
    write(path.join(dir, 'kernel', 'runner.py'), 'runner\n')
    write(path.join(dir, 'generated', 'registry.py'), 'registry\n')
    write(path.join(dir, '__pycache__', 'one.py'), 'cached\n')
    write(path.join(dir, 'core', 'one.pyc'), 'bytecode\n')
    const built = buildManifest(dir)
    expect(built.manifest['kernel/runner.py']).toBeDefined()
    expect(built.manifest['generated/registry.py']).toBeDefined()
    expect(Object.keys(built.manifest).some((key) => key.includes('__pycache__'))).toBe(false)
    expect(Object.keys(built.manifest).some((key) => key.endsWith('.pyc'))).toBe(false)
  })

  it('reports an EOL-only difference', () => {
    const dir = seedPackage()
    const first = buildManifest(dir)
    write(path.join(dir, 'core', 'one.py'), 'one\r\nversion\r\n')
    const second = buildManifest(dir)
    expect(second.manifest['core/one.py']).not.toBe(first.manifest['core/one.py'])
  })

  it('returns an empty manifest when the tree has no .py files', () => {
    const dir = scratch()
    const built = buildManifest(dir)
    expect(built.manifest).toEqual({})
    expect(built.versions).toEqual({})
  })
})

describe('buildSettings on the repository tree', () => {
  it('covers the full shipped .py tree with 64-hex digests', () => {
    const { settings } = buildSettings(RUNTIME)
    const runtime = settings.runtime
    expect(runtime.root.replace(/\\/g, '/').endsWith('blender/python')).toBe(true)
    expect(runtime.form).toMatch(/^(posix|drive|unc)$/)
    const keys = Object.keys(runtime.manifest)
    expect(keys.length).toBeGreaterThan(100)
    expect(keys).not.toContain('modules.json')
    for (const key of keys) {
      expect(key).toMatch(/\.py$/)
      expect(runtime.manifest[key]).toMatch(/^[0-9a-f]{64}$/)
    }
    expect(Object.keys(runtime.versions).length).toBeGreaterThan(0)
    expect(runtime.manifest_ms).toBeGreaterThanOrEqual(0)
  })

  it('carries the path facts `_paths_live` reads', () => {
    const { settings } = buildSettings(RUNTIME)
    expect(settings.env).toEqual(RUNTIME.paths.ENV_SETTINGS)
    expect(['windows', 'wsl', 'macos', 'linux']).toContain(settings.env?.os)
    expect(settings.env?.distro).toBeTruthy()
  })
})

describe('validateSettings', () => {
  it('accepts the payload the host builds', () => {
    expect(validateSettings(buildSettings(RUNTIME).settings)).toMatchObject({ ok: true })
  })

  it('names the missing runtime block', () => {
    const result = validateSettings({})
    expect(result).toMatchObject({ ok: false, code: 'missing_field', key: 'settings.runtime' })
  })

  it('rejects an unknown path form and a non-hex digest', () => {
    const form = validateSettings(runtimePayload({ form: 'windows' }))
    expect(form.ok).toBe(false)
    if (!form.ok) expect(form.message).toContain('posix / drive / unc')

    const digest = validateSettings(runtimePayload({ manifest: { 'core/one.py': 'XYZ' } }))
    expect(digest.ok).toBe(false)
    if (!digest.ok) expect(digest.key).toBe('settings.runtime.manifest.core/one.py')
  })

  it('rejects a manifest key outside the layout contract', () => {
    const result = validateSettings(
      runtimePayload({ manifest: { 'core/one.txt': 'a'.repeat(64) } }),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('不允许字段')
  })

  it('accepts an unknown top-level key so a newer host can add one', () => {
    // Forward compatibility: the add-on reports unknown keys as `ignored` with a
    // reason instead of refusing the whole handshake.
    expect(validateSettings({ ...runtimePayload(), timeouts: {} })).toMatchObject({ ok: true })
  })

  it('rejects path facts outside the contract', () => {
    const bad = validateSettings({ ...runtimePayload(), env: { os: 'plan9', distro: 'x' } })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.message).toContain('windows / wsl / macos / linux')

    const missing = validateSettings({ ...runtimePayload(), env: { os: 'windows' } })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.key).toBe('settings.env.distro')
  })

  it('rejects negative timings', () => {
    const result = validateSettings(runtimePayload({ manifest_ms: -1 }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('≥ 0')
  })
})

describe('validateSettingsAck', () => {
  const ack = {
    applied: ['runtime'],
    pending: [],
    ignored: [],
    failed: [],
    blocked: [],
    runtime: {
      root: 'D:\\work\\py',
      form: 'drive',
      manifest_mismatch: [],
      manifest_ms: 3,
      import_ms: 4,
    },
    loaded_versions: { one: '1.0.0' },
  }

  it('accepts a well-formed ack and copies arrays', () => {
    const result = validateSettingsAck(ack)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.ack.runtime.form).toBe('drive')
      expect(result.ack.applied).toEqual(['runtime'])
    }
  })

  it('rejects a missing runtime block, a bad form and negative timings', () => {
    expect(validateSettingsAck({ ...ack, runtime: undefined })).toMatchObject({ ok: false })
    expect(
      validateSettingsAck({ ...ack, runtime: { ...ack.runtime, form: 'windows' } }),
    ).toMatchObject({
      ok: false,
    })
    expect(
      validateSettingsAck({ ...ack, runtime: { ...ack.runtime, manifest_ms: -1 } }),
    ).toMatchObject({ ok: false })
  })

  it('rejects malformed bucket entries', () => {
    expect(validateSettingsAck({ ...ack, failed: [{ key: 'runtime' }] })).toMatchObject({
      ok: false,
    })
    expect(validateSettingsAck({ ...ack, blocked: [{ key: 'engine' }] })).toMatchObject({
      ok: false,
    })
  })
})

describe('validateSettingsUpdateAck', () => {
  it('accepts applied keys with optional loaded versions', () => {
    const result = validateSettingsUpdateAck({
      applied: ['engine'],
      failed: [],
      loaded_versions: { one: '1.0.0' },
      settings_rev: 1,
      epoch: 1,
    })
    expect(result).toMatchObject({ ok: true })
  })

  it('rejects a missing applied array', () => {
    expect(validateSettingsUpdateAck({ failed: [] })).toMatchObject({ ok: false })
  })
})
