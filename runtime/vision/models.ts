/**
 * Host-side view of the vision model directory.
 *
 * The host never interprets models.yml: the worker parses and validates it with
 * cv2.FileStorage (DNN design). This module only scans *.onnx files and, for
 * status/doctor display, extracts top-level model ids with a deliberately
 * conservative line scan. listConfiguredModelIds is advisory only and must not
 * be used for inference or validation.
 */
import fs from 'node:fs'
import path from 'node:path'
import { scanModelCatalog } from './model-catalog.js'
import type { ModelCatalogScan } from './model-catalog.js'

export {
  MAX_MANIFEST_BYTES,
  MAX_MODEL_CANDIDATES,
  MAX_REFERENCED_FILES,
  MAX_REFERENCED_FILE_BYTES,
  MAX_TOTAL_REFERENCED_BYTES,
  MODEL_MANIFEST_FILENAME,
} from './model-catalog.js'
export type {
  ModelCatalogDiagnostic,
  ModelCatalogEntry,
  ModelCatalogScan,
  ModelCatalogScanOptions,
} from './model-catalog.js'

export const VISION_DIR = 'vision'
export const MODELS_DIR = 'models'
export const MODELS_YML = 'models.yml'
export const GPU_DIY_FILE = 'GPU-DIY.md'

/** Dual-root vision paths (shared vision): profile-private runtime files, shared assets. */
export interface VisionPaths {
  profileHome: string
  visionDir: string
  runtimeJson: string
  runtimeState: string
  sharedRoot: string
  sharedVisionDir: string
  modelsDir: string
  modelsYml: string
  gpuDiyPath: string
  venvDir: string
  cacheDir: string
  installLock: string
  installState: string
  installLog: string
  noticesPath: string
}

export function visionPaths(profileHome: string, sharedRoot: string = profileHome): VisionPaths {
  const profile = path.resolve(profileHome)
  const shared = path.resolve(sharedRoot)
  const visionDir = path.join(profile, VISION_DIR)
  const sharedVisionDir = path.join(shared, VISION_DIR)
  const modelsDir = path.join(sharedVisionDir, MODELS_DIR)
  return {
    profileHome: profile,
    visionDir,
    runtimeJson: path.join(visionDir, 'runtime.json'),
    runtimeState: path.join(visionDir, 'runtime-state.json'),
    sharedRoot: shared,
    sharedVisionDir,
    modelsDir,
    modelsYml: path.join(modelsDir, MODELS_YML),
    gpuDiyPath: path.join(modelsDir, GPU_DIY_FILE),
    venvDir: path.join(sharedVisionDir, 'venv'),
    cacheDir: path.join(sharedVisionDir, 'cache'),
    installLock: path.join(sharedVisionDir, 'install.lock'),
    installState: path.join(sharedVisionDir, 'install-state.json'),
    installLog: path.join(sharedVisionDir, 'install.log'),
    noticesPath: path.join(sharedVisionDir, 'THIRD_PARTY_NOTICES.md'),
  }
}

/** Model ids are keys in models.yml; they are never paths or URLs. */
export const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export interface VisionModelFile {
  /** Path relative to the models directory, using forward slashes. */
  relativePath: string
  /** File name without the .onnx suffix. */
  name: string
  size: number
}

export interface VisionModelsScan {
  dir: string
  exists: boolean
  modelsYml: boolean
  onnxCount: number
  files: VisionModelFile[]
  names: string[]
}

export interface VisionModelsSnapshot {
  dir: string
  modelsYml: boolean
  onnxCount: number
  names: string[]
}

export function visionModelsDir(profileHome: string, sharedRoot: string = profileHome): string {
  return visionPaths(profileHome, sharedRoot).modelsDir
}

export function isModelId(value: string): boolean {
  return MODEL_ID_PATTERN.test(value)
}

