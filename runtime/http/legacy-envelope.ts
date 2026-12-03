// The only caller of normalizeAvailability. New handlers return Failure
// directly; this adapter exists for legacy addon/route shapes and is pinned by
// tests/fixtures/failure-corpus.json.
import { normalizeAvailability } from '#shared/protocol/legacy.js'

export function legacyEnvelope(value: unknown): unknown {
  return normalizeAvailability(value)
}
