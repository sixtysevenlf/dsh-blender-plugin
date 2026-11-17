/**
 * Narrow helpers for lossless-JSON boundaries.
 *
 * Host/backend payloads are dynamic: they come from JSON.parse, an HTTP body or
 * another process and cannot be trusted to match a hand-written interface.
 * These helpers keep that boundary explicit (unknown in, checked value out)
 * instead of spreading any through the call sites.
 */
import { isRecord, text, type UnknownRecord } from '#shared/protocol/json-util.js'

export { isRecord, text, type UnknownRecord }

/** A record view of a dynamic value; non-objects become an empty record. */
export function asRecord(value: unknown): UnknownRecord {
  return isRecord(value) ? value : {}
}

/** Read an object property without asserting the value's shape. */
export function get(value: unknown, key: string): unknown {
  return asRecord(value)[key]
}

/** An array view of a dynamic value; non-arrays become an empty array. */
export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** String coercion with a null result for missing values (for lossless envelopes). */
export function optionalText(value: unknown): string | null {
  return value === undefined || value === null ? null : String(value)
}

/** The message of an Error-like value, without assuming the thrown value is an Error. */
export function errorMessage(value: unknown): string {
  if (isRecord(value) && typeof value.message === 'string') return value.message
  return text(value)
}
