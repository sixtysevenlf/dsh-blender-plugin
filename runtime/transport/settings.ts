// Settings channel: the host builds one object, the add-on applies it and answers
// with `settings_ack`. Everything here is shared contract — the schema literal is
// generated from contracts/source/protocol.json so host and add-on cannot drift.
//
// Two rules that the rest of the transport relies on:
//   * the manifest describes the *layout* (`<domain>/<module>.py` or
//     `<domain>/<module>/__init__.py`, hashed over raw bytes) — it is not an
//     authentication mechanism;
//   * a settings ack that did not apply `runtime` never becomes ready.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { RuntimeEnv } from '../app-context.js'
import type { EnvSettings } from '../paths/create.js'
import { resolvePkgRoot, resolvePyRoot } from '../config/defaults.js'
import {
  captureDefaults,
  diagnosticsDefaults,
  engineDefault,
  featuresList,
} from '../settings-values.js'
import type { CaptureDefaults, DiagnosticsDefaults } from '../settings-values.js'
import { SETTINGS_SCHEMA } from './gateway-schema.generated.js'
import type { SettingsForm } from './gateway-schema.generated.js'

/** `<plugin>/blender/python/dsh_blender_runtime` — manifest keys are relative to this directory. */
const PKG_ROOT = resolvePkgRoot(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'),
)
export const PY_PACKAGE_DIR = path.join(resolvePyRoot(PKG_ROOT), 'dsh_blender_runtime')
/** `modules.json` itself is part of the manifest (the layout contract). */
export const MANIFEST_ROOT_KEY = 'modules.json'

export type { SettingsForm }

export interface RuntimeSettings {
  /** Package root (`<plugin>/py`) as seen by the Blender process. */
  root: string
  form: SettingsForm
  /** Relative entry key → sha256 of the raw bytes (lowercase hex). */
  manifest: Record<string, string>
  /** Module name → module-level `__version__` on disk. */
  versions: Record<string, string>
  manifest_ms: number
  import_ms?: number
}

export interface SettingsPayload {
  runtime: RuntimeSettings
  /** 路径事实：add-on 应用后写进会话记录，Blender 侧 `_paths_live` 读它。 */
  env?: EnvSettings
  /** 探针节奏与回执分段耗时（连接线程应用）。 */
  diagnostics?: DiagnosticsDefaults
  /** 能力协商：add-on 与自己的集合取交集，未知名字只降级。 */
  features?: string[]
  /** 渲染引擎偏好（主线程应用；标识仍由运行中的 Blender 解析）。 */
  engine?: { default: string }
  /** 暂停态截图默认值（主线程应用；dispatcher 与 addon 读同一组值）。 */
  capture?: {
    overlays?: boolean
    background?: boolean
    color_management?: boolean
    shading?: string
  }
  [key: string]: unknown
}

export interface SettingsIgnored {
  key: string
  reason: string
}

export interface SettingsFailure {
  key: string
  error: string
}

export interface SettingsBlocked {
  key: string
  by: string
}

/** What the add-on reports back after applying (or refusing) the payload. */
export interface SettingsAck {
  applied: string[]
  pending: string[]
  ignored: SettingsIgnored[]
  failed: SettingsFailure[]
  blocked: SettingsBlocked[]
  runtime: {
    root: string
    form: SettingsForm
    /** Keys whose bytes differ from the sent manifest; empty means the tree matched. */
    manifest_mismatch: string[]
    /** Disk version differs from the one already imported (stale session tree). */
    stale_tree?: StaleEntry[]
    manifest_ms: number
    import_ms: number
  }
  /** Module name → `__version__` of the module objects currently in sys.modules. */
  loaded_versions: Record<string, string>
}

/** 盘上版本与已导入版本不一致的模块（会话里换过源码、忘了重载）。 */
export interface StaleEntry {
  key: string
  disk: string
  loaded: string
}

