/**
 * Safe migration receipt projection: only bounded, whitelisted facts from a
 * successful migrated scene domain reach the rendered receipt. Paths, secrets,
 * control characters and malformed values are dropped instead of echoed.
 */
import { migrationCategoryOf } from './migration-readiness.js'

const MAX_TEXT = 200
const MAX_ITEMS = 32
const MAX_KEYS = 32
const MAX_DEPTH = 4
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const TOKEN_PATTERN = /^[A-Za-z0-9_.:|-]+$/
const SECRET_PATTERN = /sk-[A-Za-z0-9_-]{8,}|secret|passwd|password|api[_-]?key|bearer|token/i
const RESOURCE_KINDS = new Set([
  'object',
  'mesh',
  'material',
  'modifier',
  'node_tree',
  'scene_setting',
])
const REF_KEYS = ['id', 'kind', 'revision', 'generation'] as const
const REF_FIELDS = new Set([
  'modifier',
  'removed_modifier',
  'baked_modifier',
  'base',
  'mesh',
  'object',
])
const SAFE_KEYS = new Set(
  (
    'effect type enabled supported count modifier removed_modifier baked_modifier stack created joined ' +
    'base mesh object sources materials name kind id revision generation space counts bounds empty ' +
    'vertices edges faces triangles boundary_edges loose_edges objects instances validated verb ' +
    'exclusive_scope result boolean sculpt repair decimate remesh multires displace actions ratio ' +
    'target_tris mode levels volume area nonmanifold_edges degenerate_faces before after digest coverage'
  ).split(' '),
)
const ENVELOPE_KEYS = new Set([
  'ok',
  'committed',
  'complete',
  'targets',
  'affected',
  'observations',
  'artifacts',
  'failure',
  'persistence',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function safeToken(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TEXT) return null
  if (hasControl(value)) return null
  if (!TOKEN_PATTERN.test(value)) return null
  if (/^[A-Za-z]:/.test(value)) return null
  if (SECRET_PATTERN.test(value)) return null
  return value
}

function safeCount(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    Math.abs(value) <= Number.MAX_SAFE_INTEGER
    ? value
    : null
}

function projectRef(value: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(value)) return null
  const keys = Object.keys(value)
  if (keys.length !== REF_KEYS.length || !REF_KEYS.every((key) => Object.hasOwn(value, key))) {
    return null
  }
  const id = value.id
  const kind = value.kind
  const revision = value.revision
  const generation = value.generation
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) return null
  if (typeof kind !== 'string' || !RESOURCE_KINDS.has(kind)) return null
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) return null
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0) {
    return null
  }
  return { id, kind, revision, generation }
}

function projectValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') return safeCount(value)
  if (typeof value === 'string') return safeToken(value)
  if (depth >= MAX_DEPTH) return null
  if (Array.isArray(value)) {
    const out: unknown[] = []
    for (const entry of value.slice(0, MAX_ITEMS)) {
      const projected = projectValue(entry, depth + 1)
      if (projected !== null && projected !== undefined) out.push(projected)
    }
    return out
  }
  if (!isPlainRecord(value)) return null
  const ref = projectRef(value)
  if (ref) return ref
  const out: Record<string, unknown> = {}
  let count = 0
  for (const [key, raw] of Object.entries(value)) {
    if (count >= MAX_KEYS) break
    if (!SAFE_KEYS.has(key) || ENVELOPE_KEYS.has(key)) continue
    if (REF_FIELDS.has(key)) {
      const projectedRef = projectRef(raw)
      if (projectedRef) {
        out[key] = projectedRef
        count += 1
      }
      continue
    }
    const projected = projectValue(raw, depth + 1)
    if (projected === null || projected === undefined) continue
    out[key] = projected
    count += 1
  }
  return count > 0 ? out : null
}

export function projectMigrationData(value: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(value)) return null
  if (
    value.ok === false &&
    value.op === 'modeling_loft_create' &&
    isPlainRecord(value.failure) &&
    value.failure.code === 'invalid_params' &&
    value.failure.recovery === 'rejected_before_write' &&
    value.failure.scene_changed === false &&
    isPlainRecord(value.domain)
  ) {
    const error = value.domain.section_error
    if (
      isPlainRecord(error) &&
      error.reason === 'duplicate_section' &&
      error.field === 'rings_mm' &&
      Array.isArray(error.indices) &&
      error.indices.length === 2
    ) {
      const [a, b] = error.indices
      if (Number.isSafeInteger(a) && a >= 0 && a < 511 && b === a + 1)
        return {
          section_error: { field: 'rings_mm', reason: 'duplicate_section', indices: [a, b] },
        }
    }
  }
  if (value.ok !== true) return null
  const op = value.op
  if (typeof op !== 'string' || migrationCategoryOf(op) === null) return null
  const domain = isPlainRecord(value.domain) ? value.domain : null
  if (!domain) return null
  const projected = projectValue(domain, 0)
  return isPlainRecord(projected) ? projected : null
}
