import {
  verifyDecisionGrant,
  type DecisionGrantClaims,
  type HumanDecisionReference,
} from './decision-grants.js'
import { isVerifiedHumanDecisionReference } from './human-decisions.js'
import type {
  AttemptOutcome,
  DecisionAttempt,
  DecisionContext,
  DecisionError,
  DecisionSource,
  DeliveryFinding,
  Disclosure,
  Resolution,
} from './delivery-gate-types.js'
import { isInt, isRecord, isText } from './delivery-gate-utils.js'

export function normalizeDecisionSource(value: unknown): DecisionSource {
  if (!isRecord(value)) {
    return { status: 'unavailable', target: null, reason: 'decision-source-not-provided' }
  }
  const status = value.status
  if (status !== 'available' && status !== 'unavailable') {
    return { status: 'unavailable', target: null, reason: 'decision-source-not-provided' }
  }
  return {
    status,
    target: isText(value.target) ? value.target : null,
    reason: isText(value.reason) ? value.reason : status,
  }
}

export function disclosure(
  ref: HumanDecisionReference,
  verifiedBy: Disclosure['verifiedBy'],
  overrides?: Partial<Disclosure>,
): Disclosure {
  return {
    decisionId: ref.decision_id,
    originEvent: ref.origin_event,
    userId: ref.user_id,
    sessionId: ref.session_id,
    taskId: ref.task_id,
    scope: ref.scope,
    geometrySha256: ref.geometry_sha256,
    ruleVersion: ref.rule_version,
    expiresAt: ref.expires_at,
    verifiedBy,
    ...(overrides ?? {}),
  }
}

export function bindingIssue(
  ref: HumanDecisionReference,
  finding: DeliveryFinding,
  ctx: DecisionContext,
): string | null {
  const bad =
    !isText(ref.decision_id) ||
    !isText(ref.origin_event) ||
    !isText(ref.user_id) ||
    ref.finding_id !== finding.findingId ||
    ref.task_id !== ctx.taskId ||
    ctx.sessionId === null ||
    ref.session_id !== ctx.sessionId ||
    ref.geometry_sha256 !== ctx.geometry ||
    ref.rule_version !== ctx.policy.ruleVersion ||
    ctx.requirements.scope === null ||
    ref.scope !== ctx.requirements.scope
  return bad ? 'decision-binding-mismatch' : null
}

type ValidatedAttempt = Omit<DecisionAttempt, 'sidecar'> & {
  sidecar: Omit<DecisionAttempt['sidecar'], 'grant'> & { grant: string }
}

function attemptShapeValid(attempt: unknown): attempt is ValidatedAttempt {
  if (!isRecord(attempt)) return false
  const sidecar = attempt.sidecar
  if (!isRecord(sidecar)) return false
  return (
    isRecord(attempt.request) &&
    isRecord(attempt.reference) &&
    isInt(attempt.now, 0) &&
    sidecar.version === 1 &&
    typeof sidecar.grant === 'string' &&
    isRecord(sidecar.public_keys)
  )
}

function attemptFailure(reason: string, code: string, detail: string): AttemptOutcome {
  return { ok: false, reason, code, detail }
}

function sidecarMismatch(
  attempt: ValidatedAttempt,
  claims: DecisionGrantClaims,
  kid: string,
): boolean {
  return (
    attempt.sidecar.decision_id !== claims.decision_id ||
    attempt.sidecar.request_sha256 !== claims.request_sha256 ||
    attempt.sidecar.kid !== kid
  )
}

function grantDisclosure(ref: HumanDecisionReference, claims: DecisionGrantClaims): Disclosure {
  return disclosure(ref, 'verified-grant', {
    decisionId: claims.decision_id,
    userId: claims.user_id,
    sessionId: claims.session_id,
    taskId: claims.task_id,
    scope: claims.scope,
    geometrySha256: claims.geometry_sha256,
    ruleVersion: claims.rule_version,
  })
}

