import {
  MODELING_READ_PROTOCOL,
  isModelingReadCursor,
  type ModelingReadOpenValue,
  type ModelingReadSnapshot,
  type ModelingReadStatusValue,
  type ModelingReadUpdateValue,
} from '../host-read-transport-contract.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isEnabledStatus(value: unknown): value is ModelingReadStatusValue {
  if (!isRecord(value)) return false
  return (
    value.protocol === MODELING_READ_PROTOCOL &&
    value.enabled === true &&
    value.panel === true &&
    value.projection === true &&
    value.transport === true
  )
}

export function readSnapshot(value: unknown): ModelingReadSnapshot | null {
  if (!isRecord(value)) return null
  if (typeof value.schemaVersion !== 'number') return null
  if (!isRecord(value.scope) || !isModelingReadCursor(value.cursor)) return null
  if (!Array.isArray(value.tree) || !Array.isArray(value.events) || !Array.isArray(value.roots)) {
    return null
  }
  if (!isRecord(value.summary) || !isRecord(value.resourceRevisions)) return null
  return value as unknown as ModelingReadSnapshot
}

export function readOpenValue(value: unknown): ModelingReadOpenValue | null {
  if (!isRecord(value)) return null
  if (value.protocol !== MODELING_READ_PROTOCOL) return null
  if (typeof value.token !== 'string' || value.token.length === 0 || value.token.length > 1024) {
    return null
  }
  if (typeof value.expiresAt !== 'number' || !Number.isFinite(value.expiresAt)) return null
  const snapshot = readSnapshot(value.snapshot)
  if (!snapshot) return null
  return {
    protocol: MODELING_READ_PROTOCOL,
    token: value.token,
    expiresAt: value.expiresAt,
    snapshot,
  }
}

export function readUpdateValue(value: unknown): ModelingReadUpdateValue | null {
  if (!isRecord(value)) return null
  if (value.protocol !== MODELING_READ_PROTOCOL || typeof value.changed !== 'boolean') return null
  const snapshot = readSnapshot(value.snapshot)
  if (!snapshot) return null
  return { protocol: MODELING_READ_PROTOCOL, snapshot, changed: value.changed }
}
