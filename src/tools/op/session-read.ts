/**
 * Session-read ops: they need a ready GUI session but never a write grant.
 *
 * The list lives once in contracts/source/op-policy.json and is projected to
 * shared/protocol/op-policy.generated.ts (animation_report, animation_help):
 * blender_op must resolve a session even for dry_run, while the Gateway /plan
 * route sends them through sessionReadGate (leaseGate readOnly).
 */
import { isRecord } from '../../contracts/dynamic.js'
import {
  PLAN_SESSION_READ_OPS,
  planGateMode as generatedPlanGateMode,
} from '#shared/protocol/op-policy.generated.js'

export const SESSION_READ_OPS: string[] = [...PLAN_SESSION_READ_OPS]
export const SESSION_READ = new Set<string>(SESSION_READ_OPS)

export function isSessionRead(op: unknown): boolean {
  return SESSION_READ.has(String(op ?? ''))
}

/** How blender_op should gate one catalog op (pure, so tests can pin it). */
export interface OpGateMode {
  /** Catalog read-only op: no session, no write gate (host-side shortcut). */
  readOnly: boolean
  /** Session-read op: session required, still no write grant. */
  sessionRead: boolean
  /** Resolve a ready session before dispatch. */
  needsSession: boolean
}

export function opGateMode(
  op: unknown,
  dryRun: boolean,
  argsOrLegacy?: Record<string, unknown> | ReadonlySet<string>,
): OpGateMode {
  // One generated evaluator is shared with Gateway /plan. The historical third
  // argument was a ReadonlySet; keep accepting (and ignoring) that shape while
  // new callers pass the op args object for argSessionRules.
  const args =
    argsOrLegacy &&
    typeof argsOrLegacy === 'object' &&
    !Array.isArray(argsOrLegacy) &&
    !(argsOrLegacy instanceof Set)
      ? (argsOrLegacy as Record<string, unknown>)
      : undefined
  const mode = generatedPlanGateMode(String(op ?? ''), dryRun, args)
  return { readOnly: mode.readOnly, sessionRead: mode.sessionRead, needsSession: mode.needsSession }
}

const OFFLINE_HELP_FALLBACK_CODES: ReadonlySet<string> = new Set([
  'session_required',
  'session_unavailable',
  'gateway_unreachable',
])

/**
 * True only when the original path failed because no usable Gateway/GUI session was
 * available. Ambiguous or conflicting sessions keep their original failures so a
 * session-aware call is never silently downgraded to static help.
 */
export function isNoReadySessionFailure(failure: unknown): boolean {
  if (!isRecord(failure)) return false
  const envelope = isRecord(failure.envelope) ? failure.envelope : failure
  const code = envelope.code ?? envelope.error
  return typeof code === 'string' && OFFLINE_HELP_FALLBACK_CODES.has(code)
}