export function verifyAttempt(
  attempt: DecisionAttempt,
  finding: DeliveryFinding,
  ctx: DecisionContext,
  now: number,
): AttemptOutcome {
  if (!attemptShapeValid(attempt)) {
    return attemptFailure('decision-invalid', 'modeling_decision_invalid', 'invalid_attempt')
  }
  const result = verifyDecisionGrant({
    token: attempt.sidecar.grant,
    trustedKeys: attempt.sidecar.public_keys,
    request: attempt.request,
    reference: attempt.reference,
    now: attempt.now,
  })
  if (!result.ok) {
    return attemptFailure(
      result.code === 'modeling_decision_unavailable' ? 'decision-unavailable' : 'decision-invalid',
      result.code,
      result.reason,
    )
  }
  const claims = result.claims
  const ref = attempt.reference as HumanDecisionReference
  if (sidecarMismatch(attempt, claims, result.header.kid)) {
    return attemptFailure('decision-invalid', 'modeling_decision_invalid', 'sidecar_mismatch')
  }
  const synthetic = {
    ...claims,
    origin_event: ref.origin_event,
    expires_at: ref.expires_at,
  } as HumanDecisionReference
  const binding = bindingIssue(synthetic, finding, ctx)
  if (binding) return attemptFailure(binding, 'modeling_decision_invalid', 'binding_mismatch')
  if (now >= ref.expires_at || now >= claims.exp) {
    return attemptFailure('decision-expired', 'modeling_decision_unavailable', 'decision_expired')
  }
  return { ok: true, acceptance: grantDisclosure(ref, claims) }
}

function resolvedAcceptance(acceptance: Disclosure, errors: DecisionError[]): Resolution {
  return { accepted: true, acceptance, reasons: ['high-risk-accepted'], errors }
}

function referenceResolution(
  finding: DeliveryFinding,
  ctx: DecisionContext,
  now: number,
  refs: readonly unknown[],
  errors: DecisionError[],
  reasons: Set<string>,
): Resolution | null {
  for (const candidate of refs) {
    if (!isVerifiedHumanDecisionReference(candidate)) {
      reasons.add('decision-untrusted')
      continue
    }
    const ref = candidate.reference
    const binding = bindingIssue(ref, finding, ctx)
    if (binding) {
      reasons.add(binding)
      continue
    }
    if (now >= ref.expires_at) {
      reasons.add('decision-expired')
      continue
    }
    return resolvedAcceptance(disclosure(ref, 'verified-reference'), errors)
  }
  return null
}

export function resolveDecision(finding: DeliveryFinding, ctx: DecisionContext): Resolution {
  const source = normalizeDecisionSource(ctx.decisions?.source)
  if (source.status !== 'available') {
    return {
      accepted: false,
      acceptance: null,
      reasons: ['decision-source-unavailable'],
      errors: [],
    }
  }
  const now = ctx.decisions && isInt(ctx.decisions.now, 0) ? ctx.decisions.now : NaN
  if (!Number.isSafeInteger(now)) {
    return { accepted: false, acceptance: null, reasons: ['decision-invalid'], errors: [] }
  }
  const reasons = new Set<string>()
  const errors: DecisionError[] = []
  const attempt = ctx.decisions?.attempts?.[finding.findingId]
  if (attempt) {
    const outcome = verifyAttempt(attempt, finding, ctx, now)
    if (outcome.ok && outcome.acceptance) {
      return resolvedAcceptance(outcome.acceptance, errors)
    }
    reasons.add(outcome.reason ?? 'decision-invalid')
    errors.push({
      findingId: finding.findingId,
      code: outcome.code ?? 'modeling_decision_invalid',
      reason: outcome.detail ?? outcome.reason ?? 'decision_invalid',
    })
  }
  const refs = ctx.decisions?.verifiedReferences ?? []
  const resolved = referenceResolution(finding, ctx, now, refs, errors, reasons)
  if (resolved) return resolved
  if (!attempt && refs.length === 0) reasons.add('decision-unavailable')
  return { accepted: false, acceptance: null, reasons: [...reasons], errors }
}
