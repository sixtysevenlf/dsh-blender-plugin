/**
 * Safe GN receipt projection: only whitelisted handles and catalog facts from a
 * successful GN domain or verified rejection reach the rendered receipt. Paths, secrets, control
 * characters and malformed values are dropped instead of being echoed.
 */
import { projectGraphRejection } from './graph-rejection.js'

const GN_OP_PREFIX = 'modeling_gn_'
const MAX_TEXT = 200
const MAX_ITEMS = 32
// Same per-instance bound as gn/action_inputs.py. Follow next_inspect for further pages.
const MAX_CONTROLS = 24
const CONTROL_ID =
  /^(?:Socket_(?:0|[1-9]\d*)(?:#[1-9]\d*)?|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/
const INTERFACE_SOCKET = /^(?:group_input:output|group_output:input):Socket_(?:0|[1-9]\d*)$/
const GN_HANDLE_KEYS = new Set(
  (
    'handle handles node node_id node_handle nodes socket socket_id socket_handle sockets ' +
    'inputs outputs interface links link from to id identifier name label type kind direction ' +
    'socket_type index enabled multi_input linked shared tree tree_ref tree_id tree_name ' +
    'object_id modifier_ref target revision generation users controls value default min max binding_changed ' +
    'props properties state bpy_identifier in_out minimum maximum default_value property property_from choice'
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

function isInterfaceCursor(value: string): boolean {
  if (!safeGnString(value)) return false
  const [handle, owner, ...extra] = value.split('@')
  if (!INTERFACE_SOCKET.test(handle) || extra.length) return false
  if (owner === undefined) return true
  const [id, revision, generation, ...tail] = owner.split(':')
  return (
    tail.length === 0 &&
    handle.startsWith('group_input:output:') &&
    CONTROL_ID.test(id) &&
    !id.startsWith('Socket_') &&
    /^[1-9]\d*$/.test(revision) &&
    Number.isSafeInteger(Number(revision)) &&
    /^(0|[1-9]\d*)$/.test(generation) &&
    Number.isSafeInteger(Number(generation))
  )
}

function projectControls(value: unknown): Record<string, number> | null {
  if (!isPlainRecord(value)) return null
  const out: Record<string, number> = {}
  let count = 0
  for (const id of Object.keys(value)) {
    if (count >= MAX_CONTROLS) break
    if (safeGnString(id) === null || !CONTROL_ID.test(id)) continue
    const v = value[id]
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER)
      continue
    out[id] = v
    count += 1
  }
  return out
}

function projectCounts(value: unknown, keys: string[]): Record<string, number> | null {
  if (!isPlainRecord(value)) return null
  const out: Record<string, number> = {}
  for (const key of keys) {
    const n = safeGnCount(value[key])
    if (n !== null) out[key] = n
  }
  return Object.keys(out).length ? out : null
}

function projectSample(value: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(value) || value.view !== 'evaluated') return null
  const out: Record<string, unknown> = { view: value.view }
  if (typeof value.digest === 'string' && /^[0-9a-f]{64}$/.test(value.digest))
    out.digest = value.digest
  if (
    value.coverage === 'complete' ||
    value.coverage === 'partial' ||
    value.coverage === 'unavailable'
  ) {
    out.coverage = value.coverage
  }
  const controls = projectControls(value.controls)
  if (controls) out.controls = controls
  const report = value.report
  if (isPlainRecord(report)) {
    const totals = projectCounts(report.totals, [
      'realized_vertices',
      'realized_faces',
      'instance_count',
      'instance_vertices',
    ])
    const counts = isPlainRecord(report.realized)
      ? projectCounts(report.realized.counts, ['vertices', 'edges', 'faces', 'triangles'])
      : null
    if (counts || totals) {
      out.report = { ...(counts ? { realized: { counts } } : {}), ...(totals ? { totals } : {}) }
    }
  }
  return out
}

function projectGnHandleValue(value: unknown, depth: number, top: boolean): unknown {
  if (typeof value === 'string') {
    if (CONTROL_ID.test(value)) return safeGnString(value)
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
    if (key === 'binding_changed' && typeof raw !== 'boolean') continue
    const projected =
      key === 'controls' ? projectControls(raw) : projectGnHandleValue(raw, depth + 1, false)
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

function projectHandles(source: Record<string, unknown>): unknown {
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
      'interfaces',
      'property',
      'choice',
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
      const projected =
        key === 'controls'
          ? projectControls(source[key])
          : projectGnHandleValue(source[key], 1, false)
      if (projected !== null) fallback[key] = projected
    }
    if (Object.keys(fallback).length > 0) handles = fallback
  }
  return handles
}

export function projectGnData(value: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(value)) return null
  if (value.ok !== true) return projectGraphRejection(value)
  const op = value.op
  if (typeof op !== 'string' || !op.startsWith(GN_OP_PREFIX)) return null
  const domain = isPlainRecord(value.domain) ? value.domain : null
  if (!domain) return null
  const source = isPlainRecord(domain.gn) ? domain.gn : domain
  const out: Record<string, unknown> = {}
  const handles = projectHandles(source)
  if (handles !== null) out.handles = handles
  const next = source.next_inspect
  if (
    isPlainRecord(next) &&
    next.op === 'modeling_gn_inspect' &&
    typeof next.node === 'string' &&
    isInterfaceCursor(next.node)
  ) {
    out.next_inspect = { op: next.op, node: next.node }
  }
  if (op === 'modeling_gn_sample') {
    const sample = projectSample(source.sample)
    if (sample) out.sample = sample
  }
  const edits = source.edits
  if (
    isPlainRecord(edits) &&
    edits.op === 'modeling_gn_property' &&
    Array.isArray(edits.properties)
  ) {
    const properties = projectGnHandleValue(edits.properties, 1, false)
    out.edits = {
      op: edits.op,
      ...(edits.inspect === 'modeling_gn_inspect' ? { inspect: edits.inspect } : {}),
      properties: properties ?? [],
      ...(typeof edits.truncated === 'boolean' ? { truncated: edits.truncated } : {}),
    }
  }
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
