// Stable Tripo error catalogue. Upstream numeric business codes never
// replace these local codes; they are preserved in `upstreamCode`.
import type { TripoErrorData, TripoJson } from './types.js'

export const TRIPO_ERROR_RETRYABLE = {
  tripo_auth_invalid: false,
  tripo_not_connected: false,
  tripo_invalid_configuration: false,
  tripo_region_unavailable: false,
  tripo_credential_store_unavailable: false,
  tripo_connection_readonly: false,
  tripo_invalid_request: false,
  tripo_model_unsupported: false,
  tripo_capability_unsupported: false,
  tripo_insufficient_balance: false,
  tripo_submission_uncertain: false,
  tripo_task_not_found: false,
  tripo_output_expired: false,
  tripo_session_uncertain: false,
  tripo_rate_limited: true,
  tripo_upstream_unavailable: true,
  tripo_task_status_unknown: true,
  tripo_task_poll_timeout: true,
  tripo_download_failed: true,
  tripo_session_busy: true,
} as const

export type TripoErrorCode = keyof typeof TRIPO_ERROR_RETRYABLE

export const TRIPO_ERROR_CODES = Object.keys(TRIPO_ERROR_RETRYABLE) as TripoErrorCode[]

export function isTripoErrorCode(value: unknown): value is TripoErrorCode {
  return (
    typeof value === 'string' && Object.prototype.hasOwnProperty.call(TRIPO_ERROR_RETRYABLE, value)
  )
}

export function isRetryableTripoCode(code: string): boolean {
  return isTripoErrorCode(code) ? TRIPO_ERROR_RETRYABLE[code] : false
}

const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi
const API_KEY = /\b(?:tsk|sk|api)[_-][A-Za-z0-9._-]{6,}/gi
const AUTH_HEADER = /(authorization\s*[:=]\s*)(?:Bearer\s+)?[^\s,;]+/gi
const SIGNATURE = /([?&](?:X-Amz-Signature|Signature|sig|token)=)[^&\s]+/gi

/** Remove credentials and signed-URL signatures from any string before DTO/log use. */
export function redactTripoText(text: string, secrets: readonly string[] = []): string {
  let out = String(text ?? '')
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length > 0) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  return out
    .replace(BEARER, 'Bearer [REDACTED]')
    .replace(API_KEY, '[REDACTED]')
    .replace(AUTH_HEADER, '$1[REDACTED]')
    .replace(SIGNATURE, '$1[REDACTED]')
}

export function redactTripoJson(value: TripoJson, secrets: readonly string[] = []): TripoJson {
  if (typeof value === 'string') return redactTripoText(value, secrets)
  if (Array.isArray(value)) return value.map((entry) => redactTripoJson(entry, secrets))
  if (value && typeof value === 'object') {
    const out: { [key: string]: TripoJson } = {}
    for (const [key, entry] of Object.entries(value)) {
      if (/^(?:apiKey|api_key|authorization|headers)$/i.test(key)) continue
      out[key] = redactTripoJson(entry, secrets)
    }
    return out
  }
  return value
}

export interface TripoModuleErrorInit {
  code: string
  message?: string
  retryable?: boolean
  requestId?: string
  upstreamCode?: string | number
  details?: TripoJson
  secrets?: readonly string[]
  /** Raw remote status retained for reconciliation; never replaces the stable code. */
  rawRemoteStatus?: string
  /** Call side-effect class that produced the error. */
  safetyClass?: string
  /** Upstream HTTP status when the error originated from an HTTP response. */
  httpStatus?: number
}

export class TripoModuleError extends Error {
  readonly code: string
  readonly retryable: boolean
  readonly requestId?: string
  readonly upstreamCode?: string | number
  readonly details?: TripoJson
  readonly rawRemoteStatus?: string
  readonly safetyClass?: string
  readonly httpStatus?: number

  constructor(init: TripoModuleErrorInit) {
    const message = redactTripoText(init.message || init.code, init.secrets)
    super(message)
    this.name = 'TripoModuleError'
    this.code = init.code
    this.retryable = init.retryable ?? isRetryableTripoCode(init.code)
    if (init.requestId !== undefined) this.requestId = init.requestId
    if (init.upstreamCode !== undefined) this.upstreamCode = init.upstreamCode
    if (init.details !== undefined) {
      this.details = redactTripoJson(init.details, init.secrets)
    }
    if (init.rawRemoteStatus !== undefined) this.rawRemoteStatus = init.rawRemoteStatus
    if (init.safetyClass !== undefined) this.safetyClass = init.safetyClass
    if (init.httpStatus !== undefined) this.httpStatus = init.httpStatus
  }
}

export function isTripoModuleError(error: unknown): error is TripoModuleError {
  return error instanceof TripoModuleError
}

export function toTripoErrorData(error: unknown, secrets: readonly string[] = []): TripoErrorData {
  if (error instanceof TripoModuleError) {
    const data: TripoErrorData = {
      code: error.code,
      message: redactTripoText(error.message, secrets),
      retryable: error.retryable,
    }
    if (error.requestId !== undefined) data.requestId = error.requestId
    if (error.upstreamCode !== undefined) data.upstreamCode = error.upstreamCode
    if (error.details !== undefined) data.details = redactTripoJson(error.details, secrets)
    return data
  }
  const message =
    error instanceof Error
      ? redactTripoText(error.message, secrets)
      : redactTripoText(String(error), secrets)
  return {
    code: 'tripo_upstream_unavailable',
    message: message || 'tripo_upstream_unavailable',
    retryable: true,
  }
}

export function invalidRequest(
  field: string,
  message: string,
  extra: Record<string, TripoJson> = {},
) {
  return new TripoModuleError({
    code: 'tripo_invalid_request',
    message,
    details: { field, ...extra },
  })
}

export function unsupportedModel(
  field: string,
  message: string,
  extra: Record<string, TripoJson> = {},
) {
  return new TripoModuleError({
    code: 'tripo_model_unsupported',
    message,
    details: { field, ...extra },
  })
}

export function unsupportedCapability(
  field: string,
  message: string,
  extra: Record<string, TripoJson> = {},
) {
  return new TripoModuleError({
    code: 'tripo_capability_unsupported',
    message,
    details: { field, ...extra },
  })
}
