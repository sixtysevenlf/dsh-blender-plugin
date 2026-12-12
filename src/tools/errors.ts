import { isRecord } from '../contracts/dynamic.js'
import { failure, isFailureCode } from '#shared/protocol/failure.js'
import type { Failure, FailureCode } from '#shared/protocol/failure.js'
import type { AvailabilityStage } from '../contracts/availability.js'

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
  const payload: Record<string, unknown> = {
    message: msg,
    next_action: next,
    root_cause: details.root_cause ?? msg,
    fix: details.fix ?? next,
    evidence: { code, ...(details.evidence || {}) },
  }
  if (details.detail !== undefined && details.detail !== null && String(details.detail).trim()) {
    payload.detail = redactSecrets(details.detail).slice(0, 400)
  }
  if (details.fallback) payload.fallback = details.fallback
  const envelope = failure(code as FailureCode, payload, { stage }) as ToolFailureEnvelope
  return {
    text: msg + '\ncode: ' + code + '\nnext_action: ' + next,
    envelope,
  }
}
