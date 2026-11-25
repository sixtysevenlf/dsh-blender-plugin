// Compatibility shim for the 3.0 global lease helpers. The App/router path does
// not use it; it disappears with the legacy lease module in the host slice.
import { currentCaller } from './caller.js'
import type { SessionRegistry } from '../core/sessions/registry.js'
import type { AvailabilityFailure } from '../core/availability.js'
import { sessionReadGateFor, sessionWriteGateFor } from './session-gate.js'

let REGISTRY: SessionRegistry | null = null

export function setSessionRegistry(registry: SessionRegistry): void {
  REGISTRY = registry
}

export function legacySessionRegistry(): SessionRegistry | null {
  return REGISTRY
}

export function legacySessionWriteGate(
  payload: Record<string, unknown> | null | undefined,
  fallbackScope: unknown = 'exclusive',
  opts: { pyLock?: boolean } = {},
): AvailabilityFailure | null {
  return sessionWriteGateFor(currentCaller(), REGISTRY, payload, fallbackScope, opts)
}

export function legacySessionReadGate(
  payload: Record<string, unknown> | null | undefined,
): AvailabilityFailure | null {
  return sessionReadGateFor(currentCaller(), REGISTRY, payload)
}
