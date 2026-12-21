import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import {
  IS_MAC,
  blenderUsesWindowsPaths,
  detectWsl,
  isWsl,
  winToWsl,
  wslToWin,
} from '../../../runtime/config/platform.js'
import { describeConfig } from '../../../runtime/config/load.js'
import { PATH_GUARD } from '../../../runtime/engine.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'

const CONFIG = createRuntimeEnv().config
const IS_WSL = isWsl()
const RUNTIME_PATHS = createRuntimeEnv().paths
const { ENV_SETTINGS, PATHS, WIN_TMP, WSL_TMP } = RUNTIME_PATHS
const blenderJoin = RUNTIME_PATHS.blenderJoin
import { pkgPath } from '../../helpers/pkg'

// issue #11 / #32 / #33: the plug-in was written for "WSL + Windows Blender".
// Native Linux and macOS run Blender on the same OS, so every cross-OS rewrite
// must be the identity; a leaked UNC path fails silently inside Blender. The
// platform decision table is a pure function, so one machine covers all
// branches, while source guards keep the WSL/Windows branches from being lost.

const MANJARO = 'Linux version 6.18.49-1-MANJARO (gcc (GCC) 15.2.1) #1 SMP PREEMPT'
const WSL2 = 'Linux version 5.15.90.1-microsoft-standard-WSL2 (root@x) #1 SMP'

const read = (rel: string) => fs.readFileSync(pkgPath(rel), 'utf8')
const NL = String.fromCharCode(10)
const pythonAvailable = (): string | null => {
  for (const candidate of [process.env.DSH_TEST_PYTHON || '', 'python3', 'python']) {
    if (!candidate) continue
    const r = spawnSync(candidate, ['-V'], { encoding: 'utf8' })
    if (r.status === 0) return candidate
  }
  return null
}

describe('detectWsl decision table (platform independent)', () => {
  it('is a pure exported function', () => {
    expect(typeof detectWsl).toBe('function')
  })
  it.each([
    ['win32 always false', 'win32', { WSL_DISTRO_NAME: 'Ubuntu' }, WSL2, false],
    ['darwin always false', 'darwin', { WSL_DISTRO_NAME: 'Ubuntu' }, WSL2, false],
    ['native linux without WSL vars', 'linux', {}, MANJARO, false],
    [
      'WSL_INTEROP means interop is running',
      'linux',
      { WSL_INTEROP: '/run/WSL/1_interop' },
      MANJARO,
      true,
    ],
    ['WSL_DISTRO_NAME is enough', 'linux', { WSL_DISTRO_NAME: 'Ubuntu' }, MANJARO, true],
    ['systemd service with empty env falls back to /proc/version', 'linux', {}, WSL2, true],
    ['unreadable /proc/version never guesses WSL', 'linux', {}, '', false],
    ['old Microsoft kernel string counts', 'linux', {}, 'Linux 4.4.0-19041-Microsoft', true],
  ])('%s', (_label, platform, env, version, want) => {
    expect((detectWsl as any)(platform, env, version)).toBe(want)
  })
  it('does not throw on undefined input', () => {
    expect((detectWsl as any)('linux', undefined, undefined)).toBe(false)
  })
})

describe('blenderUsesWindowsPaths decision table (platform independent)', () => {
  it.each([
    ['win32 always uses Windows paths', 'win32', false, null, true],
    [
      'darwin is always POSIX',
      'darwin',
      false,
      '/Applications/Blender.app/Contents/MacOS/Blender',
      false,
    ],
    ['native linux is always POSIX', 'linux', false, '/opt/blender/blender', false],
    ['WSL with a Linux Blender keeps POSIX paths', 'linux', true, '/opt/blender/blender', false],
    [
      'WSL with a Windows Blender maps /mnt paths',
      'linux',
      true,
      '/mnt/c/Program Files/Blender/blender.exe',
      true,
    ],
    ['WSL with a drive-letter Blender maps paths', 'linux', true, 'C:\\Blender\\blender.exe', true],
    ['WSL without a configured Blender stays POSIX', 'linux', true, null, false],
  ])('%s', (_label, platform, isWsl, exe, want) => {
    expect((blenderUsesWindowsPaths as any)(platform, isWsl, exe)).toBe(want)
  })
  it('does not throw on undefined input', () => {
    expect((blenderUsesWindowsPaths as any)('linux', true, undefined)).toBe(false)
  })
})

