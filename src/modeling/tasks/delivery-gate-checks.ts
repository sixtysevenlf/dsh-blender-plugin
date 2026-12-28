import type {
  CheckContext,
  Declaration,
  DeclarationAssessment,
  DeliveryEvaluationRecord,
  DeliveryFinding,
  LedgerEvidence,
} from './delivery-gate-types.js'
import type { ResourceStamp } from './types.js'
import { isRecord, isText, sameStampSet, stable } from './delivery-gate-utils.js'

function liveStampIssue(stamp: ResourceStamp, live: number | ResourceStamp): string | null {
  if (typeof live === 'number') {
    return live === stamp.revision ? null : 'resource-revision-mismatch'
  }
  if (!isRecord(live)) return 'resource-unavailable'
  if (live.revision !== stamp.revision) return 'resource-revision-mismatch'
  if (stamp.kind !== undefined && live.kind !== undefined && live.kind !== stamp.kind) {
    return 'resource-revision-mismatch'
  }
  if (
    stamp.generation !== undefined &&
    live.generation !== undefined &&
    live.generation !== stamp.generation
  ) {
    return 'resource-revision-mismatch'
  }
  return null
}

export function resourceIssue(
  resources: readonly ResourceStamp[],
  current: Readonly<Record<string, number | ResourceStamp>> | undefined,
): string | null {
  for (const stamp of resources) {
    if (!current || !Object.hasOwn(current, stamp.resourceId)) return 'resource-unavailable'
    const live = current[stamp.resourceId]
    const issue = liveStampIssue(stamp, live)
    if (issue) return issue
  }
  return null
}

function checkRecordHeader(record: DeliveryEvaluationRecord, ctx: CheckContext): void {
  const { blockers } = ctx
  ctx.usedIds.add(record.evidenceId)
  if (record.taskId !== ctx.taskId) blockers.add('task-mismatch')
  if (record.acceptanceVersion !== ctx.acceptanceVersion)
    blockers.add('acceptance-version-mismatch')
  if (record.highRiskRuleVersion !== ctx.policy.ruleVersion) {
    blockers.add('high-risk-version-mismatch')
  }
  if (ctx.expectedRuleVersion === null) {
    blockers.add('delivery-context-missing')
  } else if (record.ruleVersion !== ctx.expectedRuleVersion) {
    blockers.add('rule-version-mismatch')
  }
  if (record.coverage.status !== 'complete') blockers.add('coverage-incomplete')
  const own = resourceIssue(record.resources, ctx.currentResources)
  if (own) blockers.add(own)
}

function checkLedgerBinding(
  record: DeliveryEvaluationRecord,
  ledger: LedgerEvidence,
  ctx: CheckContext,
): void {
  const { blockers } = ctx
  if (ledger.digest !== record.digest) blockers.add('evidence-binding-mismatch')
  if (ledger.acceptanceVersion !== ctx.acceptanceVersion) {
    blockers.add('acceptance-version-mismatch')
  }
  if (ctx.expectedRuleVersion !== null && ledger.ruleVersion !== ctx.expectedRuleVersion) {
    blockers.add('rule-version-mismatch')
  }
  if (ledger.coverage !== 'complete') blockers.add('coverage-incomplete')
  if (ledger.fresh !== true || (ledger.staleReasons?.length ?? 0) > 0) {
    blockers.add('evidence-stale')
    ctx.staleIds.add(record.evidenceId)
    for (const reason of ledger.staleReasons ?? []) {
      if (isText(reason)) blockers.add(reason)
    }
  }
  const ledgerResource = resourceIssue(ledger.resources, ctx.currentResources)
  if (ledgerResource) blockers.add(ledgerResource)
  if (!sameStampSet(ledger.resources, record.resources)) blockers.add('evidence-binding-mismatch')
}

export function checkRecordBinding(record: DeliveryEvaluationRecord, ctx: CheckContext): void {
  checkRecordHeader(record, ctx)
  const ledger = ctx.ledgerEvidence?.find((item) => item.id === record.evidenceId)
  if (!ledger) {
    ctx.blockers.add('evidence-binding-mismatch')
    ctx.staleIds.add(record.evidenceId)
    return
  }
  checkLedgerBinding(record, ledger, ctx)
}

export function declarationState(
  finding: DeliveryFinding,
  declaration: Declaration,
  record: DeliveryEvaluationRecord,
): DeclarationAssessment {
  let reason = 'pending_confirmation'
  if (declaration.geometrySha256 !== record.geometrySha256) reason = 'fingerprint_changed'
  else if (!sameStampSet(declaration.revisions, record.resources)) reason = 'revision_changed'
  else if (declaration.ruleVersion !== record.ruleVersion) reason = 'rule_version_changed'
  else if (stable(declaration.locator) !== stable(finding.locator)) reason = 'locator_changed'
  return {
    findingId: finding.findingId,
    state: reason === 'pending_confirmation' ? 'declared_pending' : 'stale',
    reason,
    declaration,
  }
}
