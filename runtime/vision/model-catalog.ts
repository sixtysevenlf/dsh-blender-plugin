/**
 * Host-side bounded model.json discovery for status/probe display.
 *
 * The host is deliberately not the semantic authority: it does not load models,
 * call adapters or validate adapter-specific schemas. It walks the shared
 * models root with the same v1 hard limits as the worker (manifest bytes,
 * referenced file count/bytes, candidate count), resolves contained relative
 * paths and publishes an advisory, always-unverified metadata snapshot.
 */
import fs from 'node:fs'
import path from 'node:path'

export const MODEL_MANIFEST_FILENAME = 'model.json'
export const MAX_MANIFEST_BYTES = 262_144
export const MAX_REFERENCED_FILES = 32
export const MAX_REFERENCED_FILE_BYTES = 4_294_967_296
export const MAX_TOTAL_REFERENCED_BYTES = 8_589_934_592
export const MAX_MODEL_CANDIDATES = 256

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const TOP_KEYS = new Set([
  'schemaVersion',
  'id',
  'version',
  'format',
  'files',
  'task',
  'adapter',
  'io',
  'preprocess',
  'params',
  'assets',
  'requires',
])

export interface ModelCatalogDiagnostic {
  code: string
  message: string
  manifest?: string
  field?: string
  actual?: number
  limit?: number
}

export interface ModelCatalogEntry {
  id: string
  version: string | null
  format: string | null
  task: string | null
  adapter: { id: string; version: number } | null
  source: 'manifest' | 'models.yml'
  state: 'unchecked' | 'unconfigured'
  verification: 'unverified'
  manifestPath: string | null
  diagnostic?: ModelCatalogDiagnostic
}

export interface ModelCatalogScan {
  dir: string
  exists: boolean
  modelsYml: boolean
  manifestCandidates: number
  entries: ModelCatalogEntry[]
  diagnostics: ModelCatalogDiagnostic[]
}

export interface ModelCatalogScanOptions {
  legacyIds?: readonly string[]
  /** Test seam: return a logical size for a path (or null when missing/not a file). */
  statSize?: (candidate: string) => number | null
}

function defaultStatSize(candidate: string): number | null {
  try {
    const info = fs.lstatSync(candidate)
    if (info.isSymbolicLink() || !info.isFile()) return null
    return info.size
  } catch {
    return null
  }
}

function isSymlink(candidate: string): boolean {
  try {
    return fs.lstatSync(candidate).isSymbolicLink()
  } catch {
    return false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function relativePath(root: string, absolute: string): string {
  return path.relative(root, absolute).split(path.sep).join('/')
}

function collectManifestCandidates(root: string): string[] {
  const found: string[] = []
  const walk = (dir: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        if (entry.name === MODEL_MANIFEST_FILENAME) {
          found.push(path.join(dir, entry.name))
        }
        continue
      }
      const absolute = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(absolute)
        continue
      }
      if (entry.name === MODEL_MANIFEST_FILENAME) found.push(absolute)
    }
  }
  walk(root)
  return found.sort()
}

/** Validate a contained relative path to a regular referenced file (host summary only). */
function resolveReferencedPath(
  baseDir: string,
  raw: unknown,
  statSize: (candidate: string) => number | null,
): { ok: true; absolute: string; size: number } | { ok: false; reason: string } {
  if (typeof raw !== 'string' || raw.length === 0) return { ok: false, reason: 'empty path' }
  if (raw.includes('://') || raw.includes('\\') || raw.includes('\0')) {
    return { ok: false, reason: 'not a contained relative path' }
  }
  if (path.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) {
    return { ok: false, reason: 'absolute path' }
  }
  const segments = raw.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return { ok: false, reason: 'path escape segment' }
  }
  const baseReal = fs.realpathSync(baseDir)
  let progressive = baseDir
  for (const segment of segments) {
    progressive = path.join(progressive, segment)
    if (isSymlink(progressive)) return { ok: false, reason: 'symlink' }
  }
  const resolved = path.resolve(progressive)
  if (resolved !== baseReal && !resolved.startsWith(baseReal + path.sep)) {
    return { ok: false, reason: 'escapes manifest directory' }
  }
  const size = statSize(resolved)
  if (size === null) return { ok: false, reason: 'missing or not a regular file' }
  return { ok: true, absolute: resolved, size }
}

