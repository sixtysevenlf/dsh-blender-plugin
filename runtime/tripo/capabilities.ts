// Declarative validation and catalog projection driven by the generated
// manifest (contracts/source/tripo.json). No capability facts are duplicated
// here: model lists, input policies, rules and outcome selectors all come from
// TRIPO_MANIFEST.
import fs from 'node:fs'
import path from 'node:path'
import {
  TRIPO_DOCS_AS_OF,
  TRIPO_MANIFEST,
  TRIPO_SOURCE_PATH,
  TRIPO_SOURCE_SHA256,
} from './capabilities.generated.js'
import type { TripoCapabilityId } from './capabilities.generated.js'
import {
  invalidRequest,
  isTripoErrorCode,
  TripoModuleError,
  unsupportedCapability,
  unsupportedModel,
} from './errors.js'
import type {
  TripoCallContext,
  TripoCapabilityId as PublicCapabilityId,
  TripoCatalogCapability,
  TripoCatalogModel,
  TripoCatalogOperation,
  TripoCatalogView,
  TripoInput,
  TripoJson,
  TripoPreparedView,
  TripoRequest,
} from './types.js'

type JsonObject = Record<string, unknown>

export interface FieldSpec {
  type?: string
  required?: boolean
  min?: number
  max?: number
  exclusiveMin?: number
  minLength?: number
  maxLength?: number
  values?: readonly string[]
  default?: unknown
  models?: readonly string[]
  minItems?: number
  maxItems?: number
  uniqueBy?: string
  items?: FieldSpec
  properties?: Record<string, FieldSpec>
}

export interface InputPolicySpec {
  accepts: readonly string[]
  required?: boolean
  array?: boolean
  minItems?: number
  maxItems?: number
  maxItemsByModel?: Record<string, number>
  viewOrder?: readonly string[]
  frontRequired?: boolean
  taskIdUpstreamTypes?: readonly string[]
  taskIdUpstreamType?: string
  taskIdSingleOnly?: boolean
  taskIdCannotMix?: boolean
  taskIdAllowed?: boolean
  taskIdAnySuccessful?: boolean
  sessionTaskTypes?: readonly string[]
  sessionMustEndStatus?: string
  fileKind?: 'image' | 'model'
  formats?: readonly string[]
  formatsBySegType?: Record<string, readonly string[]>
  maxBytes?: number
  maxBytesBySegType?: Record<string, number>
  maxFaces?: number
  maxEquivalentTriangles?: number
  allowedExtensions?: readonly string[]
  lowercaseExtensionOnly?: boolean
  rejectExtensions?: readonly string[]
  minLength?: number
  maxLength?: number
  onExpired?: string
  recoveryHint?: string
}

export interface FileOutcomeSpec {
  role: string
  selector: string
  required: boolean
  extensions?: readonly string[]
  basename?: string
  allowNoExtension?: boolean
  preserveAsIs?: boolean
}

export interface DataOutcomeSpec {
  field: string
  selector: string
  required: boolean
  type: string
  values?: readonly string[]
}

export interface CapabilitySpec {
  id: string
  taskType: string
  taskTypes?: readonly string[]
  group: string
  models: readonly string[]
  modelRequired?: boolean
  modelAllowed?: boolean
  defaultModel?: string
  inputPolicy: Record<string, InputPolicySpec>
  validation: {
    fields: Record<string, FieldSpec>
    rules: readonly RuleSpec[]
  }
  outcome: {
    kind: 'files' | 'data' | 'files-and-data' | 'none'
    files: readonly FileOutcomeSpec[]
    data: readonly DataOutcomeSpec[]
    shapeSource?: string
  }
  billing: { kind: string; notes: string; sourceUrls: readonly string[] }
  sourceUrls: readonly string[]
}

export interface ModelSpec {
  id: string
  selectable: boolean
  family?: string
  version?: string
  params: JsonObject
  billing: string
  sourceUrls: readonly string[]
}

interface Condition {
  all?: readonly Condition[]
  any?: readonly Condition[]
  not?: Condition
  modelIn?: readonly string[]
  param?: string
  eq?: unknown
  neq?: unknown
  in?: readonly unknown[]
  present?: boolean
  absent?: boolean
  nonEmpty?: boolean
}

interface RejectSpec {
  code?: string
  field?: string
  message?: string
}

interface ConstrainSpec {
  field: string
  min?: number
  max?: number
  exclusiveMin?: number
  values?: readonly string[]
}

interface RuleSpec {
  id?: string
  type?: string
  when?: Condition
  reject?: RejectSpec
  constrain?: ConstrainSpec
  requireBoth?: readonly string[]
  validator?: JsonObject
  spec?: JsonObject
}

const MANIFEST = TRIPO_MANIFEST as unknown as {
  schemaVersion: number
  docsAsOf: string
  baseUrl: string
  operations: ReadonlyArray<{
    id: string
    category: string
    group: string
    method: string
    path: string
    entry: string
    taskCapability: string | null
    retryClass: string
    sourceUrls: readonly string[]
  }>
  nonTask: {
    files: {
      productLimits: {
        imageMaxBytes: number
        modelMaxBytes: number
        multipartAutoThresholdBytes: number
      }
      formats: Record<string, { kind: 'image' | 'model'; multipart: boolean; presign: boolean }>
      aliases: Record<string, string>
      multipart: { formField: string; formats: readonly string[] }
      presign: { formats: readonly string[]; requestFields: readonly string[] }
    }
  }
  models: readonly ModelSpec[]
  capabilities: readonly CapabilitySpec[]
}

const CAPABILITIES = new Map<string, CapabilitySpec>(
  MANIFEST.capabilities.map((cap) => [cap.id, cap]),
)
const MODELS = new Map<string, ModelSpec>(MANIFEST.models.map((model) => [model.id, model]))
const OPERATIONS = MANIFEST.operations

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const FILE_TOKEN = /^file_[A-Za-z0-9._-]{3,}$/

function isRecord(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function cloneJson<T extends TripoJson>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value))
    return value.map((entry) => cloneJson(entry as TripoJson)) as unknown as T
  const out: { [key: string]: TripoJson } = {}
  for (const [key, entry] of Object.entries(value)) out[key] = cloneJson(entry as TripoJson)
  return out as unknown as T
}

function cloneJsonStrict(value: unknown, field: string, seen: WeakSet<object>): TripoJson {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw invalidRequest(field, `${field} must contain only JSON-serializable values`)
    }
    return value
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw invalidRequest(field, `${field} must not contain circular references`)
    }
    seen.add(value)
    const out = value.map((entry) => cloneJsonStrict(entry, field, seen))
    seen.delete(value)
    return out
  }
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
      throw invalidRequest(field, `${field} must contain only JSON-serializable values`)
    }
    if (seen.has(value)) {
      throw invalidRequest(field, `${field} must not contain circular references`)
    }
    seen.add(value)
    const out: { [key: string]: TripoJson } = {}
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) {
        throw invalidRequest(field, `${field} must contain only JSON-serializable values`)
      }
      out[key] = cloneJsonStrict(entry, field, seen)
    }
    seen.delete(value)
    return out
  }
  throw invalidRequest(field, `${field} must contain only JSON-serializable values`)
}

export function listCapabilities(): readonly CapabilitySpec[] {
  return MANIFEST.capabilities
}

export function getCapabilitySpec(id: string): CapabilitySpec | undefined {
  return CAPABILITIES.get(id)
}

export function listModels(): readonly ModelSpec[] {
  return MANIFEST.models
}

export function getModelSpec(id: string): ModelSpec | undefined {
  return MODELS.get(id)
}