/** Main-thread keys answered later by `settings_update_ack`. */
export interface SettingsUpdateAck {
  applied: string[]
  failed: SettingsFailure[]
  /** Revision this ack settles; scoped to `epoch` (决策 9 第 5 条) */
  settings_rev: number
  epoch: number
  loaded_versions?: Record<string, string>
}

export function settingsFormOf(root: string): SettingsForm {
  if (/^[A-Za-z]:[\\/]/.test(root)) return 'drive'
  if (root.startsWith('\\\\')) return 'unc'
  return 'posix'
}

const VERSION_RE = /^__version__\s*=\s*["']([^"'\s]+)["']\s*$/m

function readVersion(file: string): string {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
  const match = VERSION_RE.exec(text)
  return match ? match[1] : ''
}

function hashFile(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

export interface BuiltManifest {
  manifest: Record<string, string>
  versions: Record<string, string>
  manifest_ms: number
}

/** Declared package modules (`packages`), straight from `<packageDir>/modules.json`. */
function readPackages(packageDir: string): Set<string> {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(packageDir, MANIFEST_ROOT_KEY), 'utf8')) as {
      packages?: unknown
    }
    const names = Array.isArray(raw.packages) ? raw.packages : []
    return new Set(names.filter((item): item is string => typeof item === 'string'))
  } catch {
    return new Set()
  }
}

/** Registered module → domain, straight from `<packageDir>/modules.json`. */
function readDomains(packageDir: string): Record<string, string> {
  const raw = JSON.parse(fs.readFileSync(path.join(packageDir, MANIFEST_ROOT_KEY), 'utf8')) as {
    modules?: unknown
  }
  const modules =
    raw.modules && typeof raw.modules === 'object' && !Array.isArray(raw.modules)
      ? (raw.modules as Record<string, unknown>)
      : {}
  const out: Record<string, string> = {}
  for (const [name, domain] of Object.entries(modules)) out[name] = String(domain)
  return out
}

/**
 * Walk `modules.json` and hash each entry. Both entry forms are accepted so a
 * module can become a package without touching this walker. `_impl` files are
 * never part of the set: they are implementation detail, not addressable modules.
 *
 * Resolved from `packageDir` (not from the global PY_ROOT manifest) so the host
 * and the add-on can hash the same tree the handshake names.
 */
export function buildManifest(packageDir: string = PY_PACKAGE_DIR): BuiltManifest {
  const started = Date.now()
  const manifest: Record<string, string> = {}
  const versions: Record<string, string> = {}
  let domains: Record<string, string>
  try {
    manifest[MANIFEST_ROOT_KEY] = hashFile(path.join(packageDir, MANIFEST_ROOT_KEY))
    domains = readDomains(packageDir)
  } catch {
    // A missing modules.json is reported as an empty manifest entry set; the
    // add-on side then reports the mismatch instead of failing the handshake.
    return { manifest, versions, manifest_ms: Date.now() - started }
  }
  const packages = readPackages(packageDir)
  for (const [name, domain] of Object.entries(domains)) {
    const dir = path.join(packageDir, domain)
    const packaged = packages.has(name)
    const fileForm = path.join(dir, name + '.py')
    const packageForm = path.join(dir, name, '__init__.py')
    // The declared form wins: a package without __init__.py must fail the
    // manifest comparison instead of silently hashing the file that is left.
    const key = packaged ? domain + '/' + name + '/__init__.py' : domain + '/' + name + '.py'
    const file = packaged ? packageForm : fileForm
    let hash: string
    try {
      hash = hashFile(file)
    } catch {
      continue
    }
    manifest[key] = hash
    const version = readVersion(file)
    if (version) versions[name] = version
  }
  return { manifest, versions, manifest_ms: Date.now() - started }
}

export interface SettingsBuild {
  settings: SettingsPayload
  /** Host-side package root (not the mapped one) for diagnostics. */
  packageDir: string
}