function diagnose(
  manifest: string,
  message: string,
  field: string,
  extra: { actual?: number; limit?: number } = {},
): ModelCatalogDiagnostic {
  return { code: 'vision_model_unconfigured', message, manifest, field, ...extra }
}

function buildManifestEntry(
  rawId: string,
  data: Record<string, unknown>,
  rel: string,
  hasDiagnostics: boolean,
): ModelCatalogEntry {
  const adapterValue = data.adapter
  const adapter =
    isRecord(adapterValue) &&
    typeof adapterValue.id === 'string' &&
    Number.isInteger(adapterValue.version)
      ? { id: adapterValue.id, version: adapterValue.version as number }
      : null
  return {
    id: rawId,
    version: typeof data.version === 'string' ? data.version : null,
    format: typeof data.format === 'string' ? data.format : null,
    task: typeof data.task === 'string' ? data.task : null,
    adapter,
    source: 'manifest',
    state: hasDiagnostics ? 'unconfigured' : 'unchecked',
    verification: 'unverified',
    manifestPath: rel,
  }
}

function validateManifestReferences(
  baseDir: string,
  rel: string,
  data: Record<string, unknown>,
  statSize: (candidate: string) => number | null,
  diagnostics: ModelCatalogDiagnostic[],
): void {
  const files = data.files
  const assets = data.assets === undefined ? {} : data.assets
  if (!isRecord(files) || Object.keys(files).length === 0) {
    diagnostics.push(diagnose(rel, 'files must be a non-empty referenced-file map', 'files'))
    return
  }
  if (!isRecord(assets)) {
    diagnostics.push(diagnose(rel, 'assets must be an object', 'assets'))
    return
  }
  const roles = [
    ...Object.entries(files).map(([role, value]) => ['files.' + role, value] as const),
    ...Object.entries(assets).map(([role, value]) => ['assets.' + role, value] as const),
  ]
  if (roles.length > MAX_REFERENCED_FILES) {
    diagnostics.push(
      diagnose(rel, 'manifest references too many files', 'files', {
        actual: roles.length,
        limit: MAX_REFERENCED_FILES,
      }),
    )
    return
  }
  let totalBytes = 0
  for (const [field, value] of roles) {
    const resolved = resolveReferencedPath(baseDir, value, statSize)
    if (!resolved.ok) {
      diagnostics.push(diagnose(rel, field + ' ' + resolved.reason, field))
      continue
    }
    if (resolved.size > MAX_REFERENCED_FILE_BYTES) {
      diagnostics.push(
        diagnose(rel, field + ' exceeds the v1 file size limit', field, {
          actual: resolved.size,
          limit: MAX_REFERENCED_FILE_BYTES,
        }),
      )
      continue
    }
    totalBytes += resolved.size
  }
  if (totalBytes > MAX_TOTAL_REFERENCED_BYTES) {
    diagnostics.push(
      diagnose(rel, 'manifest referenced files exceed the v1 total size limit', 'files', {
        actual: totalBytes,
        limit: MAX_TOTAL_REFERENCED_BYTES,
      }),
    )
  }
}