export function getOperationSpec(id: string) {
  return OPERATIONS.find((op) => op.id === id)
}

export function getInputFieldSpecs(id: string): Record<string, InputPolicySpec> {
  const cap = CAPABILITIES.get(id)
  if (!cap) throw unsupportedCapability('capability', `unsupported capability: ${id}`)
  return cap.inputPolicy
}

export function normalizeFormat(value: string): string {
  const cleaned = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/^\./, '')
  return MANIFEST.nonTask.files.aliases[cleaned] ?? cleaned
}

export function formatInfo(
  normalized: string,
): { kind: 'image' | 'model'; multipart: boolean; presign: boolean } | undefined {
  return MANIFEST.nonTask.files.formats[normalized]
}

export function filesManifest() {
  return MANIFEST.nonTask.files
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

export function isFileToken(value: unknown): value is string {
  return typeof value === 'string' && FILE_TOKEN.test(value)
}

function parseIPv4Host(host: string): number[] | null {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const octets: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const value = Number(part)
    if (!Number.isInteger(value) || value < 0 || value > 255) return null
    octets.push(value)
  }
  return octets
}

function parseIPv6Host(host: string): number[] | null {
  let address = host.toLowerCase()
  if (address.startsWith('[') && address.endsWith(']')) address = address.slice(1, -1)
  if (!address || address.includes('%')) return null
  if (address.includes('.')) {
    const lastColon = address.lastIndexOf(':')
    if (lastColon < 0) return null
    const tail = parseIPv4Host(address.slice(lastColon + 1))
    if (!tail) return null
    address =
      address.slice(0, lastColon + 1) +
      ((tail[0] << 8) | tail[1]).toString(16) +
      ':' +
      ((tail[2] << 8) | tail[3]).toString(16)
  }
  const doubleColon = address.indexOf('::')
  if (doubleColon !== -1) {
    if (address.indexOf('::', doubleColon + 2) !== -1) return null
    const left = address.slice(0, doubleColon)
    const right = address.slice(doubleColon + 2)
    const leftParts = left ? left.split(':') : []
    const rightParts = right ? right.split(':') : []
    const valid = (part: string): boolean => /^[0-9a-f]{1,4}$/.test(part)
    if (!leftParts.every(valid) || !rightParts.every(valid)) return null
    if (leftParts.length + rightParts.length >= 8) return null
    const zeroCount = 8 - leftParts.length - rightParts.length
    return [...leftParts, ...Array<string>(zeroCount).fill('0'), ...rightParts].map((part) =>
      parseInt(part, 16),
    )
  }
  const parts = address.split(':')
  if (parts.length !== 8 || !parts.every((part) => /^[0-9a-f]{1,4}$/.test(part))) return null
  return parts.map((part) => parseInt(part, 16))
}

function isNonPublicIPv4(octets: readonly number[]): boolean {
  const [first, second, third] = octets
  if (first === 0) return true
  if (first === 10) return true
  if (first === 100 && second >= 64 && second <= 127) return true
  if (first === 127) return true
  if (first === 169 && second === 254) return true
  if (first === 172 && second >= 16 && second <= 31) return true
  if (first === 192 && second === 168) return true
  if (first === 192 && second === 0 && (third === 0 || third === 2)) return true
  if (first === 198 && (second === 18 || second === 19)) return true
  if (first === 198 && second === 51 && third === 100) return true
  if (first === 203 && second === 0 && third === 113) return true
  if (first >= 224) return true
  return false
}

function isNonPublicIPv6(groups: readonly number[]): boolean {
  if (groups.length !== 8) return true
  const allZero = groups.every((group) => group === 0)
  if (allZero) return true
  const loopback = groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1
  if (loopback) return true
  if ((groups[0] & 0xfe00) === 0xfc00) return true
  if ((groups[0] & 0xffc0) === 0xfe80) return true
  if ((groups[0] & 0xffc0) === 0xfec0) return true
  if ((groups[0] & 0xff00) === 0xff00) return true
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true
  // IPv4-mapped, IPv4-compatible and NAT64 embedded addresses inherit IPv4 rules.
  const embeddedPrefix = groups.slice(0, 5).every((group) => group === 0)
  const embeddedIPv4 = (high: number, low: number): boolean =>
    isNonPublicIPv4([(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff])
  if (embeddedPrefix && (groups[5] === 0xffff || groups[5] === 0)) {
    if (groups[5] === 0xffff || groups[6] !== 0 || groups[7] !== 0) {
      return embeddedIPv4(groups[6], groups[7])
    }
  }
  if (
    groups[0] === 0x0064 &&
    groups[1] === 0xff9b &&
    groups.slice(2, 6).every((group) => group === 0)
  ) {
    return embeddedIPv4(groups[6], groups[7])
  }
  if (groups[0] === 0x2002) return embeddedIPv4(groups[1], groups[2])
  return false
}

export function isPublicHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (url.username || url.password) return false
  let host = url.hostname.toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1)
  } else {
    host = host.replace(/\.+$/, '')
  }
  if (!host) return false
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false
  if (host.includes(':')) {
    const groups = parseIPv6Host(host)
    return groups !== null && !isNonPublicIPv6(groups)
  }
  const ipv4 = parseIPv4Host(host)
  if (ipv4) return !isNonPublicIPv4(ipv4)
  return true
}

export interface LocalFileInfo {
  path: string
  relativePath: string
  format: string
  kind: 'image' | 'model'
  size: number
}

export interface ProbeOptions {
  field?: string
  formats?: readonly string[]
  maxBytes?: number
  fileKind?: 'image' | 'model'
  allowedExtensions?: readonly string[]
  lowercaseExtensionOnly?: boolean
  rejectExtensions?: readonly string[]
}

function containsPath(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))
}

function sniffFormat(header: Buffer, size: number): string | 'text' | 'unknown' {
  if (header.length === 0) return 'unknown'
  const starts = (bytes: number[]) => bytes.every((byte, index) => header[index] === byte)
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (starts([0xff, 0xd8, 0xff])) return 'jpeg'
  if (
    header.length >= 12 &&
    header.subarray(0, 4).toString('ascii') === 'RIFF' &&
    header.subarray(8, 12).toString('ascii') === 'WEBP'
  )
    return 'webp'
  if (starts([0x42, 0x4d])) return 'bmp'
  if (starts([0x49, 0x49, 0x2a, 0x00]) || starts([0x4d, 0x4d, 0x00, 0x2a])) return 'tiff'
  if (header.subarray(0, 4).toString('ascii') === 'glTF') return 'glb'
  if (starts([0x50, 0x4b, 0x03, 0x04])) return 'zip'
  const text = header
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
  if (text.startsWith('Kaydara FBX Binary') || text.startsWith('FBX')) return 'fbx'
  if (text.startsWith('solid') || text.startsWith('SOLID')) return 'stl'
  if (text.startsWith('ply')) return 'ply'
  if (text.startsWith('PXR-USDC') || text.startsWith('#usda') || text.startsWith('USDA'))
    return 'usd'
  if (text.startsWith('{') || text.startsWith('[')) return 'text'
  if (size >= 84 && header.length >= 4) {
    // binary STL: 80-byte header + uint32 triangle count + 50 bytes per triangle
    // Header sniffing only has the first bytes, so recognise the 4-byte count later.
    return 'unknown'
  }
  if (!header.includes(0)) return 'text'
  return 'unknown'
}

