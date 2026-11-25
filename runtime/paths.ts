/**
 * Runtime paths and constants.
 *
 * The values are computed by the pure modules in runtime/paths/; this file only
 * supplies the process-level inputs (package root, env, filesystem) and keeps
 * the historical export names stable for existing consumers.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from './config/load.js'
import { isWsl, blenderPath } from './config/platform.js'
import { resolvePkgRoot } from './config/defaults.js'
import { getHome } from './home.js'
import { readPyManifest } from './paths/manifest.js'
import { createPaths } from './paths/create.js'

export type { EnvSettings, PyModuleEntry } from './paths/create.js'
export { ACT_WRAPPER, GPU_PRELUDE } from './kernel/python-source.js'

/** Same directory as engine.ts (runtime/). */
export const HERE = path.dirname(fileURLToPath(import.meta.url))
const CFG = loadConfig({
  env: process.env,
  home: getHome(),
  pkgRoot: resolvePkgRoot(HERE),
  readFile: (p) => fs.readFileSync(p, 'utf8'),
}).config
const IS_WSL = isWsl()

/**
 * Python package root: the directory that contains dsh_blender_runtime/ and
 * goes on sys.path. Source and build layouts both resolve to <pkg>/blender/python;
 * a missing directory throws instead of falling back silently.
 */
export const PY_ROOT = (() => {
  const fromSource = path.resolve(HERE, '..', 'blender', 'python')
  if (fs.existsSync(path.join(fromSource, 'dsh_blender_runtime'))) return fromSource
  const fromBuilt = path.resolve(HERE, '..', '..', 'blender', 'python')
  if (fs.existsSync(path.join(fromBuilt, 'dsh_blender_runtime'))) return fromBuilt
  throw new Error(
    '找不到 Python 包根（应含 dsh_blender_runtime/）：试过 ' + fromSource + ' 与 ' + fromBuilt,
  )
})()

const MANIFEST_FILE = path.join(PY_ROOT, 'dsh_blender_runtime', 'modules.json')
let manifestRaw: string
try {
  manifestRaw = fs.readFileSync(MANIFEST_FILE, 'utf8')
} catch (error) {
  throw new Error('读取 Python 模块清单失败：' + MANIFEST_FILE + '（' + String(error) + '）', {
    cause: error,
  })
}
const MANIFEST = readPyManifest(JSON.parse(manifestRaw), MANIFEST_FILE)
const CREATED = createPaths({
  pyRoot: PY_ROOT,
  config: CFG,
  env: process.env,
  isWsl: IS_WSL,
  distro: process.env.WSL_DISTRO_NAME || 'Ubuntu',
  hasWindowsMount: fs.existsSync('/mnt/c'),
  manifest: MANIFEST,
  exists: fs.existsSync,
})

export const {
  ANIMATION_PATH,
  ASSEMBLY_PATH,
  AUDIT_PATH,
  BLOCKOUT_PATH,
  CALIB_PATH,
  CLEARANCE_PATH,
  CONTRACT_PATH,
  DELIVER_PATH,
  ENV_SETTINGS,
  EVALHARNESS_PATH,
  FACE_PATH,
  FIX_PATH,
  GATE_PATH,
  GENERATOR_PATH,
  GEO_PATH,
  HUMAN_PATH,
  IMG_PATH,
  KIT_PATH,
  MATERIAL_PATH,
  MONTAGE_PATH,
  MOTION_PATH,
  PATHS,
  PERF_PATH,
  PIPELINE_PATH,
  PLANNER_PATH,
  PRESET_PATH,
  PRINT_PATH,
  PY_ADDRESSES,
  PY_DOMAINS,
  PY_MODULE_DOMAIN,
  PY_NON_ADDRESSES,
  PY_PACKAGES,
  QC_PATH,
  QC_RENDER_PATH,
  RENDER_GUARD_PATH,
  RUNNER_PATH,
  SCULPT_PATH,
  SHAPESOLVE_PATH,
  SHAPE_PATH,
  SURFACE_PATH,
  SWEEP_PATH,
  TXN_PATH,
  UV_PATH,
  VEHICLE_PATH,
  VIEW_PATH,
  VISUALREPORT_PATH,
  WORKER_PATH,
} = CREATED

export const pyModuleEntry = CREATED.pyModuleEntry
export const pyModuleFile = CREATED.pyModuleFile
export const pyModuleNames = CREATED.pyModuleNames
export const pyModuleExists = CREATED.pyModuleExists

/**
 * Host path -> Blender-process path. Windows: backslashes and drive letters;
 * WSL: wslToWin; macOS and native Linux: identity.
 */
export function blenderJoin(...parts: string[]): string {
  return blenderPath(path.join(...parts), CFG.blenderExe, IS_WSL)
}