function summarizeManifest(
  root: string,
  manifestPath: string,
  statSize: (candidate: string) => number | null,
): { entry: ModelCatalogEntry; diagnostics: ModelCatalogDiagnostic[] } {
  const baseDir = path.dirname(manifestPath)
  const rel = relativePath(root, manifestPath)
  const diagnostics: ModelCatalogDiagnostic[] = []
  const fallback: ModelCatalogEntry = {
    id: rel,
    version: null,
    format: null,
    task: null,
    adapter: null,
    source: 'manifest',
    state: 'unconfigured',
    verification: 'unverified',
    manifestPath: rel,
  }
  if (isSymlink(manifestPath)) {
    diagnostics.push(diagnose(rel, 'manifest must not be a symlink', 'manifest'))
    return { entry: fallback, diagnostics }
  }
  const manifestSize = statSize(manifestPath)
  if (manifestSize === null) {
    diagnostics.push(diagnose(rel, 'manifest is missing or not a regular file', 'manifest'))
    return { entry: fallback, diagnostics }
  }
  if (manifestSize > MAX_MANIFEST_BYTES) {
    diagnostics.push(
      diagnose(rel, 'manifest exceeds the v1 size limit', 'manifest', {
        actual: manifestSize,
        limit: MAX_MANIFEST_BYTES,
      }),
    )
    return { entry: fallback, diagnostics }
  }
  let data: unknown
  try {
    data = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch {
    diagnostics.push(diagnose(rel, 'manifest is not valid JSON', 'manifest'))
    return { entry: fallback, diagnostics }
  }
  if (!isRecord(data)) {
    diagnostics.push(diagnose(rel, 'manifest root must be an object', 'manifest'))
    return { entry: fallback, diagnostics }
  }
  const unknownKeys = Object.keys(data).filter((key) => !TOP_KEYS.has(key))
  if (unknownKeys.length > 0) {
    diagnostics.push(
      diagnose(
        rel,
        'manifest has unknown field(s): ' + unknownKeys.join(', '),
        unknownKeys[0] as string,
      ),
    )
  }
  const rawId = data.id
  if (typeof rawId !== 'string' || !MODEL_ID_PATTERN.test(rawId)) {
    diagnostics.push(diagnose(rel, 'manifest id is missing or invalid', 'id'))
    return { entry: fallback, diagnostics }
  }
  const entry = buildManifestEntry(rawId, data, rel, diagnostics.length > 0)
  validateManifestReferences(baseDir, rel, data, statSize, diagnostics)
  if (diagnostics.length > 0) {
    entry.state = 'unconfigured'
    entry.diagnostic = diagnostics[0]
  }
  return { entry, diagnostics }
}

/**
 * Bounded host-side model catalog scan. Never loads models, starts a worker or
 * treats unchecked metadata as verified/executable.
 */
export function scanModelCatalog(
  modelsDir: string,
  options: ModelCatalogScanOptions = {},
): ModelCatalogScan {
  const dir = path.resolve(modelsDir)
  let exists: boolean
  try {
    exists = fs.statSync(dir).isDirectory()
  } catch {
    exists = false
  }
  let modelsYml: boolean
  try {
    modelsYml = fs.statSync(path.join(dir, 'models.yml')).isFile()
  } catch {
    modelsYml = false
  }
  const entries: ModelCatalogEntry[] = []
  for (const id of options.legacyIds ?? []) {
    entries.push({
      id,
      version: null,
      format: 'onnx',
      task: null,
      adapter: null,
      source: 'models.yml',
      state: 'unchecked',
      verification: 'unverified',
      manifestPath: null,
    })
  }
  if (!exists) {
    return {
      dir,
      exists,
      modelsYml,
      manifestCandidates: 0,
      entries: entries.sort((left, right) => left.id.localeCompare(right.id)),
      diagnostics: [],
    }
  }
  const statSize = options.statSize ?? defaultStatSize
  const candidates = collectManifestCandidates(dir)
  if (candidates.length > MAX_MODEL_CANDIDATES) {
    return {
      dir,
      exists,
      modelsYml,
      manifestCandidates: candidates.length,
      entries: entries.sort((left, right) => left.id.localeCompare(right.id)),
      diagnostics: [
        diagnose(
          '',
          'too many model.json candidates under the shared models root',
          'manifestCandidates',
          { actual: candidates.length, limit: MAX_MODEL_CANDIDATES },
        ),
      ],
    }
  }
  const diagnostics: ModelCatalogDiagnostic[] = []
  const manifestEntries: ModelCatalogEntry[] = []
  for (const candidate of candidates) {
    const summarized = summarizeManifest(dir, candidate, statSize)
    manifestEntries.push(summarized.entry)
    diagnostics.push(...summarized.diagnostics)
  }
  const legacyIds = new Set(options.legacyIds ?? [])
  for (const entry of manifestEntries) {
    if (legacyIds.has(entry.id)) {
      const conflict = diagnose(
        entry.manifestPath ?? '',
        'duplicate model id across legacy models.yml and model.json: ' + entry.id,
        'id',
      )
      diagnostics.push(conflict)
      entry.state = 'unconfigured'
      entry.diagnostic = conflict
    }
    entries.push(entry)
  }
  return {
    dir,
    exists,
    modelsYml,
    manifestCandidates: candidates.length,
    entries: entries.sort((left, right) => left.id.localeCompare(right.id)),
    diagnostics,
  }
}