function signatureMatches(format: string, header: Buffer, size: number, filePath: string): boolean {
  const sig = sniffFormat(header, size)
  const textFormats = new Set(['gltf', 'obj'])
  if (format === 'png') return sig === 'png'
  if (format === 'jpeg') return sig === 'jpeg'
  if (format === 'webp') return sig === 'webp'
  if (format === 'bmp') return sig === 'bmp'
  if (format === 'tiff') return sig === 'tiff'
  if (format === 'glb') return sig === 'glb'
  if (format === '3mf' || format === 'usdz') return sig === 'zip'
  if (format === 'fbx') return sig === 'fbx'
  if (format === 'stl') {
    if (sig === 'stl') return true
    if (size >= 84) {
      try {
        const fd = fs.openSync(filePath, 'r')
        try {
          const count = Buffer.alloc(4)
          fs.readSync(fd, count, 0, 4, 80)
          const triangles = count.readUInt32LE(0)
          if (84 + triangles * 50 === size) return true
        } finally {
          fs.closeSync(fd)
        }
      } catch {
        return false
      }
    }
    return false
  }
  if (format === 'ply') return sig === 'ply'
  if (format === 'usd') return sig === 'usd'
  if (textFormats.has(format)) return sig === 'text'
  return false
}

interface ProbedFileTarget {
  workspaceReal: string
  real: string
  stat: fs.Stats
}

function resolveProbedFile(
  inputPath: string,
  workspaceDir: string,
  field: string,
): ProbedFileTarget {
  if (typeof inputPath !== 'string' || inputPath.trim().length === 0) {
    throw invalidRequest(field, 'file path must be a non-empty string')
  }
  if (inputPath.includes('\0')) throw invalidRequest(field, 'file path contains NUL')
  const segments = inputPath.split(/[\\/]+/)
  if (segments.includes('..')) throw invalidRequest(field, 'file path must not contain ..')
  const workspaceReal = fs.realpathSync(workspaceDir)
  const candidate = path.isAbsolute(inputPath)
    ? path.resolve(inputPath)
    : path.resolve(workspaceReal, inputPath)
  if (!containsPath(workspaceReal, candidate)) {
    throw invalidRequest(field, 'file path escapes the workspace')
  }
  let real: string
  try {
    real = fs.realpathSync(candidate)
  } catch {
    throw invalidRequest(field, 'file does not exist')
  }
  if (!containsPath(workspaceReal, real)) {
    throw invalidRequest(field, 'file path escapes the workspace')
  }
  let stat: fs.Stats
  try {
    stat = fs.statSync(real)
  } catch {
    throw invalidRequest(field, 'file is not readable')
  }
  if (!stat.isFile()) throw invalidRequest(field, 'path is not a regular file')
  if (stat.size <= 0) throw invalidRequest(field, 'file is empty')
  return { workspaceReal, real, stat }
}

function validateProbedFormat(
  real: string,
  options: ProbeOptions,
  field: string,
): {
  rawExt: string
  format: string
  info: { kind: 'image' | 'model'; multipart: boolean; presign: boolean }
} {
  const rawExt = path.extname(real)
  if (!rawExt) throw invalidRequest(field, 'file has no extension')
  const originalExt = rawExt.slice(1)
  if (options.lowercaseExtensionOnly && originalExt !== originalExt.toLowerCase()) {
    throw invalidRequest(field, 'file extension must be lowercase')
  }
  if (options.rejectExtensions?.some((ext) => ext.toLowerCase() === rawExt.toLowerCase())) {
    throw invalidRequest(field, `file extension ${rawExt.toLowerCase()} is not supported`)
  }
  if (options.allowedExtensions && options.allowedExtensions.length > 0) {
    const lower = rawExt.toLowerCase()
    if (!options.allowedExtensions.some((ext) => ext.toLowerCase() === lower)) {
      throw invalidRequest(field, `file extension ${lower} is not supported`)
    }
  }
  const format = normalizeFormat(originalExt)
  const info = formatInfo(format)
  if (!info) throw invalidRequest(field, `unsupported file format: ${format}`)
  if (options.formats && options.formats.length > 0 && !options.formats.includes(format)) {
    throw invalidRequest(field, `file format ${format} is not accepted for ${field}`)
  }
  if (options.fileKind && info.kind !== options.fileKind) {
    throw invalidRequest(field, `file kind ${info.kind} is not accepted for ${field}`)
  }
  if (format === 'gltf' || format === 'obj') {
    // text formats are checked below through the header signature
  } else if (info.kind === 'image' && !['jpeg', 'png', 'webp', 'bmp', 'tiff'].includes(format)) {
    throw invalidRequest(field, `unsupported image format: ${format}`)
  }
  return { rawExt, format, info }
}

export function probeLocalFile(
  inputPath: string,
  workspaceDir: string,
  options: ProbeOptions = {},
): LocalFileInfo {
  const field = options.field ?? 'file'
  const { workspaceReal, real, stat } = resolveProbedFile(inputPath, workspaceDir, field)
  const { rawExt, format, info } = validateProbedFormat(real, options, field)
  const maxBytes =
    options.maxBytes ??
    (info.kind === 'image'
      ? MANIFEST.nonTask.files.productLimits.imageMaxBytes
      : MANIFEST.nonTask.files.productLimits.modelMaxBytes)
  if (stat.size > maxBytes) {
    throw invalidRequest(field, `file exceeds the ${maxBytes} byte limit`)
  }
  const header = Buffer.alloc(Math.min(64, stat.size))
  const fd = fs.openSync(real, 'r')
  try {
    fs.readSync(fd, header, 0, header.length, 0)
  } finally {
    fs.closeSync(fd)
  }
  if (!signatureMatches(format, header, stat.size, real)) {
    throw invalidRequest(field, `file content does not match extension ${rawExt.toLowerCase()}`)
  }
  return {
    path: real,
    relativePath: path.relative(workspaceReal, real).split(path.sep).join('/'),
    format,
    kind: info.kind,
    size: stat.size,
  }
}

export interface ValidatedInput {
  field: string
  arrayIndex?: number
  input: TripoInput
  kind: TripoInput['kind']
  value: string
  localFile?: LocalFileInfo
  upstreamTaskTypes?: readonly string[]
  sessionTaskTypes?: readonly string[]
}

export interface ValidatedTripoRequest {
  capability: PublicCapabilityId
  model?: string
  params: Record<string, TripoJson>
  inputs: Record<string, ValidatedInput | ValidatedInput[]>
  outputDir: string
  outcome: {
    kind: 'files' | 'data' | 'files-and-data' | 'none'
    fileRoles: string[]
    dataFields: string[]
  }
}

function evalCondition(
  condition: Condition | undefined,
  model: string | undefined,
  params: Record<string, unknown>,
): boolean {
  if (!condition) return true
  if (condition.all) return condition.all.every((entry) => evalCondition(entry, model, params))
  if (condition.any) return condition.any.some((entry) => evalCondition(entry, model, params))
  if (condition.not) return !evalCondition(condition.not, model, params)
  if (condition.modelIn) return Boolean(model && condition.modelIn.includes(model))
  if (condition.param) {
    const raw = condition.param === 'model' ? model : params[condition.param]
    if (condition.present === true) return raw !== undefined
    if (condition.absent === true) return raw === undefined
    if (condition.eq !== undefined) return raw === condition.eq
    if (condition.neq !== undefined) return raw !== condition.neq
    if (condition.in) return Array.isArray(condition.in) && condition.in.includes(raw)
    if (condition.nonEmpty === true) {
      if (typeof raw === 'string') return raw.trim().length > 0
      if (Array.isArray(raw)) return raw.length > 0
      return false
    }
    return raw !== undefined
  }
  return false
}

