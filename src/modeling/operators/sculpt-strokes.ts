// These checks also run before the first object of an ordered batch is touched.
const fields = new Set('brush points radius strength falloff symmetry invert direction'.split(' '))
const brushes = new Set(['draw', 'inflate', 'pinch', 'flatten', 'smooth', 'crease'])
const falloffs = new Set(['smooth', 'linear', 'sphere', 'constant', 'sharp'])
const axes = new Set(['x', 'y', 'z'])
const finite = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  !Object.is(value, -0) &&
  Math.abs(value) <= Number.MAX_SAFE_INTEGER
const vector = (value: unknown): value is number[] =>
  Array.isArray(value) && value.length === 3 && value.every(finite)

export function validStroke(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const s = value as Record<string, unknown>
  if (!Object.keys(s).every((k) => fields.has(k))) return false
  if (
    !Array.isArray(s.points) ||
    s.points.length < 1 ||
    s.points.length > 64 ||
    !s.points.every(vector)
  )
    return false
  if (!finite(s.radius) || s.radius < 1e-6 || s.radius > 1e6) return false
  if ('direction' in s && (!vector(s.direction) || !s.direction.some((n) => n !== 0))) return false
  if ('brush' in s && (typeof s.brush !== 'string' || !brushes.has(s.brush))) return false
  if ('strength' in s && (!finite(s.strength) || s.strength < 0 || s.strength > 10)) return false
  if ('falloff' in s && (typeof s.falloff !== 'string' || !falloffs.has(s.falloff))) return false
  if ('invert' in s && typeof s.invert !== 'boolean') return false
  if ('symmetry' in s) {
    if (
      !Array.isArray(s.symmetry) ||
      s.symmetry.length > 3 ||
      new Set(s.symmetry).size !== s.symmetry.length
    )
      return false
    if (!s.symmetry.every((x) => typeof x === 'string' && axes.has(x))) return false
  }
  return true
}
