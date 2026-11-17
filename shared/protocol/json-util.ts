/**
 * Narrow helpers for lossless-JSON boundaries shared by the host and Gateway.
 */
export type UnknownRecord = Record<string, unknown>

export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** String coercion that keeps the historical String(v ?? '') call-site behaviour. */
export function text(value: unknown): string {
  return value === undefined || value === null ? '' : String(value)
}