function rejectRule(rule: RuleSpec): never {
  const reject = rule.reject ?? {}
  const code = reject.code && isTripoErrorCode(reject.code) ? reject.code : 'tripo_invalid_request'
  throw new TripoModuleError({
    code,
    message: reject.message || `invalid request for rule ${rule.id ?? 'unknown'}`,
    details: {
      field: reject.field ?? 'request',
      ruleId: rule.id ?? null,
    },
  })
}

function validateNumber(value: unknown, field: string, spec: FieldSpec): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalidRequest(field, `${field} must be a finite number`)
  }
  if (spec.type === 'integer' && !Number.isInteger(value)) {
    throw invalidRequest(field, `${field} must be an integer`)
  }
  if (spec.min !== undefined && value < spec.min) {
    throw invalidRequest(field, `${field} must be >= ${spec.min}`)
  }
  if (spec.max !== undefined && value > spec.max) {
    throw invalidRequest(field, `${field} must be <= ${spec.max}`)
  }
  if (spec.exclusiveMin !== undefined && value <= spec.exclusiveMin) {
    throw invalidRequest(field, `${field} must be > ${spec.exclusiveMin}`)
  }
}

function validateStringFieldValue(value: unknown, field: string, spec: FieldSpec): TripoJson {
  if (typeof value !== 'string') throw invalidRequest(field, `${field} must be a string`)
  if (spec.minLength !== undefined && value.length < spec.minLength) {
    throw invalidRequest(field, `${field} must have at least ${spec.minLength} characters`)
  }
  if (spec.maxLength !== undefined && value.length > spec.maxLength) {
    throw invalidRequest(field, `${field} must have at most ${spec.maxLength} characters`)
  }
  return value
}

function validateEnumFieldValue(value: unknown, field: string, spec: FieldSpec): TripoJson {
  if (typeof value !== 'string' || !Array.isArray(spec.values) || !spec.values.includes(value)) {
    throw invalidRequest(field, `${field} must be one of ${(spec.values ?? []).join(', ')}`)
  }
  return value
}

function validateFieldArrayBounds(value: unknown[], field: string, spec: FieldSpec): void {
  if (spec.minItems !== undefined && value.length < spec.minItems) {
    throw invalidRequest(field, `${field} must have at least ${spec.minItems} items`)
  }
  if (spec.maxItems !== undefined && value.length > spec.maxItems) {
    throw invalidRequest(field, `${field} must have at most ${spec.maxItems} items`)
  }
}

function validateStringArrayField(value: unknown, field: string, spec: FieldSpec): TripoJson {
  if (!Array.isArray(value)) throw invalidRequest(field, `${field} must be an array`)
  validateFieldArrayBounds(value, field, spec)
  const out: string[] = []
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== 'string') {
      throw invalidRequest(field, `${field}[${index}] must be a string`)
    }
    const itemSpec = spec.items ?? {}
    if (itemSpec.minLength !== undefined && entry.length < itemSpec.minLength) {
      throw invalidRequest(field, `${field}[${index}] is too short`)
    }
    if (itemSpec.maxLength !== undefined && entry.length > itemSpec.maxLength) {
      throw invalidRequest(field, `${field}[${index}] is too long`)
    }
    out.push(entry)
  }
  return out
}

function validateNumberArrayField(value: unknown, field: string, spec: FieldSpec): TripoJson {
  if (!Array.isArray(value)) throw invalidRequest(field, `${field} must be an array`)
  validateFieldArrayBounds(value, field, spec)
  return value.map((entry, index) => {
    if (typeof entry !== 'number' || !Number.isFinite(entry)) {
      throw invalidRequest(field, `${field}[${index}] must be a finite number`)
    }
    return entry
  })
}

function validateObjectArrayEntry(
  entry: unknown,
  index: number,
  field: string,
  properties: Record<string, FieldSpec>,
  allowedProps: Set<string>,
  uniqueBy: string | undefined,
  seen: Set<string>,
): TripoJson {
  if (!isRecord(entry)) throw invalidRequest(field, `${field}[${index}] must be an object`)
  for (const key of Object.keys(entry)) {
    if (allowedProps.size > 0 && !allowedProps.has(key)) {
      throw invalidRequest(`${field}[${index}].${key}`, `unknown field ${key}`)
    }
  }
  const out: { [key: string]: TripoJson } = {}
  for (const [key, propSpec] of Object.entries(properties)) {
    const raw = entry[key]
    if (raw === undefined) {
      if (propSpec.required) {
        throw invalidRequest(`${field}[${index}].${key}`, `missing required field ${key}`)
      }
      continue
    }
    out[key] = validateFieldValue(raw, `${field}[${index}].${key}`, propSpec)
  }
  if (uniqueBy) {
    const uniqueValue = out[uniqueBy]
    if (typeof uniqueValue === 'string') {
      if (seen.has(uniqueValue)) {
        throw invalidRequest(field, `${field} contains duplicate ${uniqueBy}: ${uniqueValue}`)
      }
      seen.add(uniqueValue)
    }
  }
  return out
}

function validateObjectArrayField(value: unknown, field: string, spec: FieldSpec): TripoJson {
  if (!Array.isArray(value)) throw invalidRequest(field, `${field} must be an array`)
  validateFieldArrayBounds(value, field, spec)
  const properties = spec.properties ?? spec.items?.properties ?? {}
  const allowedProps = new Set(Object.keys(properties))
  const uniqueBy = spec.uniqueBy
  const seen = new Set<string>()
  return value.map((entry, index) =>
    validateObjectArrayEntry(entry, index, field, properties, allowedProps, uniqueBy, seen),
  )
}

function validateFieldValue(value: unknown, field: string, spec: FieldSpec): TripoJson {
  switch (spec.type) {
    case 'boolean':
      if (typeof value !== 'boolean') throw invalidRequest(field, `${field} must be a boolean`)
      return value
    case 'string':
      return validateStringFieldValue(value, field, spec)
    case 'enum':
      return validateEnumFieldValue(value, field, spec)
    case 'integer':
    case 'number':
      validateNumber(value, field, spec)
      return value as number
    case 'string[]':
      return validateStringArrayField(value, field, spec)
    case 'number[]':
      return validateNumberArrayField(value, field, spec)
    case 'object': {
      if (!isRecord(value)) throw invalidRequest(field, `${field} must be an object`)
      return cloneJsonStrict(value, field, new WeakSet<object>())
    }
    case 'object[]':
      return validateObjectArrayField(value, field, spec)
    default:
      return cloneJson(value as TripoJson)
  }
}

