import { isRecord } from '../../contracts/dynamic.js'
import { renderStructured } from '../../surfaces/core/render.js'
import type { ModelingOpBinding } from './execute.js'

export const render = renderStructured

const MAX_ITEMS = 32
const MAX_TEXT = 160
const PATH_PATTERNS = [
  /[A-Za-z]:[\\/][^\s"'<>|]*/g,
  /\\\\[^\s"'<>|]+/g,
  /(^|[\s("'=])\/[^\s"'<>|]+/g,
]
const SECRET_PATTERN =
  /\b(?:sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,}|(?:api[_-]?key|token|password|secret)\s*[:=]\s*\S+)/gi

function isModelingReceipt(value: unknown, legal: readonly string[]): boolean {
  return (
    isRecord(value) &&
    value.version === 1 &&
    typeof value.op === 'string' &&
    legal.includes(value.op)
  )
}

function safeText(value: unknown, max = MAX_TEXT): string | null {
  if (typeof value !== 'string') return null
  let text = value
  for (const pattern of PATH_PATTERNS) {
    text = text.replace(pattern, (match, prefix: unknown) => {
      void match
      return (typeof prefix === 'string' ? prefix : '') + '[path]'
    })
  }
  text = text.replace(SECRET_PATTERN, '[secret]')
  return text.length > max ? text.slice(0, max) + '…' : text
}

function safeCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function safeActor(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null
  const id = safeText(value.id, 80)
  const role = value.role === 'main' || value.role === 'sub' ? value.role : null
  return id === null || role === null ? null : { id, role }
}

function safeList(value: unknown, max: number, limit = MAX_TEXT): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const entry of value.slice(0, max)) {
    const text = safeText(entry, limit)
    if (text !== null) out.push(text)
  }
  return out
}

function projectState(task: Record<string, unknown>): Record<string, unknown> | null {
  if (!isRecord(task.state)) return null
  const state = task.state
  return {
    done: state.done === true,
    stale_done: state.stale_done === true,
    stale_reasons: safeList(state.stale_reasons, MAX_ITEMS, 40),
    blocked: state.blocked === true,
    needs_recovery: state.needs_recovery === true,
    unmet_children: safeList(state.unmet_children, MAX_ITEMS, 80),
  }
}

function projectProgress(task: Record<string, unknown>): Record<string, unknown> | null {
  if (!isRecord(task.progress)) return null
  const progress = task.progress
  return {
    note: safeText(progress.note),
    percent: safeCount(progress.percent),
    at: safeCount(progress.at),
    actor: safeActor(progress.actor),
  }
}

function projectBudget(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null
  if (value.kind !== 'hard' && value.kind !== 'planned') return null
  return {
    kind: value.kind,
    metric: safeText(value.metric, 80),
    unit: safeText(value.unit, 40),
    scope: safeText(value.scope, 80),
    limit:
      typeof value.limit === 'number' && Number.isFinite(value.limit) && value.limit >= 0
        ? value.limit
        : null,
    source: safeText(value.source),
  }
}

function projectRequirements(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null
  const budgets: Array<Record<string, unknown>> = []
  if (Array.isArray(value.budgets)) {
    for (const entry of value.budgets.slice(0, MAX_ITEMS)) {
      const budget = projectBudget(entry)
      if (budget) budgets.push(budget)
    }
  }
  return {
    goal: safeText(value.goal),
    constraints: safeText(value.constraints),
    delivery: safeText(value.delivery),
    acceptance: safeText(value.acceptance),
    parameters: safeText(value.parameters),
    budgets,
  }
}

function projectAcceptance(task: Record<string, unknown>): Record<string, unknown> | null {
  if (!isRecord(task.acceptance)) return null
  const acceptance = task.acceptance
  return {
    version: safeCount(acceptance.version),
    source:
      acceptance.source === 'user-request' || acceptance.source === 'main-decision'
        ? acceptance.source
        : null,
    criteria: safeList(acceptance.criteria, MAX_ITEMS),
    requirements: projectRequirements(acceptance.requirements),
  }
}

function projectEvidenceList(task: Record<string, unknown>): Array<Record<string, unknown>> {
  if (!Array.isArray(task.evidence)) return []
  const out: Array<Record<string, unknown>> = []
  for (const entry of task.evidence.slice(0, MAX_ITEMS)) {
    if (!isRecord(entry)) continue
    out.push({
      id: safeText(entry.id, 80),
      kind: safeText(entry.kind, 40),
      reference: safeText(entry.reference),
      rule_version: safeText(entry.rule_version, 80),
      acceptance_version: safeCount(entry.acceptance_version),
      coverage:
        entry.coverage === 'complete' ||
        entry.coverage === 'partial' ||
        entry.coverage === 'unavailable'
          ? entry.coverage
          : null,
      fresh: entry.fresh === true,
      stale_reasons: safeList(entry.stale_reasons, MAX_ITEMS, 40),
    })
  }
  return out
}

function projectCompletion(task: Record<string, unknown>): Record<string, unknown> | null {
  if (!isRecord(task.completion)) return null
  const completion = task.completion
  return {
    acceptance_version: safeCount(completion.acceptance_version),
    evidence_ids: safeList(completion.evidence_ids, MAX_ITEMS, 80),
    at: safeCount(completion.at),
    actor: safeActor(completion.actor),
  }
}

function taskSummary(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value) || !isRecord(value.domain)) return null
  const task = value.domain.task
  if (!isRecord(task)) return null
  const id = safeText(task.id, 80)
  if (id === null) return null
  return {
    id,
    state: projectState(task),
    progress: projectProgress(task),
    acceptance: projectAcceptance(task),
    evidence: projectEvidenceList(task),
    completion: projectCompletion(task),
  }
}

/** 新建模回执用安全渲染；旧 envelope/PlanReceipt 保持原呈现。 */
export function renderOpValue(
  args: unknown,
  value: unknown,
  modeling: ModelingOpBinding,
  legal: readonly string[],
): unknown {
  if (!isModelingReceipt(value, legal)) return renderStructured(args, value)
  const rendered = modeling.render(value)
  const blocks = Array.isArray(rendered) ? rendered : [rendered]
  const summary = taskSummary(value)
  if (!summary) return blocks
  return [...blocks, { type: 'text', text: JSON.stringify({ task: summary }) }]
}
