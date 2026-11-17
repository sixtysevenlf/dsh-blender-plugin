import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  checkVersions,
  entryDigest,
  writeVersions,
  VERSIONS_FILE,
} from '../../../../scripts/gen-py-versions.mjs'

const ROOT = path.resolve(__dirname, '../../../..')

/** A minimal package root: modules.json + one module + one package module. */
function seedTree(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'py-versions-'))
  const pkg = path.join(dir, 'blender', 'python', 'dsh_blender_runtime')
  fs.mkdirSync(path.join(pkg, 'core'), { recursive: true })
  fs.mkdirSync(path.join(pkg, 'render', 'pkgmod'), { recursive: true })
  fs.writeFileSync(
    path.join(pkg, 'modules.json'),
    JSON.stringify({
      version: 1,
      domains: ['core', 'render'],
      modules: { one: 'core', pkgmod: 'render' },
      packages: ['pkgmod'],
    }),
  )
  fs.writeFileSync(path.join(pkg, 'core', 'one.py'), '"""one."""\n__version__ = "1.0.0"\n')
  fs.writeFileSync(path.join(pkg, 'render', 'pkgmod', '__init__.py'), '__version__ = "2.0.0"\n')
  return dir
}

function edit(file: string, from: string, to: string): void {
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(from, to))
}

describe('config/py-versions.json freeze', () => {
  it('is current for the committed tree', () => {
    expect(checkVersions(ROOT)).toEqual([])
  })

  it('accepts both <name>.py and <name>/__init__.py entries', () => {
    const root = seedTree()
    const document = writeVersions(root)
    expect(Object.keys(document.modules).sort()).toEqual(['one', 'pkgmod'])
    expect(document.modules.pkgmod.version).toBe('2.0.0')
    expect(checkVersions(root)).toEqual([])
  })

  it('fails when content changes without a version bump', () => {
    const root = seedTree()
    writeVersions(root)
    edit(
      path.join(root, 'blender', 'python', 'dsh_blender_runtime', 'core', 'one.py'),
      '"""one."""',
      '"""one changed."""',
    )
    const failures = checkVersions(root)
    expect(
      failures.some((line: string) =>
        line.startsWith('one: content changed at __version__ = 1.0.0'),
      ),
    ).toBe(true)
  })

  it('fails when the version is bumped without regenerating', () => {
    const root = seedTree()
    writeVersions(root)
    edit(
      path.join(root, 'blender', 'python', 'dsh_blender_runtime', 'core', 'one.py'),
      '1.0.0',
      '1.0.1',
    )
    const failures = checkVersions(root)
    expect(
      failures.some((line: string) => line.startsWith('one: version changed 1.0.0 -> 1.0.1')),
    ).toBe(true)
  })

  it('fails when a module is added, removed, or loses __version__', () => {
    const root = seedTree()
    writeVersions(root)
    fs.writeFileSync(
      path.join(root, 'blender', 'python', 'dsh_blender_runtime', 'core', 'two.py'),
      '__version__ = "1.0.0"\n',
    )
    const modulesFile = path.join(root, 'blender', 'python', 'dsh_blender_runtime', 'modules.json')
    const manifest = JSON.parse(fs.readFileSync(modulesFile, 'utf8'))
    manifest.modules.two = 'core'
    fs.writeFileSync(modulesFile, JSON.stringify(manifest))
    expect(checkVersions(root)).toContain(
      'two: unregistered module — run `node scripts/gen-py-versions.mjs`',
    )

    writeVersions(root)
    edit(
      path.join(root, 'blender', 'python', 'dsh_blender_runtime', 'core', 'two.py'),
      '__version__ = "1.0.0"\n',
      '',
    )
    expect(() => checkVersions(root)).toThrow(/core\/two.py has no module-level __version__/)
  })

  it('keeps the committed freeze consistent with modules.json', () => {
    const committed = JSON.parse(fs.readFileSync(path.join(ROOT, VERSIONS_FILE), 'utf8'))
    const manifest = JSON.parse(
      fs.readFileSync(
        path.join(ROOT, 'blender', 'python', 'dsh_blender_runtime', 'modules.json'),
        'utf8',
      ),
    )
    expect(Object.keys(committed.modules).sort()).toEqual(Object.keys(manifest.modules).sort())
    for (const [name, entry] of Object.entries(
      committed.modules as Record<string, { sha256: string }>,
    )) {
      const file = fs.existsSync(
        path.join(
          ROOT,
          'blender',
          'python',
          'dsh_blender_runtime',
          manifest.modules[name],
          name + '.py',
        ),
      )
        ? path.join(
            ROOT,
            'blender',
            'python',
            'dsh_blender_runtime',
            manifest.modules[name],
            name + '.py',
          )
        : path.join(
            ROOT,
            'blender',
            'python',
            'dsh_blender_runtime',
            manifest.modules[name],
            name,
            '__init__.py',
          )
      expect(entryDigest(file)).toBe(entry.sha256)
    }
  })
})