function validateImageSize(value: string, field: string, spec: JsonObject): void {
  const sizeSpec = isRecord(spec.size) ? spec.size : {}
  const keywords = Array.isArray(sizeSpec.keywords) ? (sizeSpec.keywords as unknown[]) : []
  const fixed = Array.isArray(sizeSpec.fixedSizes) ? (sizeSpec.fixedSizes as unknown[]) : []
  const presets = Array.isArray(sizeSpec.presets) ? (sizeSpec.presets as unknown[]) : []
  const defaultValue = typeof sizeSpec.default === 'string' ? sizeSpec.default : undefined
  const custom = sizeSpec.custom
  if (
    keywords.includes(value) ||
    fixed.includes(value) ||
    presets.includes(value) ||
    value === defaultValue
  ) {
    return
  }
  const match = /^(\d+)x(\d+)$/.exec(value)
  if (!match) throw invalidRequest(field, `${field} is not a supported size value`)
  if (custom === false)
    throw invalidRequest(field, `${field} only accepts fixed sizes/keywords for this model`)
  const width = Number(match[1])
  const height = Number(match[2])
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw invalidRequest(field, `${field} must use positive integer WxH pixels`)
  }
  if (isRecord(custom)) {
    if (typeof custom.maxEdge === 'number' && (width > custom.maxEdge || height > custom.maxEdge)) {
      throw invalidRequest(field, `${field} exceeds max edge ${custom.maxEdge}`)
    }
    if (
      typeof custom.multipleOf === 'number' &&
      (width % custom.multipleOf !== 0 || height % custom.multipleOf !== 0)
    ) {
      throw invalidRequest(field, `${field} edges must be multiples of ${custom.multipleOf}`)
    }
    const longEdge = Math.max(width, height)
    const shortEdge = Math.min(width, height)
    if (
      typeof custom.maxLongShortRatio === 'number' &&
      longEdge / shortEdge > custom.maxLongShortRatio
    ) {
      throw invalidRequest(field, `${field} aspect ratio exceeds ${custom.maxLongShortRatio}:1`)
    }
    const pixels = width * height
    if (typeof custom.pixelMin === 'number' && pixels < custom.pixelMin) {
      throw invalidRequest(field, `${field} has fewer than ${custom.pixelMin} pixels`)
    }
    if (typeof custom.pixelMax === 'number' && pixels > custom.pixelMax) {
      throw invalidRequest(field, `${field} has more than ${custom.pixelMax} pixels`)
    }
    const ratio = width / height
    if (typeof custom.aspectMin === 'number' && ratio < custom.aspectMin) {
      throw invalidRequest(field, `${field} aspect ratio is below the model minimum`)
    }
    if (typeof custom.aspectMax === 'number' && ratio > custom.aspectMax) {
      throw invalidRequest(field, `${field} aspect ratio is above the model maximum`)
    }
  }
}

function validateTexturePromptImageRef(
  value: unknown,
  field: string,
  fail: (message: string) => never,
): void {
  if (!isRecord(value)) fail(`${field} must be an object with url or file_token`)
  const keys = Object.keys(value)
  if (keys.length !== 1) fail(`${field} must contain exactly one of url or file_token`)
  const key = keys[0]
  if (key === 'url') {
    if (typeof value.url !== 'string' || !isPublicHttpUrl(value.url)) {
      fail(`${field}.url must be a public http(s) URL`)
    }
    return
  }
  if (key === 'file_token') {
    if (!isFileToken(value.file_token)) fail(`${field}.file_token is not a valid file_token`)
    return
  }
  fail(`${field} must contain exactly one of url or file_token`)
}

function validateTexturePromptImageView(
  value: unknown,
  field: string,
  fail: (message: string) => never,
): void {
  if (typeof value === 'string') {
    if (!isPublicHttpUrl(value) && !isFileToken(value)) {
      fail(`${field} must be a public http(s) URL or valid file_token`)
    }
    return
  }
  if (!isRecord(value)) fail(`${field} must be an image reference`)
  const keys = Object.keys(value)
  if (keys.length !== 1) fail(`${field} must contain exactly one image reference`)
  const key = keys[0]
  if (key === 'url' || key === 'file_token') {
    validateTexturePromptImageRef(value, field, fail)
    return
  }
  if (key === 'object') {
    const object = value.object
    if (!isRecord(object)) fail(`${field}.object must be an object`)
    const objectKeys = Object.keys(object)
    if (objectKeys.length !== 2 || !objectKeys.includes('bucket') || !objectKeys.includes('key')) {
      fail(`${field}.object must contain exactly bucket and key`)
    }
    if (
      typeof object.bucket !== 'string' ||
      object.bucket.trim().length === 0 ||
      typeof object.key !== 'string' ||
      object.key.trim().length === 0
    ) {
      fail(`${field}.object requires non-empty bucket and key strings`)
    }
    return
  }
  fail(`${field} must be a URL, file_token, {url}, {file_token} or {object}`)
}

function validateTexturePromptImages(value: unknown, fail: (message: string) => never): void {
  if (!Array.isArray(value) || value.length === 0) {
    fail('texture_prompt.images must be a non-empty array')
  }
  const items = value as unknown[]
  const allViewKey = items.every((entry) => isRecord(entry))
  const allPositional = items.every((entry) => entry === null || typeof entry === 'string')
  if (!allViewKey && !allPositional) {
    fail('texture_prompt.images must not mix view-key and positional forms')
  }
  if (allViewKey) {
    if (items.length < 2) {
      fail('texture_prompt.images must provide at least 2 views')
    }
    const allowedViews = new Set(['front', 'left', 'back', 'right'])
    const seenViews = new Set<string>()
    for (const [index, entry] of items.entries()) {
      const record = entry as Record<string, unknown>
      const keys = Object.keys(record)
      if (keys.length !== 1 || !allowedViews.has(keys[0])) {
        fail(
          'texture_prompt.images view-key entries must each contain exactly one of front, left, back, right',
        )
      }
      const view = keys[0]
      if (seenViews.has(view)) {
        fail(`texture_prompt.images contains duplicate ${view} view`)
      }
      seenViews.add(view)
      validateTexturePromptImageView(record[view], `texture_prompt.images[${index}].${view}`, fail)
    }
    if (!seenViews.has('front')) {
      fail('texture_prompt.images view-key form requires a front view')
    }
    if (seenViews.size < 2) {
      fail('texture_prompt.images must provide at least 2 views')
    }
    return
  }
  if (items.length !== 4) {
    fail('texture_prompt.images positional form must contain exactly 4 items')
  }
  let presentViews = 0
  for (const [index, entry] of items.entries()) {
    if (entry === null || entry === '') continue
    const field = `texture_prompt.images[${index}]`
    if (typeof entry !== 'string') fail(`${field} must be a string, null or empty string`)
    if (!isPublicHttpUrl(entry) && !isFileToken(entry)) {
      fail(`${field} must be a public http(s) URL or valid file_token`)
    }
    presentViews += 1
  }
  if (items[0] === null || items[0] === '') {
    fail('texture_prompt.images positional form requires a front view')
  }
  if (presentViews < 2) {
    fail('texture_prompt.images must provide at least 2 views')
  }
}

function validateTexturePromptShape(
  raw: Record<string, unknown>,
  field: string,
  fail: (message: string) => never,
): void {
  const allowed = new Set(['text', 'image', 'images', 'style_image'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) fail(`${field} contains unknown field ${key}`)
  }
  if (raw.text !== undefined) {
    if (typeof raw.text !== 'string' || raw.text.trim().length === 0) {
      fail(`${field}.text must be a non-empty string`)
    }
  }
  if (raw.image !== undefined) {
    validateTexturePromptImageRef(raw.image, `${field}.image`, fail)
  }
  if (raw.images !== undefined) {
    validateTexturePromptImages(raw.images, fail)
  }
  if (raw.style_image !== undefined) {
    validateTexturePromptImageRef(raw.style_image, `${field}.style_image`, fail)
  }
}

function ruleFail(field: string, rule: RuleSpec): (message: string) => never {
  return (message: string): never => {
    throw new TripoModuleError({
      code: 'tripo_invalid_request',
      message,
      details: { field, ruleId: rule.id ?? null },
    })
  }
}

