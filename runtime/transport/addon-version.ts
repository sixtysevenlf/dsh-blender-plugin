/**
 * Addon version comparison for the handshake and launch checks.
 *
 * Accepts two or three decimal segments; a missing patch is normalised to 0.
 * Anything else (empty, non-numeric, prerelease, leading '+', four segments)
 * is incomparable and therefore below any minimum.
 */
export function compareAddonVersion(version: string, minimum: string): -1 | 0 | 1 {
  const parse = (value: string): number[] | null => {
    const parts = String(value).split('.')
    if (parts.length < 2 || parts.length > 3) return null
    if (!parts.every((part) => /^\d+$/.test(part))) return null
    const nums = parts.map((part) => Number(part))
    while (nums.length < 3) nums.push(0)
    return nums
  }
  const left = parse(version)
  const right = parse(minimum)
  if (!left || !right) return -1
  for (let i = 0; i < 3; i += 1) {
    if (left[i] < right[i]) return -1
    if (left[i] > right[i]) return 1
  }
  return 0
}