describe('current platform branch', () => {
  if (process.platform === 'win32') {
    it('keeps the Windows backslash behaviour and IS_WSL=false', () => {
      expect(IS_WSL).toBe(false)
      expect(wslToWin('D:/a/b')).toBe('D:\\a\\b')
    })
  } else if (process.platform === 'darwin') {
    it('is identity on macOS', () => {
      expect(IS_MAC).toBe(true)
      expect(wslToWin('/Users/x/f.png')).toBe('/Users/x/f.png')
      expect(winToWsl('/Users/x/f.png')).toBe('/Users/x/f.png')
    })
  } else if (IS_WSL) {
    it('keeps UNC and /mnt drive mapping on WSL', () => {
      expect(wslToWin('/home/x/f.png')).toBe(
        '\\\\wsl.localhost\\' + String((CONFIG as any).distro) + '\\home\\x\\f.png',
      )
      expect(wslToWin('/mnt/d/a/b.py')).toBe('D:\\a\\b.py')
    })
  } else {
    it('is identity on native Linux (issue #11)', () => {
      const abs = '/home/someone/.dsh-blender-rt'
      expect(wslToWin(abs)).toBe(abs)
      expect(wslToWin(abs).includes('wsl.localhost')).toBe(false)
      expect(wslToWin('rel/x.py')).toBe('rel/x.py')
      for (const value of Object.values(PATHS)) expect(String(value).includes('\\')).toBe(false)
    })
  }
})

describe('source guards (WSL/Windows branches still exist)', () => {
  it('keeps the UNC and /mnt mappings and the WSL detection fallback', () => {
    const config = read('runtime/config/platform.ts')
    expect(config).toContain('wsl.localhost')
    expect(config).toContain('^\\/mnt\\/([a-z])\\/')
    // `wsl` is now an injectable parameter (default isWsl()); the early return
    // still guards the non-WSL path.
    expect(/if\s*\(!(?:isWsl\(\)|wsl)\)\s*return\s*s\b/.test(config)).toBe(true)
    expect(config).toContain('WSL_INTEROP')
    expect(config).toContain('/proc/version')
    // v3.0.6：Windows/PATH 探测整段拆到 runtime/blender-detect.ts（4.6 起
    // config.ts 也不再转出 detectBlenderExe）；判据不变 —— 两个文件合起来仍保留这两个分支标记。
    const detect = config + NL + read('runtime/blender-detect.ts')
    expect(detect).toContain('Blender Foundation')
    expect(detect).toContain('where.exe')
  })
  it('keeps the WSL path-helper rewrite (now a real module)', () => {
    // 3.1：135 行 Python 从 paths.ts 的字符串搬到 blender/python/dsh_blender_runtime/_paths_live.py ——
    // 判据仍是两个分支：/mnt/<d> → <D>:\，其余绝对路径 → UNC。
    const source =
      read('blender/python/dsh_blender_runtime/kernel/paths.py') + NL + read('runtime/proc_env.ts')
    expect(source).toContain('WSLENV')
    expect(source).toContain('startswith("/mnt/")')
    expect(source).toContain('wsl.localhost')
  })
})

