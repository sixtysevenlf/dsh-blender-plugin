// Environment parsing and connection input/view helpers for connection management.
// Secret values stay in memory only and never enter public views or errors.
import { redactTripoText, TripoModuleError } from './errors.js'
import type {
  TripoConnectionView,
  TripoRegion,
  TripoSource,
} from './types.js'

export const TRIPO_ENV_API_KEY = 'TRIPO_API_KEY'
export const TRIPO_ENV_REGION = 'TRIPO_REGION'

export interface TripoEnvConnection {
  region: TripoRegion
  apiKey: string
}

export type TripoEnvParseResult =
  | { state: 'none' }
  | { state: 'valid'; region: TripoRegion; apiKey: string }
  | { state: 'invalid'; error: TripoModuleError }

export interface TripoConnectInput {
  region: TripoRegion
  apiKey: string
  label?: string
}

export interface TripoActiveCredential {
  source: TripoSource
  id: string
  region: TripoRegion
  apiKey: string
  label?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function invalidConfigurationError(
  field: string,
  message: string,
  extra: Record<string, string | number | boolean | null> = {},
): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_invalid_configuration',
    message,
    retryable: false,
    details: { field, ...extra },
  })
}

export function notConnectedError(): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_not_connected',
    message: 'Tripo is not connected',
    retryable: false,
  })
}

export function connectionReadonlyError(id: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_connection_readonly',
    message: 'The environment connection is read-only',
    retryable: false,
    details: { field: 'id', id },
  })
}

function isValidEnvString(value: unknown): value is string {
  return typeof value === 'string'
}

export function parseTripoEnv(
  env: Record<string, string | undefined> = {},
): TripoEnvParseResult {
  const rawKey = env?.[TRIPO_ENV_API_KEY]
  const rawRegion = env?.[TRIPO_ENV_REGION]
  const keyText = isValidEnvString(rawKey) ? rawKey.trim() : rawKey === undefined ? '' : null
  const regionText =
    isValidEnvString(rawRegion) ? rawRegion.trim() : rawRegion === undefined ? '' : null
  const keyPresent = keyText !== null && keyText.length > 0
  const regionPresent = regionText !== null && regionText.length > 0
  if (!keyPresent && !regionPresent) return { state: 'none' }
  if (keyPresent !== regionPresent) {
    const field = keyPresent ? TRIPO_ENV_REGION : TRIPO_ENV_API_KEY
    return {
      state: 'invalid',
      error: invalidConfigurationError(field, `${field} must be set together with its pair`),
    }
  }
  if (
    keyText === null ||
    keyText.length > 4096 ||
    /[\r\n]/.test(keyText) ||
    keyText.trim().length === 0
  ) {
    return {
      state: 'invalid',
      error: invalidConfigurationError(TRIPO_ENV_API_KEY, 'TRIPO_API_KEY is invalid'),
    }
  }
  if (regionText !== 'ov' && regionText !== 'cn') {
    return {
      state: 'invalid',
      error: invalidConfigurationError(TRIPO_ENV_REGION, 'TRIPO_REGION must be ov or cn'),
    }
  }
  return { state: 'valid', region: regionText, apiKey: keyText }
}

export function validateConnectInput(input: unknown): TripoConnectInput {
  if (!isRecord(input)) {
    throw invalidConfigurationError('input', 'connection input must be an object')
  }
  if (input.region !== 'ov' && input.region !== 'cn') {
    throw invalidConfigurationError('region', 'region must be ov or cn')
  }
  if (
    typeof input.apiKey !== 'string' ||
    input.apiKey.trim().length === 0 ||
    input.apiKey.length > 4096 ||
    /[\r\n]/.test(input.apiKey)
  ) {
    throw invalidConfigurationError('apiKey', 'apiKey must be a non-empty single-line string')
  }
  if (input.label !== undefined) {
    if (
      typeof input.label !== 'string' ||
      input.label.length > 256 ||
      /[\r\n]/.test(input.label)
    ) {
      throw invalidConfigurationError('label', 'label must be a single-line string')
    }
  }
  const result: TripoConnectInput = {
    region: input.region,
    apiKey: input.apiKey.trim(),
  }
  if (input.label !== undefined) result.label = input.label
  return result
}

export function sanitizeConnectionLabel(
  label: string | undefined,
  apiKey: string,
): string | undefined {
  if (label === undefined) return undefined
  return redactTripoText(label, [apiKey])
}

export function envConnectionView(region: TripoRegion): TripoConnectionView {
  return {
    id: 'env',
    region,
    source: 'env',
    status: 'connected',
    active: true,
  }
}

export function storedConnectionView(
  credential: {
    id: string
    region: TripoRegion
    label?: string
    apiKey: string
  },
  active: boolean,
): TripoConnectionView {
  const label = sanitizeConnectionLabel(credential.label, credential.apiKey)
  return {
    id: credential.id,
    ...(label !== undefined ? { label } : {}),
    region: credential.region,
    source: 'keyring',
    status: 'connected',
    active,
  }
}
