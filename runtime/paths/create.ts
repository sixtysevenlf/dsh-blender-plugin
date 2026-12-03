/**
 * Pure runtime path computation: given the package root, config, env, platform
 * facts and the Python module manifest, derive every path the runtime uses.
 * Pass `exists` to keep the old fail-fast checks for missing module entries.
 */
import path from 'node:path'
import { blenderPath } from '../config/platform.js'
import type { Config } from '../config/types.js'
import { pyAddressNames, pyModuleNames, type PyModuleManifest } from './manifest.js'

export interface PyModuleEntry {
  /** Manifest key relative to dsh_blender_runtime/: <domain>/<name>.py or <domain>/<name>/__init__.py. */
  key: string
  /** Absolute file path. */
  file: string
}

export interface EnvSettings {
  /** Host OS: 'wsl' when the host runs in WSL and Blender is a Windows process. */
  os: 'windows' | 'wsl' | 'macos' | 'linux'
  /** WSL distribution name (used for UNC mapping). */
  distro: string
  /** Host home (normalized again on the Python side). */
  home: string
}

export interface RuntimePaths {
  PY_ROOT: string
  PY_DOMAINS: string[]
  PY_ADDRESSES: string[]
  PY_NON_ADDRESSES: string[]
  PY_MODULE_DOMAIN: Record<string, string>
  PY_PACKAGES: string[]
  PATHS: {
    livePngWin: string
    livePngWsl: string
    viewPngWin: string
    viewPngWsl: string
  }
  ADDRESS: { host: string; port: number }
  /** Host path -> the form the Blender process sees (drive letter or UNC). */
  toBlenderPath(p: string): string
  /** Join host parts, then map the result to the Blender process form. */
  blenderJoin(...parts: string[]): string
  WIN_TMP: string
  WSL_TMP: string
  LIVE_PNG_WIN: string
  LIVE_PNG_WSL: string
  VIEW_PNG_WIN: string
  VIEW_PNG_WSL: string
  USER_CONFIG_WIN: string | null
  USER_SCRIPTS_WIN: string | null
  BLENDER_EXE: string | null
  ENV_SETTINGS: EnvSettings
  KIT_PATH: string
  GEO_PATH: string
  RUNNER_PATH: string
  PERF_PATH: string
  VIEW_PATH: string
  CONTRACT_PATH: string
  PLANNER_PATH: string
  WORKER_PATH: string
  TXN_PATH: string
  QC_PATH: string
  QC_RENDER_PATH: string
  PRESET_PATH: string
  AUDIT_PATH: string
  MONTAGE_PATH: string
  MOTION_PATH: string
  ANIMATION_PATH: string
  DELIVER_PATH: string
  GENERATOR_PATH: string
  SCULPT_PATH: string
  FIX_PATH: string
  UV_PATH: string
  PRINT_PATH: string
  SWEEP_PATH: string
  MATERIAL_PATH: string
  RENDER_GUARD_PATH: string
  GATE_PATH: string
  IMG_PATH: string
  CALIB_PATH: string
  FACE_PATH: string
  HUMAN_PATH: string
  CLEARANCE_PATH: string
  VEHICLE_PATH: string
  SHAPE_PATH: string
  PIPELINE_PATH: string
  ASSEMBLY_PATH: string
  BLOCKOUT_PATH: string
  VISUALREPORT_PATH: string
  SHAPESOLVE_PATH: string
  EVALHARNESS_PATH: string
  SURFACE_PATH: string
  pyModuleEntry(name: unknown): PyModuleEntry
  pyModuleFile(name: unknown): string
  pyModuleNames(): string[]
  pyModuleExists(name: unknown): boolean
}

const MODULE_PATHS: Array<[keyof RuntimePaths, string]> = [
  ['KIT_PATH', 'kit'],
  ['GEO_PATH', 'geo'],
  ['RUNNER_PATH', 'runner'],
  ['PERF_PATH', 'perf'],
  ['VIEW_PATH', 'view'],
  ['CONTRACT_PATH', 'contract'],
  ['PLANNER_PATH', 'planner'],
  ['WORKER_PATH', 'worker'],
  ['TXN_PATH', 'txn'],
  ['QC_PATH', 'qc'],
  ['QC_RENDER_PATH', 'qc_render'],
  ['PRESET_PATH', 'presets'],
  ['AUDIT_PATH', 'audit'],
  ['MONTAGE_PATH', 'montage'],
  ['MOTION_PATH', 'motion'],
  ['ANIMATION_PATH', 'animation'],
  ['DELIVER_PATH', 'deliver'],
  ['GENERATOR_PATH', 'generator'],
  ['SCULPT_PATH', 'sculpt'],
  ['FIX_PATH', 'mesh_fix'],
  ['UV_PATH', 'uv_tools'],
  ['PRINT_PATH', 'printcheck'],
  ['SWEEP_PATH', 'sweep'],
  ['MATERIAL_PATH', 'material'],
  ['RENDER_GUARD_PATH', 'render_guard'],
  ['GATE_PATH', 'gate'],
  ['IMG_PATH', 'imgtools'],
  ['CALIB_PATH', 'calib'],
  ['FACE_PATH', 'faceeval'],
  ['HUMAN_PATH', 'human'],
  ['CLEARANCE_PATH', 'clearance'],
  ['VEHICLE_PATH', 'vehicle'],
  ['SHAPE_PATH', 'shapegen'],
  ['PIPELINE_PATH', 'pipeline'],
  ['ASSEMBLY_PATH', 'assembly'],
  ['BLOCKOUT_PATH', 'blockout'],
  ['VISUALREPORT_PATH', 'visualreport'],
  ['SHAPESOLVE_PATH', 'shapesolve'],
  ['EVALHARNESS_PATH', 'evalharness'],
  ['SURFACE_PATH', 'surface'],
]

