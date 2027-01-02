/**
 * Safe projection for pure-computation receipts: keeps only the unified
 * receipt envelope plus bounded, path/secret-free payload values from the
 * adapter domain. Malformed or oversized values are dropped, never echoed.
 */
import { shapeGuidance } from '../../contracts/shape-guidance.js'

const MAX_TEXT = 512
const MAX_ITEMS = 8192
// Match pure_modeling.py for validated geometry only. Other arrays keep MAX_ITEMS.
const SURFACE_OP = 'modeling_surface_mesh_data'
const MAX_MESH_VERTS = 32768
const MAX_MESH_TRIS = 65536
const MAX_KEYS = 64
const MAX_DEPTH = 8
const SAFE_KEY = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/
const SECRET_PATTERN =
  /sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,}|(?:api[_-]?key|token|password|secret|passwd)\s*[:=]/i
const PATH_PATTERN = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/
const SENSITIVE_KEY = /token|secret|password|passwd|api[_-]?key/i
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const ENVELOPE_KEYS = new Set([
  'ok',
  'committed',
  'complete',
  'op',
  'targets',
  'affected',
  'persistence',
  'observations',
  'artifacts',
  'failure',
  'summary',
  'version',
  'domain',
])

interface Projected {
  value: unknown
  truncated: boolean
}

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

function safeText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (hasControl(value) || SECRET_PATTERN.test(value)) return null
  if (PATH_PATTERN.test(value) || value.includes('\\')) return null
  return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) : value
}

function safeKey(key: string): boolean {
  return (
    SAFE_KEY.test(key) &&
    !UNSAFE_KEYS.has(key) &&
    !SENSITIVE_KEY.test(key) &&
    !SECRET_PATTERN.test(key)
  )
}

function projectValue(value: unknown, depth: number): Projected {
  if (value === null || typeof value === 'boolean') return { value, truncated: false }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? { value, truncated: false } : { value: null, truncated: true }
  }
  if (typeof value === 'string') {
    const text = safeText(value)
    return { value: text, truncated: text === null || text.length < value.length }
  }
  if (depth >= MAX_DEPTH) return { value: null, truncated: true }
  if (Array.isArray(value)) {
    const out: unknown[] = []
    let truncated = value.length > MAX_ITEMS
    for (const entry of value.slice(0, MAX_ITEMS)) {
      const projected = projectValue(entry, depth + 1)
      if (projected.truncated) truncated = true
      if (projected.value !== null && projected.value !== undefined) out.push(projected.value)
    }
    return { value: out, truncated }
  }
  if (!isPlainRecord(value)) return { value: null, truncated: true }
  const out: Record<string, unknown> = {}
  let count = 0
  let truncated = false
  for (const [key, raw] of Object.entries(value)) {
    if (count >= MAX_KEYS) {
      truncated = true
      break
    }
    if (!safeKey(key)) {
      truncated = true
      continue
    }
    const projected = projectValue(raw, depth + 1)
    if (projected.truncated) truncated = true
    if (projected.value === null && raw !== null) continue
    out[key] = projected.value
    count += 1
  }
  return { value: out, truncated }
}

function projectFailure(value: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(value)) return null
  const scene =
    value.scene_changed === true || value.scene_changed === 'unknown' ? value.scene_changed : false
  const recovery =
    value.recovery === 'compensated' ||
    value.recovery === 'needs_recovery' ||
    value.recovery === 'rejected_before_write'
      ? value.recovery
      : 'needs_recovery'
  return {
    code: typeof value.code === 'string' ? value.code.slice(0, 80) : 'unknown',
    scene_changed: scene,
    recovery,
  }
}

