import { isRecord } from './dynamic.js'

// Only instructions produced by the shape formulas or catalog are eligible. The raw
// formulas, user-provided fields, action identity and artifact digests stay unchanged.
const token = /\bshape_(?:draft_check|draft|plan|help)\b/g
const invocation =
  /(op\s*=\s*["'])(modeling_shape_(?:draft_check|draft|plan|help))(["']\s*,\s*)args(?=\s*=)/g
const fields = new Set(['steps', 'iteration', 'ops', 'draft_stage', 'next', 'tables'])

function instructions(text: string, active: ReadonlySet<string>): string {
  const result = text.replace(token, (old) => {
    const next = 'modeling_' + old
    return active.has(next) ? next : old
  })
  return result.replace(invocation, '$1$2$3modeling')
}

function guidePart(value: unknown, active: ReadonlySet<string>): unknown {
  if (typeof value === 'string') return instructions(value, active)
  if (Array.isArray(value)) return value.map((item) => guidePart(item, active))
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, x]) => [key, guidePart(x, active)]))
}

export function shapeGuidance(op: unknown, value: unknown, names: readonly string[]): unknown {
  if (typeof op !== 'string' || !isRecord(value) || !names.length) return value
  const active = new Set(names.filter((name) => name.startsWith('modeling_shape_')))
  if (!active.size) return value
  const out = { ...value }
  if (op === 'catalog' && value.ok === true && value.op === 'catalog') {
    const guide =
      value.handoff === true || typeof value.class === 'string' || typeof value.classes === 'number'
    if (typeof value.text === 'string') {
      out.text = guide
        ? instructions(value.text, active)
        : value.text
            .split('\n')
            .map((line) =>
              /骨架|shape_draft\s*→|op\s*=\s*["']shape_/.test(line)
                ? instructions(line, active)
                : line,
            )
            .join('\n')
    }
    if (Array.isArray(value.detail))
      out.detail = value.detail.map((row) =>
        isRecord(row) && typeof row.skeleton === 'string'
          ? { ...row, skeleton: instructions(row.skeleton, active) }
          : row,
      )
    return out
  }
  if (!['shape_draft', 'shape_plan', 'shape_help'].includes(op.replace(/^modeling_/, '')))
    return value
  for (const field of fields) {
    if (Object.hasOwn(value, field)) out[field] = guidePart(value[field], active)
  }
  return out
}

export function shapePlanPresentation(op: string, raw: unknown, names: readonly string[]): unknown {
  if (
    !names.some((name) => name.startsWith('modeling_shape_')) ||
    !['catalog', 'shape_draft', 'shape_plan', 'shape_help'].includes(op)
  )
    return raw
  if (typeof raw !== 'string') return shapeGuidance(op, raw, names)
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || parsed.ok === false) return raw
    return JSON.stringify(shapeGuidance(op, parsed, names))
  } catch {
    return raw
  }
}
