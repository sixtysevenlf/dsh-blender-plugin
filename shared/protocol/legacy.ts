// Legacy HTTP failure normalization. This is the only module allowed to infer
// a failure stage from historical fields; new code uses failure().
import { AVAILABILITY_FALLBACK_KINDS, AVAILABILITY_STAGES } from './availability.generated.js'
import type { AvailabilityStage } from './availability.generated.js'
import { isRecord, text } from './json-util.js'

const LEGACY_STAGE_ALIASES: Record<string, AvailabilityStage> = {
  execute_code: 'addon',
  'execute-code': 'addon',
}

const CODE_STAGES: Array<[RegExp, AvailabilityStage]> = [
  [/^port_conflict$|^GATEWAY_IN_USE$|^blender_exe_missing$|^invalid_/i, 'config'],
  [/^session_/i, 'session'],
  [/^spawn_/i, 'spawn'],
  [/^(backend_unreachable|addon_unreachable|gateway_unreachable)$/i, 'transport'],
  [/^(handshake_|unsupported_protocol|protocol_)/i, 'handshake'],
  [/^(addon_|backend_error)/i, 'addon'],
  [/^bpy_/i, 'bpy'],
  [/^queue_/i, 'queue'],
  [/^render_/i, 'render'],
]

/** Map a legacy failure code to exactly one stage; never returns a generic unknown. */
export function stageForFailureCode(code: unknown): AvailabilityStage {
  const value = text(code)
  for (const [pattern, stage] of CODE_STAGES) if (pattern.test(value)) return stage
  return 'config'
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function legacyStage(value: unknown): AvailabilityStage | null {
  const candidate = text(value)
  if (!candidate) return null
  if ((AVAILABILITY_STAGES as readonly string[]).includes(candidate))
    return candidate as AvailabilityStage
  return LEGACY_STAGE_ALIASES[candidate] || null
}

/**
 * Normalize a legacy failure response at the HTTP edge.
 *
 * Routes still carry historical fields (error, code, diagnosis); adding the four
 * question envelope here proves every failed response crosses the contract even
 * before each route is rewritten. An explicit stage always wins; a diagnosis
 * stage is preferred over the code heuristic.
 */
export function normalizeAvailability(value: unknown): unknown {
  if (!isRecord(value) || value.ok !== false) return value
  if (isNonEmptyString(value.stage)) return value
  const nested = isRecord(value.error) ? value.error : {}
  const diagnosis = isRecord(value.diagnosis) ? value.diagnosis : {}
  const addon = isRecord(value.addon) ? value.addon : {}
  const stage =
    legacyStage(nested.stage) ||
    legacyStage(diagnosis.stage) ||
    legacyStage(addon.stage) ||
    stageForFailureCode(nested.code || value.code || value.errorCode)
  const rootCause = text(
    nested.root_cause ||
      value.root_cause ||
      nested.summary ||
      diagnosis.summary ||
      addon.summary ||
      nested.message ||
      nested.error ||
      value.error ||
      value.message ||
      diagnosis.error ||
      addon.error ||
      'request failed',
  )
  const fix = text(
    nested.fix ||
      value.fix ||
      diagnosis.fix ||
      addon.fix ||
      value.hint ||
      diagnosis.hint ||
      addon.hint ||
      'inspect the evidence, apply the documented configuration, then retry',
  )
  const fallback = isRecord(nested.fallback)
    ? nested.fallback
    : isRecord(value.fallback)
      ? value.fallback
      : {
          kind: AVAILABILITY_FALLBACK_KINDS[0],
          summary: text(nested.fallback || value.fallback) || 'operation unavailable',
        }
  const evidence = isRecord(nested.evidence)
    ? nested.evidence
    : isRecord(value.evidence)
      ? value.evidence
      : { code: value.code || value.errorCode || null }
  return {
    ...value,
    stage,
    root_cause: rootCause,
    fix,
    fallback,
    evidence,
  }
}
