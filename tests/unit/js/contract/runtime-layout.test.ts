import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createRuntimeEnv } from '../../../../runtime/app-context.js'
import { testConfig } from '../../../helpers/config.js'
import { createPaths } from '../../../../runtime/paths/create.js'
import { readPyManifest } from '../../../../runtime/paths/manifest.js'

const RUNTIME = createRuntimeEnv()
const { pyModuleFile, pyModuleNames, PY_DOMAINS } = RUNTIME.paths

function shaped(isWsl: boolean, platform: NodeJS.Platform) {
  const manifest = readPyManifest(manifestJson)
  return createPaths({
    pyRoot: RUNTIME.paths.PY_ROOT,
    config: testConfig({
      workDirWin: 'C:/work',
      workDirWsl: '/home/me/work',
      blenderExe: 'C:/Blender/blender.exe',
    }),
    env: process.env,
    platform,
    isWsl,
    distro: 'Ubuntu',
    manifest,
    exists: fs.existsSync,
  })
}
import { pkgPath } from '../../../helpers/pkg'

// 唯一映射源 blender/python/dsh_blender_runtime/modules.json；这里不再维护第二份硬编码清单。
const manifestJson = JSON.parse(
  fs.readFileSync(pkgPath('blender', 'python', 'dsh_blender_runtime', 'modules.json'), 'utf8'),
)
const manifest = manifestJson as {
  version: number
  domains: string[]
  modules: Record<string, string>
}
const DOMAINS: Record<string, string[]> = Object.fromEntries(
  manifest.domains.map((d) => [
    d,
    Object.keys(manifest.modules).filter((n) => manifest.modules[n] === d),
  ]),
)
const ALL = Object.values(DOMAINS).flat()

describe('runtime domain package layout', () => {
  it('shapes the same paths on Windows and WSL', () => {
    const win = shaped(false, 'win32')
    const wsl = shaped(true, 'linux')
    expect(win.PATHS.livePngWin).toMatch(/\\/)
    expect(wsl.PATHS.livePngWsl).toContain('home')
    expect(win.toBlenderPath('D:/x.blend')).toContain('D:')
    expect(wsl.toBlenderPath('/home/me/x.blend')).toContain('home')
    expect(win.pyModuleEntry('kit').file).toBe(wsl.pyModuleEntry('kit').file)
  })

  it('keeps every registered module inside its domain package', () => {
    expect(PY_DOMAINS).toEqual([
      'kernel',
      'workflow',
      'geometry',
      'assembly',
      'render',
      'export',
      'animation',
    ])
    for (const [dom, names] of Object.entries(DOMAINS)) {
      const dir = pkgPath('blender', 'python', 'dsh_blender_runtime', dom)
      expect(
        fs.existsSync(pkgPath('blender', 'python', 'dsh_blender_runtime', dom, '__init__.py')),
      ).toBe(true)
      const present = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter(
          (entry) =>
            (entry.isFile() && entry.name.endsWith('.py') && entry.name !== '__init__.py') ||
            (entry.isDirectory() &&
              !entry.name.endsWith('_impl') &&
              fs.existsSync(path.join(dir, entry.name, '__init__.py'))),
        )
        .map((entry) => (entry.name.endsWith('.py') ? entry.name.slice(0, -3) : entry.name))
        .sort()
      for (const name of names) expect(present).toContain(name)
    }
    expect(
      fs.existsSync(
        pkgPath('blender', 'python', 'dsh_blender_runtime', 'assembly', 'assembly_features.json'),
      ),
    ).toBe(true)
    expect(fs.existsSync(pkgPath('runtime', 'ext', 'open3d_check.py'))).toBe(false)
  })

  it('maps every module name to a real file inside its domain package', () => {
    expect(pyModuleNames().length).toBe(Object.keys(manifest.modules).length)
    expect(pyModuleNames().sort()).toEqual(ALL.sort())
    for (const n of ALL) expect(fs.existsSync(pyModuleFile(n))).toBe(true)
    expect(pyModuleFile('generator')).toBe(
      pkgPath('blender', 'python', 'dsh_blender_runtime', 'geometry', 'generator.py'),
    )
    expect(pyModuleFile('uv_tools')).toBe(
      pkgPath('blender', 'python', 'dsh_blender_runtime', 'geometry', 'uv_tools.py'),
    )
    expect(pyModuleFile('kit.py')).toBe(
      pkgPath('blender', 'python', 'dsh_blender_runtime', 'kernel', 'kit.py'),
    )
  })

  it('has no flat runtime modules left', () => {
    const flat = fs
      .readdirSync(pkgPath('runtime'))
      .filter((f) => f.endsWith('.py'))
      .sort()
    expect(flat).toEqual([])
    expect(fs.readdirSync(pkgPath('blender', 'python'))).toEqual(['dsh_blender_runtime'])
  })

  it('reads the Python module registry from modules.json only', () => {
    expect(manifest.version).toBeGreaterThanOrEqual(1)
    expect(manifest.domains).toEqual([
      'kernel',
      'workflow',
      'geometry',
      'assembly',
      'render',
      'export',
      'animation',
    ])
    expect(PY_DOMAINS).toEqual(manifest.domains)
    expect(pyModuleNames().sort()).toEqual(Object.keys(manifest.modules).sort())
    for (const [n, dom] of Object.entries(manifest.modules)) {
      expect(manifest.domains.includes(dom)).toBe(true)
      expect(fs.existsSync(pyModuleFile(n))).toBe(true)
    }
  })
})
