// Internal credential vault port and versioned payload codec for stored credentials.
// Secrets are stored only by the OS keyring adapter; this module writes no files.
import crypto from 'node:crypto'
import fs from 'node:fs'
import { invalidRequest, TripoModuleError } from './errors.js'
import type { TripoRegion } from './types.js'

export const TRIPO_KEYRING_SERVICE = 'dsh-blender.tripo'
export const TRIPO_CREDENTIAL_VERSION = 1 as const

export interface TripoStoredCredential {
  version: 1
  id: string
  region: TripoRegion
  apiKey: string
  label?: string
}

export type TripoCredentialSaveInput = Omit<TripoStoredCredential, 'version'> & {
  version?: 1
}

export interface TripoCredentialVault {
  available(): Promise<boolean>
  load(): Promise<TripoStoredCredential | null>
  save(credential: TripoCredentialSaveInput): Promise<TripoStoredCredential>
  delete(): Promise<boolean>
}

const CONNECTION_ID =
  /^conn-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const PAYLOAD_KEYS = new Set(['version', 'id', 'region', 'apiKey', 'label'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function credentialStoreUnavailableError(
  operation: 'availability' | 'load' | 'save' | 'delete',
): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_credential_store_unavailable',
    message: 'OS credential store is unavailable',
    retryable: false,
    details: { operation },
  })
}

export function normalizeTripoCredential(input: unknown): TripoStoredCredential {
  if (!isRecord(input)) {
    throw invalidRequest('credential', 'credential must be an object')
  }
  if (input.version !== undefined && input.version !== TRIPO_CREDENTIAL_VERSION) {
    throw invalidRequest('version', 'credential version must be 1')
  }
  if (typeof input.id !== 'string' || !CONNECTION_ID.test(input.id)) {
    throw invalidRequest('id', 'credential id must use conn-<uuid>')
  }
  if (input.region !== 'ov' && input.region !== 'cn') {
    throw invalidRequest('region', 'credential region must be ov or cn')
  }
  if (
    typeof input.apiKey !== 'string' ||
    input.apiKey.length === 0 ||
    input.apiKey.trim().length === 0 ||
    input.apiKey.length > 4096 ||
    /[\r\n]/.test(input.apiKey)
  ) {
    throw invalidRequest('apiKey', 'credential apiKey must be a non-empty single-line string')
  }
  if (input.label !== undefined) {
    if (typeof input.label !== 'string' || input.label.length > 256 || /[\r\n]/.test(input.label)) {
      throw invalidRequest('label', 'credential label must be a single-line string')
    }
  }
  const credential: TripoStoredCredential = {
    version: TRIPO_CREDENTIAL_VERSION,
    id: input.id,
    region: input.region,
    apiKey: input.apiKey,
  }
  if (input.label !== undefined) credential.label = input.label
  return credential
}

/** Serializes only the versioned credential whitelist; unknown properties are dropped. */
export function serializeTripoCredential(input: unknown): string {
  return JSON.stringify(normalizeTripoCredential(input))
}

export function parseTripoCredentialPayload(serialized: string): TripoStoredCredential {
  let raw: unknown
  try {
    raw = JSON.parse(serialized)
  } catch {
    throw credentialStoreUnavailableError('load')
  }
  if (!isRecord(raw) || raw.version !== TRIPO_CREDENTIAL_VERSION) {
    throw credentialStoreUnavailableError('load')
  }
  for (const key of Object.keys(raw)) {
    if (!PAYLOAD_KEYS.has(key)) throw credentialStoreUnavailableError('load')
  }
  try {
    return normalizeTripoCredential(raw)
  } catch {
    throw credentialStoreUnavailableError('load')
  }
}

export function deriveTripoKeyringAccount(profileHome: string): string {
  if (typeof profileHome !== 'string' || profileHome.trim().length === 0) {
    throw credentialStoreUnavailableError('availability')
  }
  let real: string
  try {
    real = fs.realpathSync(profileHome)
  } catch {
    throw credentialStoreUnavailableError('availability')
  }
  let stat: fs.Stats
  try {
    stat = fs.statSync(real)
  } catch {
    throw credentialStoreUnavailableError('availability')
  }
  if (!stat.isDirectory()) {
    throw credentialStoreUnavailableError('availability')
  }
  const digest = crypto.createHash('sha256').update(real).digest('hex')
  return `profile-${digest.slice(0, 24)}`
}