function projectCount(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function projectArtifacts(value: unknown): unknown[] {
  if (!Array.isArray(value)) return []
  const out: unknown[] = []
  for (const entry of value.slice(0, 32)) {
    if (!isPlainRecord(entry)) continue
    const id = safeText(entry.id)
    const kind = safeText(entry.kind)
    const reference = safeText(entry.reference)
    if (id === null || kind === null || reference === null) continue
    out.push({ id, kind, reference })
  }
  return out
}

// Vertex order and face indices form one value. Dropping even one coordinate or
// slicing either array independently would invalidate the resulting mesh.
function projectMesh(domain: Record<string, unknown>) {
  const { verts, tris, verts_mm: points, faces } = domain
  if (
    !Array.isArray(points) ||
    points.length !== verts ||
    verts < 3 ||
    verts > MAX_MESH_VERTS ||
    !Array.isArray(faces) ||
    !faces.length ||
    typeof tris !== 'number' ||
    !Number.isSafeInteger(tris) ||
    faces.length > tris ||
    tris > MAX_MESH_TRIS
  )
    return null

  const vertices: number[][] = []
  for (const point of points) {
    if (!Array.isArray(point) || point.length !== 3) return null
    const [x, y, z] = point
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    vertices.push([x, y, z])
  }

  const polygons: number[][] = []
  let triangles = 0
  for (const face of faces) {
    if (!Array.isArray(face) || face.length < 3 || face.length > MAX_ITEMS) return null
    triangles += face.length - 2
    if (triangles > tris) return null
    const indices: number[] = []
    for (const index of face) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= verts) return null
      indices.push(index)
    }
    if (new Set(indices).size !== indices.length) return null
    polygons.push(indices)
  }
  return triangles === tris ? { verts_mm: vertices, faces: polygons } : null
}

function projectPayload(receipt: Record<string, unknown>): {
  payload: Record<string, unknown>
  truncated: boolean
} {
  const payload: Record<string, unknown> = {}
  let truncated = false
  const domain = receipt.domain
  if (!isPlainRecord(domain)) return { payload, truncated }
  const accepted =
    receipt.version === 1 &&
    receipt.ok === true &&
    receipt.op === domain.op &&
    domain.ok === true &&
    domain.complete === true &&
    domain.failure == null &&
    receipt.failure == null
  if (accepted && receipt.op === 'modeling_shape_help' && projectCount(domain.version) > 0) {
    payload.version = domain.version
  }
  const surface = receipt.op === SURFACE_OP || domain.op === SURFACE_OP
  if (surface && (receipt.ok === true || 'verts_mm' in domain || 'faces' in domain)) {
    const mesh = accepted && !domain.truncated ? projectMesh(domain) : null
    if (mesh) Object.assign(payload, mesh)
    else truncated = true
  }
  for (const [key, raw] of Object.entries(domain)) {
    if (ENVELOPE_KEYS.has(key)) continue
    if (surface && (key === 'verts_mm' || key === 'faces')) continue
    if (!safeKey(key)) {
      truncated = true
      continue
    }
    const projected = projectValue(raw, 0)
    if (projected.truncated) truncated = true
    if (projected.value === null && raw !== null) continue
    payload[key] = projected.value
  }
  return { payload, truncated }
}

function projectSummary(value: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(value)) return null
  return {
    ok: value.ok === true,
    op: safeText(value.op) ?? '',
    persistence:
      value.persistence === 'keep_live' || value.persistence === 'bake' ? value.persistence : null,
    targets: projectCount(value.targets),
    affected: projectCount(value.affected),
    observations: projectCount(value.observations),
    artifacts: projectCount(value.artifacts),
    failure: projectFailure(value.failure),
  }
}

export function projectPureReceipt(value: unknown): Record<string, unknown> {
  if (!isPlainRecord(value)) {
    return {
      version: null,
      ok: false,
      op: '',
      persistence: null,
      failure: null,
      summary: null,
      targets: [],
      affected: [],
      observations: [],
      artifacts: [],
      pure: null,
    }
  }
  const { payload, truncated } = projectPayload(value)
  if (truncated) payload.truncated = true
  return {
    version: value.version === 1 ? 1 : null,
    ok: value.ok === true,
    op: safeText(value.op) ?? '',
    persistence:
      value.persistence === 'keep_live' || value.persistence === 'bake' ? value.persistence : null,
    failure: projectFailure(value.failure),
    summary: projectSummary(value.summary),
    targets: [],
    affected: [],
    observations: [],
    artifacts: projectArtifacts(value.artifacts),
    pure: payload,
  }
}

export function renderPureReceipt(value: unknown, active: readonly string[] = []): unknown {
  const projected = projectPureReceipt(value)
  if (projected.ok && active.includes(String(projected.op))) {
    projected.pure = shapeGuidance(projected.op, projected.pure, active)
  }
  return [{ type: 'text', text: JSON.stringify(projected) }]
}