/** Build the slice-1 payload: `runtime` plus the path facts (3.1 `settings.env`). */
/** Unset capture keys are omitted so the add-on keeps its own built-in default. */
function compactCapture(value: CaptureDefaults): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (value.overlays !== null) out.overlays = value.overlays
  if (value.shading !== null) out.shading = value.shading
  out.background = value.background
  out.color_management = value.color_management
  return out
}

export function buildSettings(runtime: RuntimeEnv): SettingsBuild {
  const root = runtime.paths.PY_ROOT
  const built = buildManifest(path.join(root, 'dsh_blender_runtime'))
  const mapped = runtime.paths.toBlenderPath(root)
  const settings: SettingsPayload = {
    runtime: {
      root: mapped,
      form: settingsFormOf(mapped),
      manifest: built.manifest,
      versions: built.versions,
      manifest_ms: built.manifest_ms,
    },
    env: runtime.paths.ENV_SETTINGS,
    engine: { default: engineDefault(runtime.config) },
    capture: compactCapture(captureDefaults(runtime.config)),
    diagnostics: diagnosticsDefaults(runtime.config),
    features: featuresList(runtime.config),
  }
  return { settings, packageDir: root }
}

type SchemaNode = Record<string, unknown>

function typeOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

function nodeOf(schema: unknown): SchemaNode {
  return schema && typeof schema === 'object' && !Array.isArray(schema)
    ? (schema as SchemaNode)
    : {}
}

function matchesPattern(pattern: unknown, value: string): boolean {
  if (typeof pattern !== 'string') return true
  try {
    return new RegExp(pattern).test(value)
  } catch {
    return false
  }
}

interface SchemaError {
  /** Dotted path of the offending value (`settings.runtime.form`). */
  path: string
  message: string
}

/** Minimal JSON-Schema walker for the subset contracts/source/protocol.json uses. */
function checkNode(schema: unknown, value: unknown, at: string): SchemaError | null {
  const node = nodeOf(schema)
  const type = node.type
  if (typeof type === 'string' && typeOf(value) !== type)
    return { path: at, message: at + ' 必须是 ' + type + '（收到 ' + typeOf(value) + '）' }
  if (Array.isArray(node.enum) && !node.enum.some((item) => item === value))
    return { path: at, message: at + ' 必须是 ' + node.enum.map(String).join(' / ') + ' 之一' }
  if (typeof value === 'string') {
    if (typeof node.minLength === 'number' && value.length < node.minLength)
      return { path: at, message: at + ' 长度必须 ≥ ' + String(node.minLength) }
    if (!matchesPattern(node.pattern, value))
      return { path: at, message: at + ' 不匹配 ' + String(node.pattern) }
    return null
  }
  if (typeof value === 'number') {
    if (typeof node.minimum === 'number' && value < node.minimum)
      return { path: at, message: at + ' 必须 ≥ ' + String(node.minimum) }
    return null
  }
  if (Array.isArray(value)) {
    const items = node.items
    if (typeof node.minItems === 'number' && value.length < node.minItems)
      return { path: at, message: at + ' 至少要有 ' + String(node.minItems) + ' 项' }
    if (items && typeof items === 'object') {
      for (let i = 0; i < value.length; i += 1) {
        const error = checkNode(items, value[i], at + '[' + String(i) + ']')
        if (error) return error
      }
    }
    return null
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const required = Array.isArray(node.required)
      ? node.required.filter((k) => typeof k === 'string')
      : []
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(record, key))
        return { path: at + '.' + key, message: at + ' 缺少字段 ' + key }
    }
    const properties = nodeOf(node.properties)
    const patternProperties = nodeOf(node.patternProperties)
    const additional = node.additionalProperties
    for (const [key, item] of Object.entries(record)) {
      const declared = Object.prototype.hasOwnProperty.call(properties, key)
        ? properties[key]
        : null
      if (declared !== null) {
        const error = checkNode(declared, item, at + '.' + key)
        if (error) return error
        continue
      }
      const patterns = Object.keys(patternProperties)
      if (patterns.length) {
        const matching = patterns.filter((pattern) => matchesPattern(pattern, key))
        if (matching.length) {
          for (const pattern of matching) {
            const error = checkNode(patternProperties[pattern], item, at + '.' + key)
            if (error) return error
          }
          continue
        }
      }
      if (additional === false) return { path: at + '.' + key, message: at + ' 不允许字段 ' + key }
      if (additional && typeof additional === 'object') {
        const error = checkNode(additional, item, at + '.' + key)
        if (error) return error
      }
    }
  }
  return null
}

