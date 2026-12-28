import type { Outcome } from './delivery-gate-types.js'
import type { ResourceStamp } from './types.js'

export const TRUST_CLAIM_KEYS = new Set([
  'accepted',
  'confirmed',
  'userAccepted',
  'user_accepted',
  'waived',
  'waiver',
  'pass_with_risk',
  'passWithRisk',
  'clean',
  'verified',
])

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

export function isSha(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

export function isInt(value: unknown, min = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min
}

export function isOutcome(value: unknown): value is Outcome {
  return value === 'pass' || value === 'fail' || value === 'degraded'
}

export function uniq(items: readonly string[]): string[] {
  return [...new Set(items)].sort()
}

export function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']'
  if (isRecord(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
    const entries = keys.map((key) => JSON.stringify(key) + ':' + stable(value[key]))
    return '{' + entries.join(',') + '}'
  }
  return JSON.stringify(value) as string
}

export function hasTrustClaim(value: unknown, depth = 0): boolean {
  if (depth > 8) return false
  if (Array.isArray(value)) return value.some((item) => hasTrustClaim(item, depth + 1))
  if (!isRecord(value)) return false
  return Object.entries(value).some(
    ([key, item]) => TRUST_CLAIM_KEYS.has(key) || hasTrustClaim(item, depth + 1),
  )
}

export function sanitizeValue<T>(
  value: T,
  fn: ((text: string, max?: number) => string) | undefined,
): T {
  if (!fn) return value
  if (typeof value === 'string') return fn(value) as T
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, fn)) as T
  if (isRecord(value)) {
    const entries = Object.entries(value).map(([key, item]) => [key, sanitizeValue(item, fn)])
    return Object.fromEntries(entries) as T
  }
  return value
}

export function stampKey(stamp: ResourceStamp): string {
  return [stamp.resourceId, stamp.revision, stamp.kind ?? '', stamp.generation ?? ''].join('|')
}

export function sameStampSet(a: readonly ResourceStamp[], b: readonly ResourceStamp[]): boolean {
  return stable(a.map(stampKey).sort()) === stable(b.map(stampKey).sort())
}
