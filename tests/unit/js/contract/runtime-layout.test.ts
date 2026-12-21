import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createRuntimeEnv } from '../../../../runtime/app-context.js'
import { testConfig } from '../../../helpers/config.js'
import { createPaths } from '../../../../runtime/paths/create.js'

const RUNTIME = createRuntimeEnv()
const { pyModuleFile, pyModuleNames, PY_DOMAINS } = RUNTIME.paths

function shaped(isWsl: boolean, platform: NodeJS.Platform) {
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
    exists: fs.existsSync,
  })
}
import { pkgPath } from '../../../helpers/pkg'
import { PY_MODULES } from '../../../../shared/protocol/addresses.generated'

// The generated address projection is the only module map; tests read the same
// constants as the runtime instead of a second manifest.
const DOMAINS: Record<string, string[]> = Object.fromEntries(
  ['kernel', 'workflow', 'geometry', 'assembly', 'render', 'export', 'animation'].map((d) => [
    d,
    Object.keys(PY_MODULES).filter((n) => PY_MODULES[n as keyof typeof PY_MODULES].domain === d),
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
    expect(pyModuleNames().length).toBe(Object.keys(PY_MODULES).length)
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

  it('reads the generated Python module registry', () => {
    expect(PY_DOMAINS).toEqual([
      'kernel',
      'workflow',
      'geometry',
      'assembly',
      'render',
      'export',
      'animation',
    ])
    expect(pyModuleNames().sort()).toEqual(Object.keys(PY_MODULES).sort())
    for (const [n, meta] of Object.entries(PY_MODULES)) {
      expect(PY_DOMAINS.includes(meta.domain)).toBe(true)
      expect(fs.existsSync(pyModuleFile(n))).toBe(true)
    }
  })
})
