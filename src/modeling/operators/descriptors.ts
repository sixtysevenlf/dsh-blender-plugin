/**
 * 账本控制动作注册与 Operator 投影：按生成 MODELING_ACTION_DESCRIPTORS 的 H/host-local 条目
 * 与 actions.ts 已实现 handler 集合逐项注册，不维护第二份权威表，也不暴露未来未实现动作。
 * 注册与每次调用都经 selectors.taskActions；关闭时不注册、不调用 withSession、不打开账本库。
 */
import { MODELING_ACTION_DESCRIPTORS } from '#shared/protocol/tool-surface.generated.js'
import type { OperatorSelectors } from '../rollout.js'
import {
  createTaskActionHandlers,
  type TaskActionOp,
  type TaskActionPresenter,
  type WithTaskSession,
} from '../tasks/actions.js'
import { LedgerEventError } from '../tasks/schema.js'
import { LedgerRejectionError, LedgerServiceError } from '../tasks/service.js'
import type {
  AcceptanceVersion,
  DerivedEvidence,
  DerivedTask,
  TaskRequirements,
} from '../tasks/types.js'
import type {
  OperatorArtifact,
  OperatorContext,
  OperatorDomainFailure,
  OperatorDomainResult,
  OperatorHandler,
  OperatorRegistry,
  OperatorRole,
} from './types.js'

function copyRequirements(requirements: TaskRequirements): TaskRequirements {
  return {
    goal: requirements.goal,
    constraints: requirements.constraints,
    delivery: requirements.delivery,
    acceptance: requirements.acceptance,
    parameters: requirements.parameters,
    budgets: requirements.budgets.map((budget) => ({
      kind: budget.kind,
      metric: budget.metric,
      unit: budget.unit,
      scope: budget.scope,
      limit: budget.limit,
      source: budget.source,
    })),
  }
}

function projectEvidence(entry: DerivedEvidence) {
  return {
    id: entry.id,
    kind: entry.kind,
    reference: entry.ref,
    content_sha256: entry.digest,
    revision_vector: entry.resources.map((stamp) => ({
      id: stamp.resourceId,
      revision: stamp.revision,
      ...(stamp.kind === undefined ? {} : { kind: stamp.kind }),
      ...(stamp.generation === undefined ? {} : { generation: stamp.generation }),
    })),
    rule_version: entry.ruleVersion,
    acceptance_version: entry.acceptanceVersion,
    coverage: entry.coverage ?? null,
    fresh: entry.fresh,
    stale_reasons: [...entry.staleReasons],
  }
}

function projectAcceptance(acceptance: AcceptanceVersion) {
  return {
    version: acceptance.version,
    criteria: [...acceptance.criteria],
    source: acceptance.source,
    reason: acceptance.reason,
    parent_version: acceptance.parentVersion,
    ...(acceptance.requirements === undefined
      ? {}
      : { requirements: copyRequirements(acceptance.requirements) }),
    ...(acceptance.sourceText === undefined ? {} : { source_text: acceptance.sourceText }),
  }
}

function projectTask(task: DerivedTask, role: OperatorRole) {
  const restricted = role === 'sub'
  return {
    id: task.id,
    parent_id: restricted ? null : task.parentId,
    root_id: restricted ? (task.rootId === task.id ? task.id : null) : task.rootId,
    order: task.order,
    title: task.title,
    required: task.required,
    acceptance_version: task.acceptance.version,
    requirements: task.acceptance.requirements
      ? copyRequirements(task.acceptance.requirements)
      : null,
    acceptance: projectAcceptance(task.acceptance),
    state: {
      done: task.done,
      stale_done: task.staleDone,
      stale_reasons: [...task.staleReasons],
      blocked: task.blocked,
      needs_recovery: task.needsRecovery,
      unmet_children: restricted ? [] : [...task.unmetChildren],
    },
    assignee: task.assignee ? { id: task.assignee.id, role: task.assignee.role } : null,
    progress: task.progress
      ? {
          note: task.progress.note,
          percent: task.progress.percent,
          at: task.progress.at,
          actor: { id: task.progress.actor.id, role: task.progress.actor.role },
        }
      : null,
    completion: task.completion
      ? {
          acceptance_version: task.completion.acceptanceVersion,
          evidence_ids: [...task.completion.evidenceIds],
          at: task.completion.at,
          actor: { id: task.completion.actor.id, role: task.completion.actor.role },
        }
      : null,
    evidence: task.evidence.map(projectEvidence),
  }
}