function validateMutuallyExclusiveObjectRule(
  validator: JsonObject,
  params: Record<string, unknown>,
  rule: RuleSpec,
): void {
  const field = String(validator.field ?? '')
  const raw = params[field]
  if (raw === undefined) return
  const fail = ruleFail(field, rule)
  if (!isRecord(raw)) fail(`${field} must be an object`)
  const keys = Array.isArray(validator.keys) ? (validator.keys as string[]) : []
  const present = keys.filter((key) => (raw as JsonObject)[key] !== undefined)
  if (present.length !== 1) fail(`${field} requires exactly one of ${keys.join(', ')}`)
  if (
    validator.styleImageOnlyWith !== undefined &&
    (raw as JsonObject).style_image !== undefined &&
    present[0] !== validator.styleImageOnlyWith
  ) {
    fail('style_image is only allowed with text mode')
  }
  const allowExtra = Array.isArray(validator.allowExtra)
    ? (validator.allowExtra as unknown[]).filter((key): key is string => typeof key === 'string')
    : []
  for (const key of Object.keys(raw as JsonObject)) {
    if (!keys.includes(key) && !allowExtra.includes(key)) {
      fail(`${field} contains unknown field ${key}`)
    }
  }
  if (field === 'texture_prompt') {
    validateTexturePromptShape(raw as Record<string, unknown>, field, fail)
  }
}

function validateConstrainedParam(
  constrain: NonNullable<RuleSpec['constrain']>,
  params: Record<string, unknown>,
  rule: RuleSpec,
): void {
  const raw = params[constrain.field]
  if (raw === undefined) return
  const fail = ruleFail(constrain.field, rule)
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    fail(`${constrain.field} must be a finite number`)
  }
  if (constrain.min !== undefined && (raw as number) < constrain.min) {
    fail(`${constrain.field} must be >= ${constrain.min} for this request`)
  }
  if (constrain.max !== undefined && (raw as number) > constrain.max) {
    fail(`${constrain.field} must be <= ${constrain.max} for this request`)
  }
  if (constrain.exclusiveMin !== undefined && (raw as number) <= constrain.exclusiveMin) {
    fail(`${constrain.field} must be > ${constrain.exclusiveMin}`)
  }
  if (constrain.values && !constrain.values.includes(String(raw))) {
    fail(`${constrain.field} must be one of ${constrain.values.join(', ')}`)
  }
}

function applyRules(
  cap: CapabilitySpec,
  model: string | undefined,
  params: Record<string, unknown>,
): void {
  for (const rule of cap.validation.rules) {
    if (rule.type === 'imageSize') {
      if (!evalCondition(rule.when, model, params)) continue
      if (params.size !== undefined) {
        const value = params.size
        if (typeof value !== 'string') throw invalidRequest('size', 'size must be a string')
        validateImageSize(value, 'size', (rule.spec ?? {}) as JsonObject)
      }
      continue
    }
    if (rule.validator) {
      if (!evalCondition(rule.when, model, params)) continue
      if (rule.validator.type === 'objectMutuallyExclusiveOneOf') {
        validateMutuallyExclusiveObjectRule(rule.validator, params, rule)
      }
      continue
    }
    if (rule.requireBoth) {
      if (!evalCondition(rule.when, model, params)) continue
      const missing = rule.requireBoth.find((field) => params[field] === undefined)
      if (missing) rejectRule(rule)
      continue
    }
    if (!evalCondition(rule.when, model, params)) continue
    if (rule.reject) rejectRule(rule)
    if (rule.constrain) validateConstrainedParam(rule.constrain, params, rule)
  }
}

function validateUrlInputFormat(
  label: string,
  value: string,
  policy: InputPolicySpec,
  params: Record<string, unknown>,
): void {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return
  }
  const rawExt = path.posix.extname(url.pathname).replace(/^\./, '')
  if (!rawExt) return
  const extWithDot = '.' + rawExt.toLowerCase()
  if (policy.lowercaseExtensionOnly && rawExt !== rawExt.toLowerCase()) {
    throw invalidRequest(label, 'file extension must be lowercase')
  }
  if (policy.rejectExtensions?.some((ext) => ext.toLowerCase() === extWithDot)) {
    throw invalidRequest(label, `file extension ${extWithDot} is not supported`)
  }
  if (
    policy.allowedExtensions &&
    policy.allowedExtensions.length > 0 &&
    !policy.allowedExtensions.some((ext) => ext.toLowerCase() === extWithDot)
  ) {
    throw invalidRequest(label, `file extension ${extWithDot} is not supported`)
  }
  const segType = typeof params.seg_type === 'string' ? params.seg_type : undefined
  const formats = (segType && policy.formatsBySegType?.[segType]) || policy.formats || undefined
  if (formats && formats.length > 0) {
    const normalized = normalizeFormat(rawExt)
    if (!formats.includes(normalized)) {
      throw invalidRequest(
        label,
        `input format ${normalized} is not accepted for ${segType ? `seg_type=${segType}` : label}`,
      )
    }
  }
}

function validateFileInputItem(
  field: string,
  label: string,
  raw: Record<string, unknown>,
  policy: InputPolicySpec,
  workspaceDir: string,
  params: Record<string, unknown>,
  arrayIndex: number | undefined,
): ValidatedInput {
  const filePath = raw.path
  if (typeof filePath !== 'string') {
    throw invalidRequest(label, `${label}.path must be a string`)
  }
  const segType = typeof params.seg_type === 'string' ? params.seg_type : undefined
  const formats = (segType && policy.formatsBySegType?.[segType]) || policy.formats || undefined
  const maxBytes = (segType && policy.maxBytesBySegType?.[segType]) || policy.maxBytes || undefined
  const localFile = probeLocalFile(filePath, workspaceDir, {
    field: label,
    formats,
    maxBytes,
    fileKind: policy.fileKind,
    allowedExtensions: policy.allowedExtensions,
    lowercaseExtensionOnly: policy.lowercaseExtensionOnly,
    rejectExtensions: policy.rejectExtensions,
  })
  return {
    field,
    arrayIndex,
    input: { kind: 'file', path: filePath },
    kind: 'file',
    value: localFile.path,
    localFile,
    upstreamTaskTypes: policy.taskIdUpstreamTypes,
  }
}

function validateStringInputValue(
  label: string,
  field: string,
  kind: string,
  value: string,
  policy: InputPolicySpec,
  params: Record<string, unknown>,
): void {
  switch (kind) {
    case 'text': {
      if (policy.minLength !== undefined && value.length < policy.minLength) {
        throw invalidRequest(label, `${label} must have at least ${policy.minLength} characters`)
      }
      if (policy.maxLength !== undefined && value.length > policy.maxLength) {
        throw invalidRequest(label, `${label} must have at most ${policy.maxLength} characters`)
      }
      if (value.trim().length === 0) throw invalidRequest(label, `${label} must not be empty`)
      return
    }
    case 'url': {
      if (!isPublicHttpUrl(value)) {
        throw invalidRequest(label, `${label} must be a public http(s) URL`)
      }
      validateUrlInputFormat(label, value, policy, params)
      return
    }
    case 'file_token': {
      if (!isFileToken(value)) throw invalidRequest(label, `${label} is not a valid file_token`)
      return
    }
    case 'task_id': {
      if (policy.taskIdAllowed === false) {
        throw invalidRequest(label, `task_id is not accepted for ${field}`)
      }
      if (!isUuid(value)) throw invalidRequest(label, `${label} is not a valid task_id`)
      return
    }
    case 'session_id': {
      if (!isUuid(value)) throw invalidRequest(label, `${label} is not a valid session_id`)
      return
    }
    default:
      return
  }
}

