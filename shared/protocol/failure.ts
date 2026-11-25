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
