// Typed failure construction. Defaults come from contracts/source/errors.json;
// callers may override details but never invent an unregistered code.
import { FAILURE_CODES } from './failure-codes.generated.js'
import type { FailureCodeSpec } from './failure-codes.generated.js'
import type { AvailabilityStage } from './availability.generated.js'

export type FailureCode = keyof typeof FAILURE_CODES & string

export interface Failure {
  ok: false
  code: string
  error: string
  hint: string
  stage: AvailabilityStage
  http: number
  retryable: boolean
  [k: string]: unknown
}

export interface FailureOptions {
  http?: number
  stage?: AvailabilityStage
  retryable?: boolean
  legacyAliases?: boolean
}

export function isFailureCode(code: string): code is FailureCode {
  return Object.prototype.hasOwnProperty.call(FAILURE_CODES, code)
}

export function failure(
  code: FailureCode,
  details: Record<string, unknown> = {},
  opts: FailureOptions = {},
): Failure {
  if (!isFailureCode(code)) {
    throw new Error('unregistered failure code: ' + String(code))
  }
  const spec = FAILURE_CODES[code] as FailureCodeSpec
  const body: Failure = {
    ...details,
    ok: false,
    code,
    error: code,
    hint: spec.fix,
    stage: opts.stage ?? spec.stage,
    http: opts.http ?? spec.http,
    retryable: opts.retryable ?? spec.retryable,
  }
  if (opts.legacyAliases) {
    body.error = typeof details.error === 'string' ? details.error : code
    body.hint = typeof details.hint === 'string' ? details.hint : spec.fix
  }
  return body
}

function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message
  return String(e)
}

/** Unknown exceptions always become internal_error; never infer a stage from text. */
export function failureFromUnknown(e: unknown): Failure {
  return failure('internal_error', { error: messageOf(e), cause: messageOf(e) })
}

export interface FailureContextIds {
  requestId?: string
  addonRequestId?: string
  jobId?: string
  instanceId?: string
  route?: string
  method?: string
  stage?: AvailabilityStage
  http?: number
}

function boundedContextValue(value: unknown, max = 128): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > max) return undefined
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i)
    if (code < 32 || code === 127) return undefined
  }
  return trimmed
}

/**
 * Canonical failure constructor for unknown exceptions at an observation boundary.
 * Preserves the original exception message while keeping the registered fallback
 * code/stage/http/retryable from failureFromUnknown() and filling all four
 * diagnostic fields explicitly (serializers never synthesize them).
 */
export function failureFromUnknownWithContext(
  e: unknown,
  context: FailureContextIds = {},
): Failure {
  const base = failureFromUnknown(e)
  const original = typeof base.cause === 'string' && base.cause.length > 0 ? base.cause : base.error
  const evidence: Record<string, unknown> = { message: original }
  const keys: Array<[keyof FailureContextIds, string]> = [
    ['requestId', 'requestId'],
    ['addonRequestId', 'addonRequestId'],
    ['jobId', 'jobId'],
    ['instanceId', 'instanceId'],
    ['route', 'route'],
    ['method', 'method'],
  ]
  for (const [source, target] of keys) {
    const bounded = boundedContextValue(context[source])
    if (bounded !== undefined) evidence[target] = bounded
  }
  const fix = base.hint
  return failure(
    base.code as FailureCode,
    {
      error: original,
      root_cause: original,
      fix,
      fallback: { kind: 'unavailable', summary: fix },
      evidence,
    },
    {
      http: context.http ?? base.http,
      stage: context.stage ?? base.stage,
      retryable: base.retryable,
      legacyAliases: true,
    },
  )
}