export type SettingsValidation =
  | { ok: true; settings: SettingsPayload }
  | {
      ok: false
      code: 'missing_field' | 'invalid_field'
      key: string
      message: string
      fix: string
    }

const SETTINGS_FIX =
  '升级 Blender 中的 DSH Blender Bridge 扩展到 2.1.1（protocol 13），或在 contracts/source/protocol.json 修正 settings.schema 后重新生成。'

/** Validate an outgoing payload (and a handshake that claims to be one). */
export function validateSettings(value: unknown): SettingsValidation {
  const error = checkNode(SETTINGS_SCHEMA, value, 'settings')
  if (error) {
    return {
      ok: false,
      code: error.message.includes('缺少字段') ? 'missing_field' : 'invalid_field',
      key: error.path,
      message: error.message,
      fix: SETTINGS_FIX,
    }
  }
  return { ok: true, settings: value as SettingsPayload }
}

/** Non-negative integer, or undefined when the field is absent/not a number. */
function numberField(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) return null
  return value.slice() as string[]
}

function staleEntries(value: unknown): StaleEntry[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) return null as unknown as StaleEntry[]
  const out: StaleEntry[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') return null as unknown as StaleEntry[]
    const row = item as Record<string, unknown>
    if (
      typeof row.key !== 'string' ||
      typeof row.disk !== 'string' ||
      typeof row.loaded !== 'string'
    ) {
      return null as unknown as StaleEntry[]
    }
    if (!row.key) return null as unknown as StaleEntry[]
    out.push({ key: row.key, disk: row.disk, loaded: row.loaded })
  }
  return out
}

function recordOfStrings(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item !== 'string') return null
    out[key] = item
  }
  return out
}

function failuresOf(value: unknown): SettingsFailure[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value)) return null
  const out: SettingsFailure[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') return null
    const record = item as Record<string, unknown>
    if (typeof record.key !== 'string' || typeof record.error !== 'string') return null
    out.push({ key: record.key, error: record.error })
  }
  return out
}

