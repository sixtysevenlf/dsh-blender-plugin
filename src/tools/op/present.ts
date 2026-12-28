import { isRecord } from '../../contracts/dynamic.js'
import { renderStructured } from '../../surfaces/core/render.js'
import type { ModelingOpBinding } from './execute.js'

export const render = renderStructured

const MAX_ITEMS = 32
const MAX_TEXT = 160
const SECRET_PATTERN =
  /\b(?:sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,}|(?:api[_-]?key|token|password|secret)\s*[:=]\s*\S+)/gi
const PATH_START = /[A-Za-z]:[\\/]|\\\\|\//g
const PATH_BEFORE = /[\s([{'=，。；：、（]/
const PATH_DELIMITERS = new Set('\n\r\t"\'<>|,;，；。：！？!?、')
const PATH_PLACEHOLDERS = ['[secret]', '[path]']
const PATH_EXTENSION = /^[^\s/\\]*\.[A-Za-z0-9]{1,8}$/

function pathStartBoundary(text: string, index: number): boolean {
  return index === 0 || PATH_BEFORE.test(text[index - 1] ?? '')
}

function scanPathTokenEnd(text: string, index: number, driveColon: number): number {
  let i = index
  while (i < text.length) {
    const ch = text[i] as string
    if (ch === ' ' || ch === '\t' || PATH_DELIMITERS.has(ch)) break
    if (ch === ':' && i !== driveColon) break
    if (ch === '[' && PATH_PLACEHOLDERS.some((p) => text.startsWith(p, i))) break
    i += 1
  }
  return i
}

function readPathToken(text: string, index: number): { start: number; end: number } | null {
  let i = index
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i += 1
  if (i >= text.length || PATH_DELIMITERS.has(text[i] as string)) return null
  if (PATH_PLACEHOLDERS.some((p) => text.startsWith(p, i))) return null
  const end = scanPathTokenEnd(text, i, -1)
  return end > i ? { start: i, end } : null
}

function findPathEnd(text: string, start: number): number {
  const drive = /^[A-Za-z]:[\\/]/.test(text.slice(start, start + 3))
  let end = scanPathTokenEnd(text, start, drive ? start + 1 : -1)
  let last = end
  while (end > start && end < text.length) {
    const token = readPathToken(text, end)
    if (!token) break
    const value = text.slice(token.start, token.end)
    if (value.includes('/') || value.includes('\\') || PATH_EXTENSION.test(value)) {
      last = token.end
    }
    end = token.end
  }
  return last
}

function redactPaths(text: string): string {
  let out = ''
  let kept = 0
  let search = 0
  while (search < text.length) {
    PATH_START.lastIndex = search
    const match = PATH_START.exec(text)
    if (!match) break
    const start = match.index
    search = start + 1
    if (!pathStartBoundary(text, start)) continue
    if (match[0] === '/' && (start + 1 >= text.length || /\s/.test(text[start + 1] as string))) {
      continue
    }
    const end = findPathEnd(text, start)
    if (end <= start) continue
    out += text.slice(kept, start) + '[path]'
    kept = end
    search = end
  }
  return out + text.slice(kept)
}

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
  const text = redactPaths(value.replace(SECRET_PATTERN, '[secret]'))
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

const MODELING_ARGS_GUIDANCE =
  'blender_op 提示：modeling 必须与 op 同级放在顶层参数；若在 args 中，请把 args.modeling 的内容移到顶层 modeling 并保留顶层 op；缺少时按 op 参数 schema 填写顶层 modeling。'

/** 仅对已启用建模回执的 invalid_params 且缺顶层 modeling 调用追加固定纠正说明。 */
function needsModelingArgsGuidance(args: unknown, value: unknown): boolean {
  if (!isRecord(args) || Object.hasOwn(args, 'modeling')) return false
  if (!isRecord(value) || value.ok !== false) return false
  return isRecord(value.failure) && value.failure.code === 'invalid_params'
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
  const guided = needsModelingArgsGuidance(args, value)
    ? [...blocks, { type: 'text', text: MODELING_ARGS_GUIDANCE }]
    : blocks
  const summary = taskSummary(value)
  if (!summary) return guided
  return [...guided, { type: 'text', text: JSON.stringify({ task: summary }) }]
}
