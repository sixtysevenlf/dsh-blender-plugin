import { isRecord } from '../contracts/dynamic.js'
import { attemptRequestIds } from '../contracts/exec-context.js'
import { failure, isFailureCode } from '#shared/protocol/failure.js'
import type { Failure, FailureCode } from '#shared/protocol/failure.js'
import type { AvailabilityStage } from '../contracts/availability.js'
import { sanitizeValueWithMeta } from '#shared/observability/redact.js'
import { getActiveHostLogger } from '../host/observability/index.js'

/**
 * Flat model-facing failure (flat failure envelope): the canonical Failure plus the human
 * fields message/next_action and optional detail/root_cause/fix/fallback/evidence.
 */
export interface ToolFailureEnvelope extends Failure {
  message: string
  next_action: string
  detail?: string
  root_cause?: string
  fix?: string
  fallback?: { kind: string; summary: string }
  evidence?: Record<string, unknown>
}

export interface ToolFailure {
  text: string
  envelope: ToolFailureEnvelope
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\bsk-[A-Za-z0-9_-]{10,}\b/g, 'sk-***'],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}/gi, '$1***'],
  [
    /((?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password)\s*[:=]\s*)[^\s,;]+/gi,
    '$1***',
  ],
  [/((?:COMFY_API_KEY|HF_TOKEN|DEEPSEEK_API_KEY|ANTHROPIC_API_KEY)\s*[:=]\s*)[^\s,;]+/g, '$1***'],
]

/** Strip stack frames, API keys and bearer/token values from a diagnostic. */
export function redactSecrets(input: unknown): string {
  let text = String(input === undefined || input === null ? '' : input)
  text = text
    .split(/\r?\n/)
    .filter(
      (line) =>
        !/^\s*(?:Traceback \(most recent call last\)|File "|at .+\(.+:\d+:\d+\))/.test(line),
    )
    .join('\n')
  for (const [pattern, replacement] of SECRET_PATTERNS) text = text.replace(pattern, replacement)
  return text.slice(0, 600)
}

/** Host-side cancellation (exec.signal abort) must keep propagating, not become a tool result. */
export function isHostAbort(error: unknown): boolean {
  const text = String((isRecord(error) && error.message) || error || '')
  return /宿主取消了本次等待|exec\.signal.*abort|operation was aborted/i.test(text)
}

/** First readable line of an exception, with secrets/stack removed. */
export function errorLine(error: unknown): string {
  const raw = isRecord(error) && 'message' in error ? error.message : error
  const first =
    String(raw === undefined || raw === null ? 'unknown' : raw).split(/\r?\n/)[0] || 'unknown'
  return redactSecrets(first).slice(0, 240)
}

export interface ToolErrorDetails {
  message: string
  next_action: string
  detail?: string
  root_cause?: string
  fix?: string
  fallback?: { kind: string; summary: string }
  evidence?: Record<string, unknown>
  requestId?: string
  addonRequestId?: string
  jobId?: string
  retryable?: boolean
}

function pickText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function sanitizeEvidence(input: unknown): Record<string, unknown> {
  const raw = isRecord(input) ? { ...input } : {}
  const sanitized = sanitizeValueWithMeta(raw)
  return isRecord(sanitized.value) ? (sanitized.value as Record<string, unknown>) : {}
}

function logToolFailure(
  envelope: ToolFailureEnvelope,
  evidence: Record<string, unknown>,
  attempts: string[],
): void {
  try {
    const logger = getActiveHostLogger()
    if (!logger) return
    const fields: Record<string, unknown> = {
      code: envelope.code,
      stage: envelope.stage,
      outcome: 'failure',
      message: envelope.message,
    }
    for (const key of ['requestId', 'addonRequestId', 'jobId'] as const) {
      const value = envelope[key]
      if (typeof value === 'string' && value) fields[key] = value
    }
    if (attempts.length) fields.attemptRequestIds = attempts
    if (typeof evidence.reason === 'string') fields.reason = evidence.reason
    if (envelope.code === 'invalid_params' || envelope.code === 'not_found') {
      logger.warn('tool_failed', fields)
    } else {
      logger.error('tool_failed', fields)
    }
  } catch {
    /* observability must never interfere with tool failures */
  }
}

/**
 * Build a lossless tool failure from a registered code and semantic details.
 * Only codes registered in contracts/source/errors.json are accepted; failure()
 * rejects the rest. The envelope is flat (flat failure envelope).
 */
export function toolError(
  code: string,
  details: ToolErrorDetails,
  stage?: AvailabilityStage,
): ToolFailure {
  if (!isFailureCode(code)) throw new Error('unregistered failure code: ' + String(code))
  const msg = redactSecrets(details.message).slice(0, 500)
  const next =
    String(details.next_action || '').trim() ||
    'blender_session action=status / action=doctor 查看 Gateway 与环境'
  const evidence = sanitizeEvidence(details.evidence)
  const attempts = attemptRequestIds()
  const requestId =
    pickText(evidence.requestId) ?? pickText(details.requestId) ?? attempts[attempts.length - 1]
  const addonRequestId = pickText(evidence.addonRequestId) ?? pickText(details.addonRequestId)
  const jobId = pickText(evidence.jobId) ?? pickText(details.jobId)
  if (requestId) evidence.requestId = requestId
  if (addonRequestId) evidence.addonRequestId = addonRequestId
  if (jobId) evidence.jobId = jobId
  if (attempts.length) evidence.attemptRequestIds = attempts
  const rootCause = redactSecrets(details.root_cause ?? msg).slice(0, 500)
  const fix = redactSecrets(details.fix ?? next).slice(0, 500)
  const payload: Record<string, unknown> = {
    message: msg,
    next_action: next,
    root_cause: rootCause,
    fix,
    evidence: { code, ...evidence },
  }
  if (requestId) payload.requestId = requestId
  if (addonRequestId) payload.addonRequestId = addonRequestId
  if (jobId) payload.jobId = jobId
  if (details.detail !== undefined && details.detail !== null && String(details.detail).trim()) {
    payload.detail = redactSecrets(details.detail).slice(0, 400)
  }
  if (details.fallback) payload.fallback = details.fallback
  const retryable =
    typeof details.retryable === 'boolean'
      ? details.retryable
      : typeof evidence.retryable === 'boolean'
        ? evidence.retryable
        : undefined
  const envelope = failure(code as FailureCode, payload, {
    stage,
    ...(retryable === undefined ? {} : { retryable }),
  }) as ToolFailureEnvelope
  if (!evidence.stage && typeof envelope.stage === 'string') {
    evidence.stage = envelope.stage
    if (isRecord(envelope.evidence)) envelope.evidence.stage = envelope.stage
  }
  const textLines = [msg, 'code: ' + code]
  if (requestId) textLines.push('requestId: ' + requestId)
  if (addonRequestId) textLines.push('addonRequestId: ' + addonRequestId)
  if (jobId) textLines.push('jobId: ' + jobId)
  if (attempts.length) textLines.push('attemptRequestIds: ' + attempts.join(', '))
  textLines.push('next_action: ' + next)
  logToolFailure(envelope, evidence, attempts)
  return { text: textLines.join('\n'), envelope }
}