/** Validate a `settings_ack`; the add-on is the only producer and may be buggy. */
export function validateSettingsAck(
  value: unknown,
): { ok: true; ack: SettingsAck } | { ok: false; message: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return { ok: false, message: 'settings_ack 必须是 JSON 对象。' }
  const raw = value as Record<string, unknown>
  const applied = stringArray(raw.applied)
  const pending = stringArray(raw.pending)
  const loaded = recordOfStrings(raw.loaded_versions)
  const failed = failuresOf(raw.failed)
  const runtime = raw.runtime
  if (!applied) return { ok: false, message: 'settings_ack.applied 必须是字符串数组。' }
  if (!pending) return { ok: false, message: 'settings_ack.pending 必须是字符串数组。' }
  if (!loaded) return { ok: false, message: 'settings_ack.loaded_versions 必须是字符串表。' }
  if (!failed) return { ok: false, message: 'settings_ack.failed 必须是 {key,error} 数组。' }
  if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime))
    return { ok: false, message: 'settings_ack.runtime 必须是对象。' }
  const rt = runtime as Record<string, unknown>
  if (typeof rt.root !== 'string' || rt.root.trim() === '')
    return { ok: false, message: 'settings_ack.runtime.root 必须是非空字符串。' }
  if (rt.form !== 'posix' && rt.form !== 'drive' && rt.form !== 'unc')
    return { ok: false, message: 'settings_ack.runtime.form 必须是 posix / drive / unc。' }
  const stale = staleEntries(rt.stale_tree)
  if (stale === null) {
    return { ok: false, message: 'settings_ack.runtime.stale_tree 必须是 {key,disk,loaded} 表。' }
  }
  const mismatch = stringArray(rt.manifest_mismatch)
  if (!mismatch)
    return { ok: false, message: 'settings_ack.runtime.manifest_mismatch 必须是字符串数组。' }
  if (typeof rt.manifest_ms !== 'number' || rt.manifest_ms < 0)
    return { ok: false, message: 'settings_ack.runtime.manifest_ms 必须是 ≥ 0 的数字。' }
  if (typeof rt.import_ms !== 'number' || rt.import_ms < 0)
    return { ok: false, message: 'settings_ack.runtime.import_ms 必须是 ≥ 0 的数字。' }
  const ignoredRaw = raw.ignored === undefined ? [] : raw.ignored
  const blockedRaw = raw.blocked === undefined ? [] : raw.blocked
  if (!Array.isArray(ignoredRaw)) return { ok: false, message: 'settings_ack.ignored 必须是数组。' }
  if (!Array.isArray(blockedRaw)) return { ok: false, message: 'settings_ack.blocked 必须是数组。' }
  const ignored: SettingsIgnored[] = []
  for (const item of ignoredRaw) {
    const record = item as Record<string, unknown> | null
    if (!record || typeof record.key !== 'string' || typeof record.reason !== 'string')
      return { ok: false, message: 'settings_ack.ignored 项必须是 {key,reason}。' }
    ignored.push({ key: record.key, reason: record.reason })
  }
  const blocked: SettingsBlocked[] = []
  for (const item of blockedRaw) {
    const record = item as Record<string, unknown> | null
    if (!record || typeof record.key !== 'string' || typeof record.by !== 'string')
      return { ok: false, message: 'settings_ack.blocked 项必须是 {key,by}。' }
    blocked.push({ key: record.key, by: record.by })
  }
  return {
    ok: true,
    ack: {
      applied,
      pending,
      ignored,
      failed,
      blocked,
      runtime: {
        root: rt.root,
        form: rt.form,
        manifest_mismatch: mismatch,
        ...(stale.length ? { stale_tree: stale } : {}),
        manifest_ms: rt.manifest_ms,
        import_ms: rt.import_ms,
      },
      loaded_versions: loaded,
    },
  }
}

export function validateSettingsUpdateAck(
  value: unknown,
): { ok: true; ack: SettingsUpdateAck } | { ok: false; message: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return { ok: false, message: 'settings_update_ack 必须是 JSON 对象。' }
  const raw = value as Record<string, unknown>
  const applied = stringArray(raw.applied)
  if (!applied) return { ok: false, message: 'settings_update_ack.applied 必须是字符串数组。' }
  const failed = failuresOf(raw.failed)
  if (!failed) return { ok: false, message: 'settings_update_ack.failed 必须是 {key,error} 数组。' }
  let loaded: Record<string, string> | undefined
  if (raw.loaded_versions !== undefined) {
    const parsed = recordOfStrings(raw.loaded_versions)
    if (!parsed)
      return { ok: false, message: 'settings_update_ack.loaded_versions 必须是字符串表。' }
    loaded = parsed
  }
  // An ack from an older add-on carries no revision/epoch; treat them as 0 so
  // the update is still applied (task 5.5's compatibility rule) instead of lost.
  const settingsRev = numberField(raw.settings_rev) ?? 0
  const epoch = numberField(raw.epoch) ?? 0
  return {
    ok: true,
    ack: {
      applied,
      failed,
      settings_rev: settingsRev,
      epoch,
      ...(loaded ? { loaded_versions: loaded } : {}),
    },
  }
}