function validateInputItem(
  field: string,
  raw: unknown,
  policy: InputPolicySpec,
  workspaceDir: string,
  params: Record<string, unknown>,
  arrayIndex?: number,
): ValidatedInput {
  const label = arrayIndex === undefined ? field : `${field}[${arrayIndex}]`
  if (!isRecord(raw)) throw invalidRequest(label, `${label} must be an input object`)
  const kind = raw.kind
  const allowedKinds = new Set(['text', 'url', 'file', 'file_token', 'task_id', 'session_id'])
  if (typeof kind !== 'string' || !allowedKinds.has(kind)) {
    throw invalidRequest(label, `${label}.kind is not a supported input kind`)
  }
  if (!policy.accepts.includes(kind)) {
    throw invalidRequest(label, `input kind ${kind} is not accepted for ${field}`)
  }
  if (kind === 'file') {
    return validateFileInputItem(field, label, raw, policy, workspaceDir, params, arrayIndex)
  }
  const value = raw.value
  if (typeof value !== 'string') throw invalidRequest(label, `${label}.value must be a string`)
  validateStringInputValue(label, field, kind, value, policy, params)
  return {
    field,
    arrayIndex,
    input: { kind, value } as TripoInput,
    kind: kind as TripoInput['kind'],
    value,
    upstreamTaskTypes: policy.taskIdUpstreamTypes,
    sessionTaskTypes: policy.sessionTaskTypes,
  }
}

function resolveOutputBaseDir(workspaceReal: string, outputDir?: string): string {
  let base = workspaceReal
  if (outputDir !== undefined) {
    if (typeof outputDir !== 'string' || outputDir.trim().length === 0) {
      throw invalidRequest('outputDir', 'outputDir must be a non-empty string')
    }
    base = path.isAbsolute(outputDir)
      ? path.resolve(outputDir)
      : path.resolve(workspaceReal, outputDir)
  }
  let existing = base
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing)
    if (parent === existing) break
    existing = parent
  }
  let stat: fs.Stats
  try {
    stat = fs.statSync(existing)
  } catch {
    throw invalidRequest('outputDir', 'outputDir is not accessible')
  }
  if (!stat.isDirectory()) throw invalidRequest('outputDir', 'outputDir parent is not a directory')
  try {
    fs.accessSync(existing, fs.constants.W_OK)
  } catch {
    throw invalidRequest('outputDir', 'outputDir is not writable')
  }
  return base
}

export function requireWorkspace(context: TripoCallContext): string {
  if (
    !isRecord(context) ||
    typeof context.workspaceDir !== 'string' ||
    !context.workspaceDir.trim()
  ) {
    throw invalidRequest('context.workspaceDir', 'context.workspaceDir is required')
  }
  let real: string
  try {
    real = fs.realpathSync(context.workspaceDir)
  } catch {
    throw invalidRequest('context.workspaceDir', 'context.workspaceDir does not exist')
  }
  if (!fs.statSync(real).isDirectory()) {
    throw invalidRequest('context.workspaceDir', 'context.workspaceDir must be a directory')
  }
  return real
}

function resolveValidatedModel(cap: CapabilitySpec, request: TripoRequest): string | undefined {
  if (request.model !== undefined && typeof request.model !== 'string') {
    throw invalidRequest('model', 'model must be a string')
  }
  if (cap.modelAllowed === false) {
    if (request.model !== undefined) {
      throw invalidRequest('model', 'model is not accepted for this capability')
    }
    return undefined
  }
  if (cap.models.length === 0) return undefined
  if (request.model === undefined) {
    if (cap.modelRequired === true) throw invalidRequest('model', 'model is required')
    return cap.defaultModel
  }
  const modelSpec = MODELS.get(request.model)
  if (!modelSpec || !modelSpec.selectable) {
    const retired = modelSpec?.params?.retired === true || modelSpec?.params?.retiring === true
    throw unsupportedModel(
      'model',
      retired ? `model ${request.model} is retired/retiring` : `unknown model: ${request.model}`,
      { model: request.model, reason: retired ? 'retired' : 'unknown' },
    )
  }
  if (!cap.models.includes(request.model)) {
    throw unsupportedModel('model', `model ${request.model} is not supported for ${cap.id}`, {
      model: request.model,
      allowed: [...cap.models],
    })
  }
  return request.model
}

function validateArrayInputField(
  field: string,
  raw: unknown[],
  policy: InputPolicySpec,
  model: string | undefined,
  workspaceReal: string,
  rawParams: Record<string, unknown>,
): ValidatedInput[] {
  if (policy.array !== true) {
    throw invalidRequest(field, `array input is not allowed for ${field}`)
  }
  const singleTaskIdArray =
    policy.taskIdSingleOnly === true &&
    raw.length === 1 &&
    isRecord(raw[0]) &&
    raw[0].kind === 'task_id'
  if (!singleTaskIdArray) {
    const maxItems =
      (model !== undefined ? policy.maxItemsByModel?.[model] : undefined) ??
      policy.maxItems ??
      undefined
    const minItems = policy.minItems ?? 1
    if (raw.length < minItems) {
      throw invalidRequest(field, `${field} must have at least ${minItems} items`)
    }
    if (maxItems !== undefined && raw.length > maxItems) {
      throw invalidRequest(field, `${field} must have at most ${maxItems} items`)
    }
  }
  const items = raw.map((entry, index) =>
    validateInputItem(field, entry, policy, workspaceReal, rawParams, index),
  )
  const hasTaskId = items.some((item) => item.kind === 'task_id')
  if (hasTaskId) {
    if (policy.taskIdSingleOnly === true && items.length !== 1) {
      throw invalidRequest(field, 'task_id input must be the only item in the array')
    }
    if (policy.taskIdCannotMix === true && items.some((item) => item.kind !== 'task_id')) {
      throw invalidRequest(field, 'task_id cannot be mixed with image inputs')
    }
  }
  return items
}

function validateRequestInputs(
  cap: CapabilitySpec,
  rawInputs: Record<string, unknown>,
  model: string | undefined,
  workspaceReal: string,
  rawParams: Record<string, unknown>,
): Record<string, ValidatedInput | ValidatedInput[]> {
  for (const key of Object.keys(rawInputs)) {
    if (!Object.prototype.hasOwnProperty.call(cap.inputPolicy, key)) {
      throw invalidRequest(key, `unknown input field: ${key}`)
    }
  }
  const validatedInputs: Record<string, ValidatedInput | ValidatedInput[]> = {}
  for (const [field, policy] of Object.entries(cap.inputPolicy)) {
    const raw = rawInputs[field]
    if (raw === undefined) {
      if (policy.required === true) {
        throw invalidRequest(field, `missing required input: ${field}`)
      }
      continue
    }
    if (Array.isArray(raw)) {
      validatedInputs[field] = validateArrayInputField(
        field,
        raw,
        policy,
        model,
        workspaceReal,
        rawParams,
      )
    } else {
      if (policy.array === true) {
        throw invalidRequest(field, `${field} must be an array`)
      }
      validatedInputs[field] = validateInputItem(field, raw, policy, workspaceReal, rawParams)
    }
  }
  return validatedInputs
}

function validateRequestParams(
  cap: CapabilitySpec,
  request: TripoRequest,
  model: string | undefined,
): Record<string, TripoJson> {
  if (request.params !== undefined && !isRecord(request.params)) {
    throw invalidRequest('params', 'params must be an object')
  }
  const rawParamObject = (request.params ?? {}) as Record<string, unknown>
  for (const key of Object.keys(rawParamObject)) {
    if (Object.prototype.hasOwnProperty.call(cap.inputPolicy, key)) {
      throw invalidRequest(key, `source field ${key} must be passed in inputs`)
    }
    if (!Object.prototype.hasOwnProperty.call(cap.validation.fields, key)) {
      throw invalidRequest(key, `unknown parameter: ${key}`)
    }
  }
  const validatedParams: Record<string, TripoJson> = {}
  for (const [field, spec] of Object.entries(cap.validation.fields)) {
    const raw = rawParamObject[field]
    if (raw === undefined) {
      if (spec.required === true) {
        throw invalidRequest(field, `missing required parameter: ${field}`)
      }
      continue
    }
    if (spec.models && spec.models.length > 0 && (!model || !spec.models.includes(model))) {
      throw invalidRequest(field, `${field} is not supported for model ${model ?? 'default'}`)
    }
    validatedParams[field] = validateFieldValue(raw, field, spec)
  }
  return validatedParams
}

