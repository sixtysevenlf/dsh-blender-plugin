// Exact point equality only. Rotation and winding do not change a closed contour.
// Delimit both ends so a match cannot begin in the middle of a coordinate.
function repeatedRing(a: unknown[], b: unknown[]): boolean {
  if (a.length !== b.length) return false
  const previous = a.map((p) => JSON.stringify(p))
  const cycle = '|' + previous.concat(previous).join('|') + '|'
  const next = b.map((p) => JSON.stringify(p))
  return (
    cycle.includes('|' + next.join('|') + '|') ||
    cycle.includes('|' + next.reverse().join('|') + '|')
  )
}

export function duplicateRingIndex(rings: unknown[]): number {
  for (let i = 1; i < rings.length; i++) {
    const a = rings[i - 1],
      b = rings[i]
    if (Array.isArray(a) && Array.isArray(b) && repeatedRing(a, b)) return i
  }
  return -1
}

export function orderedStations(sections: { at: number }[]): boolean {
  const direction = Math.sign(sections[1].at - sections[0].at)
  return (
    direction !== 0 &&
    sections.every(({ at }, i) => i === 0 || Math.sign(at - sections[i - 1].at) === direction)
  )
}

export function sectionError(op: string, input: Record<string, unknown>) {
  if (op !== 'modeling_loft_create' || !Array.isArray(input.rings_mm)) return null
  const rings = input.rings_mm
  if (
    rings.length > 512 ||
    !rings.every(
      (r) =>
        Array.isArray(r) &&
        r.length >= 3 &&
        r.length <= 4096 &&
        r.every((p) => Array.isArray(p) && p.length === 3 && p.every((n) => typeof n === 'number')),
    )
  )
    return null
  const index = duplicateRingIndex(rings)
  return index > 0
    ? { field: 'rings_mm', reason: 'duplicate_section', indices: [index - 1, index] }
    : null
}

export function validReduction(mesh: Record<string, unknown>): boolean {
  // Pre-measurement clients did not send this pair. If supplied, both sides must agree
  // that the base triangle count fell. A different mesh digest is insufficient.
  const counts = (side: unknown) =>
    side && typeof side === 'object' && 'counts' in side ? side.counts : undefined
  const a = counts(mesh.before),
    b = counts(mesh.after)
  if (a === undefined && b === undefined) return true
  const triangles = (v: unknown) =>
    v && typeof v === 'object' && 'triangles' in v ? v.triangles : null
  const first = triangles(a),
    last = triangles(b)
  return (
    typeof first === 'number' &&
    typeof last === 'number' &&
    Number.isSafeInteger(first) &&
    Number.isSafeInteger(last) &&
    last > 0 &&
    first > last
  )
}
