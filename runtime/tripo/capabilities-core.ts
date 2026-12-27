// Declarative validation and catalog projection driven by the generated
// manifest (contracts/source/tripo.json). No capability facts are duplicated
// here: model lists, input policies, rules and outcome selectors all come from
// TRIPO_MANIFEST.
import { TRIPO_MANIFEST } from './capabilities.generated.js'
import { invalidRequest, unsupportedCapability } from './errors.js'
import type { TripoJson } from './types.js'

export type JsonObject = Record<string, unknown>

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

export interface Condition {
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

export interface RejectSpec {
  code?: string
  field?: string
  message?: string
}

export interface ConstrainSpec {
  field: string
  min?: number
  max?: number
  exclusiveMin?: number
  values?: readonly string[]
}

export interface RuleSpec {
  id?: string
  type?: string
  when?: Condition
  reject?: RejectSpec
  constrain?: ConstrainSpec
  requireBoth?: readonly string[]
  validator?: JsonObject
  spec?: JsonObject
}

export const MANIFEST = TRIPO_MANIFEST as unknown as {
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

export const CAPABILITIES = new Map<string, CapabilitySpec>(
  MANIFEST.capabilities.map((cap) => [cap.id, cap]),
)
export const MODELS = new Map<string, ModelSpec>(MANIFEST.models.map((model) => [model.id, model]))
export const OPERATIONS = MANIFEST.operations

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const FILE_TOKEN = /^file_[A-Za-z0-9._-]{3,}$/

export function isRecord(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function cloneJson<T extends TripoJson>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value))
    return value.map((entry) => cloneJson(entry as TripoJson)) as unknown as T
  const out: { [key: string]: TripoJson } = {}
  for (const [key, entry] of Object.entries(value)) out[key] = cloneJson(entry as TripoJson)
  return out as unknown as T
}

export function cloneJsonStrict(value: unknown, field: string, seen: WeakSet<object>): TripoJson {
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

export function parseIPv4Host(host: string): number[] | null {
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

export function parseIPv6Host(host: string): number[] | null {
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

export function isNonPublicIPv4(octets: readonly number[]): boolean {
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

export function isNonPublicIPv6(groups: readonly number[]): boolean {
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