function makePyModuleEntry(
  manifest: PyModuleManifest,
  pyRoot: string,
  exists: (p: string) => boolean,
): (name: unknown) => PyModuleEntry {
  const names = pyModuleNames(manifest)
  return (name: unknown): PyModuleEntry => {
    const normalized = String(name == null ? '' : name)
      .trim()
      .replace(/\.py$/, '')
    const domain = Object.prototype.hasOwnProperty.call(manifest.modules, normalized)
      ? manifest.modules[normalized]
      : ''
    if (!domain)
      throw new Error(
        '未知的 runtime Python 模块：' +
          normalized +
          '（modules.json 未登记；可用：' +
          names.join(', ') +
          '）',
      )
    const dir = path.join(pyRoot, 'dsh_blender_runtime', domain)
    if (manifest.packages.includes(normalized)) {
      const packaged = path.join(dir, normalized, '__init__.py')
      if (!exists(packaged))
        throw new Error(
          'Python 模块 ' +
            normalized +
            ' 在 modules.json 里声明为包，但缺少 ' +
            packaged +
            '（应含入口 __init__.py）',
        )
      return { key: domain + '/' + normalized + '/__init__.py', file: packaged }
    }
    const file = path.join(dir, normalized + '.py')
    if (!exists(file))
      throw new Error(
        'Python 模块 ' +
          normalized +
          ' 缺少入口 ' +
          file +
          '（包形态须在 modules.json 的 packages 里声明）',
      )
    return { key: domain + '/' + normalized + '.py', file }
  }
}

export function createPaths(input: {
  pkgRoot?: string
  pyRoot: string
  config: Config
  env: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  isWsl: boolean
  distro: string
  hasWindowsMount?: boolean
  manifest: PyModuleManifest
  exists?: (p: string) => boolean
}): RuntimePaths {
  const platform = input.platform || process.platform
  const exists = input.exists || (() => true)
  const names = pyModuleNames(input.manifest)

  const pyModuleEntry = makePyModuleEntry(input.manifest, input.pyRoot, exists)

  const pyModuleFile = (name: unknown): string => pyModuleEntry(name).file
  const pyModuleExists = (name: unknown): boolean => {
    try {
      return exists(pyModuleFile(name))
    } catch {
      return false
    }
  }

  const toBlender = (p: string): string =>
    blenderPath(p, input.config.blenderExe, input.isWsl, platform)
  const workDir = input.config.workDirWsl
  const paths = {
    livePngWin: toBlender(path.join(workDir, 'dsh_live_viewport.png')),
    livePngWsl: path.join(workDir, 'dsh_live_viewport.png'),
    viewPngWin: toBlender(path.join(workDir, 'dsh_view_capture.png')),
    viewPngWsl: path.join(workDir, 'dsh_view_capture.png'),
  }
  const result: RuntimePaths = {
    PY_ROOT: input.pyRoot,
    PY_DOMAINS: input.manifest.domains,
    PY_ADDRESSES: pyAddressNames(input.manifest),
    PY_NON_ADDRESSES: input.manifest.nonAddresses,
    PY_MODULE_DOMAIN: input.manifest.modules,
    PY_PACKAGES: input.manifest.packages,
    PATHS: paths,
    ADDRESS: { host: input.config.addonHost, port: input.config.addonPort },
    toBlenderPath: (p: string): string =>
      blenderPath(p, input.config.blenderExe, input.isWsl, platform),
    blenderJoin: (...parts: string[]): string =>
      blenderPath(path.join(...parts), input.config.blenderExe, input.isWsl, platform),
    WIN_TMP: input.config.workDirWin,
    WSL_TMP: input.config.workDirWsl,
    LIVE_PNG_WIN: paths.livePngWin,
    LIVE_PNG_WSL: paths.livePngWsl,
    VIEW_PNG_WIN: paths.viewPngWin,
    VIEW_PNG_WSL: paths.viewPngWsl,
    USER_CONFIG_WIN: input.env.BLENDER_USER_CONFIG || input.config.blenderUserConfig || null,
    USER_SCRIPTS_WIN: input.env.BLENDER_USER_SCRIPTS || input.config.blenderUserScripts || null,
    BLENDER_EXE: input.config.blenderExe,
    ENV_SETTINGS: {
      os:
        platform === 'win32'
          ? 'windows'
          : platform === 'darwin'
            ? 'macos'
            : input.hasWindowsMount
              ? 'wsl'
              : 'linux',
      distro: input.distro,
      home: input.env.HOME || input.env.USERPROFILE || '',
    },
    pyModuleEntry,
    pyModuleFile,
    pyModuleNames: () => names,
    pyModuleExists,
  } as RuntimePaths
  for (const [exportName, moduleName] of MODULE_PATHS) {
    ;(result as unknown as Record<string, unknown>)[exportName as string] = pyModuleFile(moduleName)
  }
  return result
}
