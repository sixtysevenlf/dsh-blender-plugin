/**
 * Safe GN receipt projection: only whitelisted handles and catalog facts from a
 * successful GN domain reach the rendered receipt. Paths, secrets, control
 * characters and malformed values are dropped instead of being echoed.
 */
const GN_OP_PREFIX = 'modeling_gn_'
const MAX_TEXT = 200
const MAX_ITEMS = 32
const GN_HANDLE_KEYS = new Set(
  (
    'handle handles node node_id node_handle nodes socket socket_id socket_handle sockets ' +
    'inputs outputs interface links link from to id identifier name label type kind direction ' +
    'socket_type index enabled multi_input linked shared tree tree_ref tree_id tree_name ' +
    'object_id modifier_ref target revision generation users controls value default min max ' +
    'props properties state bpy_identifier in_out minimum maximum default_value property choice'
  ).split(' '),
)
const GN_CATALOG_BOOLEAN_KEYS = [
  'available',
  'degraded',
  'truncated',
  'description_missing',
  'found',
] as const
const GN_CATALOG_COUNT_KEYS = [
  'schema_version',
  'candidates',
  'creatable',
  'missing_descriptions',
  'excluded',
  'total',
  'returned',
  'limit',
  'offset',
  'score',
] as const
const GN_CATALOG_STRING_KEYS = [
  'query',
  'reason',
  'blender_version',
  'version_identity',
  'id',
  'label',
  'description',
  'category',
  'name',
] as const
const GN_CATALOG_LIST_KEYS = ['keywords', 'matched_fields'] as const
const GN_SECRET_PATTERN = /sk-[A-Za-z0-9_-]{8,}|secret|passwd|password|api[_-]?key|bearer|token/i

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function safeGnString(value: unknown, max = MAX_TEXT): string | null {
  if (typeof value !== 'string' || value.length > max) return null
  if (hasControlCharacter(value)) return null
  if (value.includes('/') || value.includes('\\')) return null
  if (/^[A-Za-z]:/.test(value)) return null
  if (GN_SECRET_PATTERN.test(value)) return null
  return value
}

function safeGnToken(value: unknown, max = 80): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) return null
  if (!/^[A-Za-z0-9_.:|-]+$/.test(value)) return null
  if (/^[A-Za-z]:/.test(value)) return null
  if (GN_SECRET_PATTERN.test(value)) return null
  return value
}

function safeGnCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function projectGnHandleValue(value: unknown, depth: number, top: boolean): unknown {
  if (typeof value === 'string') {
    if (/^[A-Za-z0-9_.-]+:(?:input|output):[A-Za-z0-9_. -]+$/.test(value)) {
      return safeGnString(value)
    }
    return safeGnToken(value)
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER ? value : null
  }
  if (typeof value === 'boolean') return value
  if (depth > 4) return null
  if (Array.isArray(value)) {
    const out: unknown[] = []
    for (const entry of value.slice(0, 64)) {
      const projected = projectGnHandleValue(entry, depth + 1, false)
      if (projected !== null && projected !== undefined) out.push(projected)
    }
    return out.length > 0 ? out : null
  }
  if (!isPlainRecord(value)) return null
  const out: Record<string, unknown> = {}
  let count = 0
  for (const [key, raw] of Object.entries(value)) {
    if (count >= 32) break
    if (!safeGnToken(key)) continue
    if (!top && !GN_HANDLE_KEYS.has(key)) continue
    const projected = projectGnHandleValue(raw, depth + 1, false)
    if (projected === null || projected === undefined) continue
    out[key] = projected
    count += 1
  }
  return count > 0 ? out : null
}