function walk(dir: string, relative: string, out: VisionModelFile[]): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((left, right) => left.name.localeCompare(right.name))
  for (const entry of entries) {
    // Symlinks are skipped: the model directory must stay self-contained.
    if (entry.isSymbolicLink()) continue
    const absolute = path.join(dir, entry.name)
    const nextRelative = relative === '' ? entry.name : relative + '/' + entry.name
    if (entry.isDirectory()) {
      walk(absolute, nextRelative, out)
      continue
    }
    if (!entry.isFile()) continue
    if (!entry.name.toLowerCase().endsWith('.onnx')) continue
    let size: number
    try {
      size = fs.statSync(absolute).size
    } catch {
      size = 0
    }
    out.push({ relativePath: nextRelative, name: entry.name.slice(0, -'.onnx'.length), size })
  }
}

/** Recursively lists .onnx files; unreadable or missing directories yield []. */
export function scanModelFiles(modelsDir: string): VisionModelFile[] {
  const files: VisionModelFile[] = []
  walk(modelsDir, '', files)
  return files
}

export function scanVisionModels(
  profileHome: string,
  sharedRoot: string = profileHome,
): VisionModelsScan {
  const dir = visionModelsDir(profileHome, sharedRoot)
  let exists: boolean
  try {
    exists = fs.statSync(dir).isDirectory()
  } catch {
    exists = false
  }
  const files = scanModelFiles(dir)
  const names: string[] = []
  const seen = new Set<string>()
  for (const file of files) {
    if (seen.has(file.name)) continue
    seen.add(file.name)
    names.push(file.name)
  }
  let modelsYml: boolean
  try {
    modelsYml = fs.statSync(path.join(dir, MODELS_YML)).isFile()
  } catch {
    modelsYml = false
  }
  return { dir, exists, modelsYml, onnxCount: files.length, files, names }
}

/** Advisory catalog scan (manifest + legacy ids) for vision_status. */
export function scanVisionCatalog(
  profileHome: string,
  sharedRoot: string = profileHome,
  options: { statSize?: (candidate: string) => number | null } = {},
): ModelCatalogScan {
  const dir = visionModelsDir(profileHome, sharedRoot)
  const legacyIds = listConfiguredModelIds(profileHome, sharedRoot)
  return scanModelCatalog(dir, { legacyIds, ...options })
}

/** Bounded snapshot used by vision_status and /doctor. */
export function modelsSnapshot(
  profileHome: string,
  sharedRoot: string = profileHome,
): VisionModelsSnapshot {
  const scan = scanVisionModels(profileHome, sharedRoot)
  return { dir: scan.dir, modelsYml: scan.modelsYml, onnxCount: scan.onnxCount, names: scan.names }
}

const TOP_LEVEL_KEY = /^([A-Za-z0-9][A-Za-z0-9._-]{0,63}):\s*(?:#.*)?$/

/**
 * Advisory list of models.yml top-level ids for status display.
 *
 * This is a line scan, not a YAML parser: quoted keys, flow mappings and any
 * non-ASCII ids are intentionally ignored, and the worker remains the single
 * authority for whether a model is usable.
 */
export function listConfiguredModelIds(
  profileHome: string,
  sharedRoot: string = profileHome,
): string[] {
  let text: string
  try {
    text = fs.readFileSync(path.join(visionModelsDir(profileHome, sharedRoot), MODELS_YML), 'utf8')
  } catch {
    return []
  }
  const ids: string[] = []
  const seen = new Set<string>()
  const lines = text.replace(/^\uFEFF/, '').split('\n')
  for (const raw of lines) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (line === '' || line.trim() === '') continue
    if (line !== line.trimStart()) continue
    if (
      line.startsWith('#') ||
      line.startsWith('%') ||
      line.startsWith('---') ||
      line.startsWith('...')
    )
      continue
    const match = TOP_LEVEL_KEY.exec(line)
    if (!match) continue
    const id = match[1] as string
    if (seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}