const BLOCKED_REASONS = new Set([
  'blocked',
  'needs-recovery',
  'children-not-fresh',
  'not-completed',
])

function rejectionCode(op: TaskActionOp, error: LedgerRejectionError): string {
  if (
    op === 'modeling_task_complete' &&
    error.reasons.some((reason) => BLOCKED_REASONS.has(reason))
  ) {
    return 'modeling_task_blocked'
  }
  return 'modeling_evidence_missing'
}

function serviceCode(op: TaskActionOp, code: string): string {
  switch (code) {
    case 'unknown-actor':
      return 'caller_identity_required'
    case 'forbidden':
    case 'not-assigned':
    case 'parent-mismatch':
      return 'scope_forbidden'
    case 'task-not-found':
    case 'parent-not-found':
      return 'modeling_task_missing'
    case 'invalid-provider':
      return op === 'modeling_task_evidence' || op === 'modeling_task_complete'
        ? 'modeling_evidence_missing'
        : 'invalid_params'
    default:
      return 'invalid_params'
  }
}

function mappedErrorCode(op: TaskActionOp, error: unknown): string | null {
  if (error instanceof LedgerRejectionError) return rejectionCode(op, error)
  if (error instanceof LedgerServiceError) return serviceCode(op, error.code)
  if (error instanceof LedgerEventError) return 'invalid_params'
  return null
}

function failureResult(code: string): OperatorDomainResult {
  const detail: OperatorDomainFailure = {
    code,
    scene_changed: false,
    recovery: 'rejected_before_write',
  }
  return { ok: false, committed: false, failure: detail }
}

const presenter: TaskActionPresenter = {
  read(task, role) {
    return {
      ok: true,
      complete: true,
      targets: [{ task_id: task.id, acceptance_version: task.acceptance.version }],
      task: projectTask(task, role),
    }
  },
  write(
    task: DerivedTask,
    role: OperatorRole,
    targetVersion: number,
    affectedVersion: number,
    artifacts?: OperatorArtifact[],
  ) {
    return {
      ok: true,
      committed: true,
      targets: [{ task_id: task.id, acceptance_version: targetVersion }],
      affected: [{ task_id: task.id, acceptance_version: affectedVersion }],
      task: projectTask(task, role),
      ...(artifacts ? { artifacts } : {}),
    }
  },
  failure: failureResult,
  errorCode: mappedErrorCode,
}

function guardedHandler(handler: OperatorHandler, selectors: OperatorSelectors): OperatorHandler {
  return (args: Readonly<Record<string, unknown>>, context: OperatorContext) =>
    selectors.taskActions(
      () => presenter.failure('invalid_params'),
      () => handler(args, context),
    )
}

export function registerTaskActions(
  registry: OperatorRegistry,
  selectors: OperatorSelectors,
  withSession: WithTaskSession,
): void {
  selectors.taskActions(
    () => undefined,
    () => {
      const handlers = createTaskActionHandlers(withSession, presenter)
      for (const descriptor of MODELING_ACTION_DESCRIPTORS) {
        if (descriptor.owner !== 'H' || descriptor.tier !== 'host-local') continue
        if (!Object.hasOwn(handlers, descriptor.op)) continue
        const handler = handlers[descriptor.op as TaskActionOp]
        registry.register(descriptor.op, guardedHandler(handler, selectors))
      }
    },
  )
}