function projectGnCatalog(value: unknown, depth = 0): Record<string, unknown> | null {
  if (!isPlainRecord(value) || depth > 3) return null
  const out: Record<string, unknown> = {}
  for (const key of GN_CATALOG_BOOLEAN_KEYS) {
    if (Object.hasOwn(value, key) && typeof value[key] === 'boolean') out[key] = value[key]
  }
  for (const key of GN_CATALOG_COUNT_KEYS) {
    if (!Object.hasOwn(value, key)) continue
    const count = safeGnCount(value[key])
    if (count !== null) out[key] = count
  }
  for (const key of GN_CATALOG_STRING_KEYS) {
    if (!Object.hasOwn(value, key)) continue
    const text = safeGnString(value[key])
    if (text !== null) out[key] = text
  }
  for (const key of GN_CATALOG_LIST_KEYS) {
    if (!Object.hasOwn(value, key) || !Array.isArray(value[key])) continue
    const list: string[] = []
    for (const entry of (value[key] as unknown[]).slice(0, MAX_ITEMS)) {
      const text = safeGnString(entry, 80)
      if (text !== null) list.push(text)
    }
    out[key] = list
  }
  if (Object.hasOwn(value, 'validated')) {
    const validated = projectGnCatalog(value.validated, depth + 1)
    if (validated) out.validated = validated
  }
  if (Object.hasOwn(value, 'properties') && isPlainRecord(value.properties)) {
    const properties: Record<string, string[]> = {}
    let entries = 0
    for (const [key, raw] of Object.entries(value.properties)) {
      if (entries >= 16) break
      const safeKey = safeGnToken(key)
      if (!safeKey || !Array.isArray(raw)) continue
      const values: string[] = []
      for (const entry of raw.slice(0, MAX_ITEMS)) {
        const text = safeGnString(entry, 80)
        if (text !== null) values.push(text)
      }
      properties[safeKey] = values
      entries += 1
    }
    if (entries > 0) out.properties = properties
  }
  if (Object.hasOwn(value, 'hits') && Array.isArray(value.hits)) {
    const hits: Record<string, unknown>[] = []
    for (const entry of value.hits.slice(0, MAX_ITEMS)) {
      const hit = projectGnCatalog(entry, depth + 1)
      if (hit) hits.push(hit)
    }
    out.hits = hits
  }
  return Object.keys(out).length > 0 ? out : null
}

export function projectGnData(value: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(value) || value.ok !== true) return null
  const op = value.op
  if (typeof op !== 'string' || !op.startsWith(GN_OP_PREFIX)) return null
  const domain = isPlainRecord(value.domain) ? value.domain : null
  if (!domain) return null
  const source = isPlainRecord(domain.gn) ? domain.gn : domain
  const out: Record<string, unknown> = {}
  let handles = Object.hasOwn(source, 'handles')
    ? projectGnHandleValue(source.handles, 0, true)
    : null
  if (handles === null) {
    const fallback: Record<string, unknown> = {}
    for (const key of [
      'node',
      'nodes',
      'modifier_ref',
      'identifier',
      'value',
      'from',
      'to',
      'sockets',
      'links',
      'interface',
      'tree',
      'tree_ref',
      'tree_id',
      'tree_name',
      'revision',
      'controls',
      'users',
      'state',
    ]) {
      if (!Object.hasOwn(source, key)) continue
      const projected = projectGnHandleValue(source[key], 1, false)
      if (projected !== null) fallback[key] = projected
    }
    if (Object.keys(fallback).length > 0) handles = fallback
  }
  if (handles !== null) out.handles = handles
  if (isPlainRecord(source.search)) {
    const search = projectGnCatalog(source.search)
    if (search) out.search = search
  }
  if (Object.hasOwn(source, 'catalog')) {
    const catalog = projectGnCatalog(source.catalog)
    if (catalog) out.catalog = catalog
  } else if (
    Object.hasOwn(source, 'hits') ||
    Object.hasOwn(source, 'candidates') ||
    Object.hasOwn(source, 'available')
  ) {
    const catalog = projectGnCatalog(source)
    if (catalog) out.catalog = catalog
  }
  return Object.keys(out).length > 0 ? out : null
}