export function validateTripoRequest(
  request: TripoRequest,
  context: TripoCallContext,
): ValidatedTripoRequest {
  if (!isRecord(request)) throw invalidRequest('request', 'request must be an object')
  const capabilityId = request.capability
  if (typeof capabilityId !== 'string' || !CAPABILITIES.has(capabilityId)) {
    throw unsupportedCapability('capability', `unsupported capability: ${String(capabilityId)}`, {
      capability: typeof capabilityId === 'string' ? capabilityId : null,
    })
  }
  const cap = CAPABILITIES.get(capabilityId) as CapabilitySpec
  const workspaceReal = requireWorkspace(context)
  const model = resolveValidatedModel(cap, request)
  if (request.inputs !== undefined && !isRecord(request.inputs)) {
    throw invalidRequest('inputs', 'inputs must be an object')
  }
  const rawInputs = (request.inputs ?? {}) as Record<string, unknown>
  const rawParams: Record<string, unknown> = isRecord(request.params) ? request.params : {}
  const validatedInputs = validateRequestInputs(cap, rawInputs, model, workspaceReal, rawParams)
  const validatedParams = validateRequestParams(cap, request, model)
  // Rules see both request sources under their shared field namespace:
  // inputPolicy fields (input/inputs/prompt/ref_image...) and params.
  const ruleContext: Record<string, unknown> = { ...rawInputs, ...validatedParams }
  applyRules(cap, model, ruleContext)
  const outputDir = resolveOutputBaseDir(workspaceReal, request.outputDir)
  return {
    capability: capabilityId as PublicCapabilityId,
    model,
    params: validatedParams,
    inputs: validatedInputs,
    outputDir,
    outcome: {
      kind: cap.outcome.kind,
      fileRoles: cap.outcome.files.map((entry) => entry.role),
      dataFields: cap.outcome.data.map((entry) => entry.field),
    },
  }
}

function summarizeInput(input: ValidatedInput, label: string): string {
  switch (input.kind) {
    case 'text':
      return `text(${input.value.length} chars)`
    case 'url': {
      try {
        return `url(${new URL(input.value).host})`
      } catch {
        return 'url'
      }
    }
    case 'file':
      return `file(${input.localFile?.format ?? 'unknown'}, ${input.localFile?.size ?? 0} bytes)`
    case 'file_token':
      return `file_token(${label})`
    case 'task_id':
      return `task_id(${input.value})`
    case 'session_id':
      return `session_id(${input.value})`
    default:
      return input.kind
  }
}

export function prepareRequest(
  request: TripoRequest,
  context: TripoCallContext,
): TripoPreparedView {
  const validated = validateTripoRequest(request, context)
  const cap = CAPABILITIES.get(validated.capability) as CapabilitySpec
  const summaries: TripoPreparedView['inputs'] = []
  for (const [field, value] of Object.entries(validated.inputs)) {
    if (Array.isArray(value)) {
      for (const [index, input] of value.entries()) {
        summaries.push({
          field: `${field}[${index}]`,
          kind: input.kind,
          summary: summarizeInput(input, `${field}[${index}]`),
        })
      }
    } else {
      summaries.push({
        field,
        kind: value.kind,
        summary: summarizeInput(value, field),
      })
    }
  }
  return {
    capability: validated.capability,
    ...(validated.model !== undefined ? { model: validated.model } : {}),
    params: cloneJson(validated.params as TripoJson) as Record<string, TripoJson>,
    inputs: summaries,
    outputs: {
      kind: cap.outcome.kind,
      fileRoles: [...validated.outcome.fileRoles],
      dataFields: [...validated.outcome.dataFields],
    },
    outputDir: validated.outputDir,
  }
}

function catalogOperations(): TripoCatalogOperation[] {
  return OPERATIONS.map((op) => ({
    id: op.id,
    group: op.group,
    method: op.method as 'GET' | 'POST',
    path: op.path,
    entry: op.entry,
    ...(op.taskCapability ? { taskCapability: op.taskCapability as TripoCapabilityId } : {}),
    sourceUrls: [...op.sourceUrls],
    retryClass: op.retryClass as TripoCatalogOperation['retryClass'],
  }))
}

function catalogModels(): TripoCatalogModel[] {
  return MANIFEST.models.map((model) => ({
    id: model.id,
    selectable: model.selectable,
    params: cloneJson(model.params as TripoJson),
    billing: model.billing,
    sourceUrls: [...model.sourceUrls],
  }))
}

function catalogCapabilities(): TripoCatalogCapability[] {
  return MANIFEST.capabilities.map((cap) => ({
    id: cap.id,
    inputPolicy: cloneJson(cap.inputPolicy as unknown as TripoJson),
    outcome: cloneJson(cap.outcome as unknown as TripoJson),
    validation: cloneJson(cap.validation as unknown as TripoJson),
    billing: cloneJson(cap.billing as unknown as TripoJson),
    sourceUrls: [...cap.sourceUrls],
  }))
}

export function buildCatalogView(query?: {
  group?: string
  capability?: string
  model?: string
}): TripoCatalogView {
  let operations = catalogOperations()
  let models = catalogModels()
  let capabilities = catalogCapabilities()
  if (query?.capability !== undefined) {
    const id = query.capability
    operations = operations.filter(
      (op) => op.taskCapability === id || op.id === id || op.entry === id,
    )
    capabilities = capabilities.filter((cap) => cap.id === id)
    const cap = MANIFEST.capabilities.find((entry) => entry.id === id)
    const allowed = new Set(cap?.models ?? [])
    models = models.filter((model) => allowed.has(model.id))
  }
  if (query?.group !== undefined) {
    const group = query.group
    operations = operations.filter((op) => op.group === group)
    capabilities = capabilities.filter((cap) => {
      const spec = MANIFEST.capabilities.find((entry) => entry.id === cap.id)
      return spec?.group === group
    })
  }
  if (query?.model !== undefined) {
    const modelId = query.model
    models = models.filter((model) => model.id === modelId)
    capabilities = capabilities.filter((cap) => {
      const spec = MANIFEST.capabilities.find((entry) => entry.id === cap.id)
      return (
        spec?.models.includes(modelId) ||
        (modelId === 'default' && spec?.models.includes('default'))
      )
    })
    const capIds = new Set(capabilities.map((cap) => cap.id))
    operations = operations.filter((op) => !op.taskCapability || capIds.has(op.taskCapability))
  }
  return {
    docsAsOf: TRIPO_DOCS_AS_OF,
    sourcePath: TRIPO_SOURCE_PATH,
    sourceSha256: TRIPO_SOURCE_SHA256,
    operations,
    models,
    capabilities,
  }
}

export function outputSelectorsFor(capabilityId: string): {
  files: readonly FileOutcomeSpec[]
  data: readonly DataOutcomeSpec[]
  kind: CapabilitySpec['outcome']['kind']
} {
  const cap = CAPABILITIES.get(capabilityId)
  if (!cap) throw unsupportedCapability('capability', `unsupported capability: ${capabilityId}`)
  return { files: cap.outcome.files, data: cap.outcome.data, kind: cap.outcome.kind }
}