describe('macOS branch (runs only on macOS)', () => {
  it.skipIf(!IS_MAC)('keeps workDir persistent and disables PATH_GUARD', () => {
    const wd = String((CONFIG as any).workDirWsl)
    expect(wd.startsWith(os.tmpdir())).toBe(false)
    expect((CONFIG as any).workDirWin).toBe(wd)
    expect(describeConfig(CONFIG, {}).distro).toBeNull()
    expect(PATH_GUARD).toBe('')
    // 3.1：路径事实走会话 settings（`_paths_live`），不再有 PATH_HELPERS 字符串。
    expect(ENV_SETTINGS.os).toBe('macos')
    expect(WIN_TMP.startsWith('/')).toBe(true)
    expect(WSL_TMP.startsWith('/')).toBe(true)
    expect(blenderJoin(wd, 'frame.png').includes('\\')).toBe(false)
    for (const value of Object.values(PATHS)) {
      expect(String(value).includes('\\')).toBe(false)
      expect(String(value).startsWith('/')).toBe(true)
    }
  })

  // macOS identity only: on Windows the same helper intentionally emits UNC paths
  // (\\wsl.localhost\...) and native backslashes, so the macOS expectations below
  // only hold on a Mac. Mirrors the sibling skipIf above.
  it.skipIf(!IS_MAC)('compiles the Blender-side path helpers with Python (macOS identity)', () => {
    // environment gaps must fail loudly (and be rerun), never become a
    // silent green. A macOS runner without python3/python is an environment error.
    const python = pythonAvailable()
    expect(python, 'macOS _paths_live probe needs python3 or python on PATH').not.toBeNull()
    const driver = [
      'import sys, types, json',
      'sys.path.insert(0, ' + JSON.stringify(pkgPath('py')) + ')',
      'from dsh_blender_runtime.kernel import paths as P',
      "P.configure({'os': 'macos', 'distro': 'macOS', 'home': '/Users/someone'})",
      "K = types.ModuleType('dsh_rt_kernel')",
      'P.install(K)',
      "cases = ['/Users/someone/projects/out.png', '/abs/x.py', 'rel/script.py']",
      "print(json.dumps({'win': {c: P.win_path(c) for c in cases}, 'wsl': {c: P.wsl_path(c) for c in cases}, 'blend': P.blend_path('rel/script.py')}))",
    ].join(NL)
    const r = spawnSync(python as string, ['-c', driver], { encoding: 'utf8', timeout: 30000 })
    expect(r.status, String(r.stderr)).toBe(0)
    const out = JSON.parse(String(r.stdout).trim().split(NL).pop() || '{}')
    expect(JSON.stringify(out).includes('wsl.localhost')).toBe(false)
    expect(out.blend).toBe('/Users/someone/projects/rel/script.py')
    expect(out.win['/Users/someone/projects/out.png']).toBe('/Users/someone/projects/out.png')
    expect(out.wsl['/Users/someone/projects/out.png']).toBe('/Users/someone/projects/out.png')
  })
})

// issue #94: the Blender process may run on another OS than the host (WSL host +
// Windows Blender). The one place a path crosses into Python is the package root
// handed to `--python-expr`; it must be the same host→Blender mapping the rest of
// the runtime uses, and a wrong address must fail on the host side.
describe('module loading uses the Blender-side package root (issue #94)', () => {
  it('emits sys.path + import with the mapped root for one or many addresses', async () => {
    const { createPySource } = await import('../../../runtime/kernel/python-source.js')
    const PY_ROOT = createRuntimeEnv().paths.PY_ROOT
    const { blenderPath } = await import('../../../runtime/config/platform.js')
    const { pyImportExpr, pyPreloadExpr } = createPySource({
      pyRoot: PY_ROOT,
      blenderExe: null,
      isWsl: false,
    })
    const expr = pyImportExpr('render.perf')
    expect(expr).toContain(
      'sys.path.insert(0,' + JSON.stringify(blenderPath(PY_ROOT, null, false)) + ')',
    )
    expect(expr).toContain('import dsh_blender_runtime.render.perf')
    expect(pyPreloadExpr(['render.qc', 'render.qc_render'])).toContain(
      'import dsh_blender_runtime.render.qc, dsh_blender_runtime.render.qc_render',
    )
  })

  it('rejects bare names and _impl addresses with the address table', async () => {
    const { createPySource } = await import('../../../runtime/kernel/python-source.js')
    const PY_ROOT = createRuntimeEnv().paths.PY_ROOT
    const { pyImportExpr } = createPySource({ pyRoot: PY_ROOT, blenderExe: null, isWsl: false })
    expect(() => pyImportExpr('qc')).toThrow(/<domain>\.<module>/)
    expect(() => pyImportExpr('render.qc_impl')).toThrow(/实现包/)
    expect(() => pyImportExpr('render.nope')).toThrow(/未知的 Python 模块地址/)
    expect(() => pyImportExpr('kernel.kit')).toThrow(/不是地址模块/)
  })

  it('hands the Python package root to Python in the same form', async () => {
    const PY_ROOT = createRuntimeEnv().paths.PY_ROOT
    const { blenderPath } = await import('../../../runtime/config/platform.js')
    const src = read('runtime/kernel/python-source.ts')
    expect(src).toContain('JSON.stringify(runtimeDir)')
    expect(src).toContain('JSON.stringify(blenderPath(')
    // Blender 侧看到的形态（Windows 盘符 / UNC）就是 sys.path 上要放的那一条。
    expect(blenderPath(PY_ROOT, null, false)).toBe(blenderPath(String(PY_ROOT), null, false))
  })
})
