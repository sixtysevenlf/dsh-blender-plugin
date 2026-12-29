import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_VALIDATION,
} from '#shared/protocol/tool-surface.generated.js'

const families: Record<string, string> = {
  task: 'tasks',
  gn: 'nodes',
  effect: 'modifiers',
  modifier: 'modifiers',
  evaluate: 'evaluation',
  observe: 'observe',
  mesh: 'mesh',
  sculpt: 'sculpt',
  join: 'join',
  shape: 'shape',
  surface: 'surface',
}

function family(op: string) {
  const stem = op.slice('modeling_'.length).split('_')[0]
  if (Object.hasOwn(families, stem)) return families[stem]
  if (/^modeling_(?:box|cylinder|prism|loft|stack)_create$/.test(op)) return 'primitives'
  if (/^modeling_(?:bevel_add|bevel_set|boolean_add)$/.test(op)) return 'modifiers'
  return 'geometry'
}

function persistence(schema: unknown): string[] {
  const record = schema as { properties: { persistence?: { const?: string; enum?: string[] } } }
  const field = record.properties.persistence
  if (!field) return []
  return field.const ? [field.const] : [...(field.enum ?? [])]
}

/** The caller must pass the intersection of installed and currently granted operations. */
export function modelingDirectory(allowed: readonly string[], requested?: string) {
  const exposed = new Set(allowed)
  const actions = MODELING_ACTION_DESCRIPTORS.filter(
    (row) => exposed.has(row.op) && (requested === undefined || row.op === requested),
  ).map((row) => {
    const input = MODELING_ACTION_VALIDATION[row.op]
    return {
      op: row.op,
      family: family(row.op),
      summary: row.summary,
      tier: row.tier,
      effect: row.effect,
      requires_session: row.owner === 'P',
      requires_write_scope: row.owner === 'P' && row.effect === 'write',
      persistence: persistence(input),
      ...(requested === undefined
        ? {}
        : { input: structuredClone(input), errors: [...row.errors], roles: [...row.roles] }),
    }
  })
  return {
    family: 'modeling',
    usage:
      'op 与 modeling 放在同一层，场景动作另传 session_id。用 op="catalog" 和 args={"family":"modeling","op":"动作名"} 查询完整参数。',
    actions,
  }
}

export function modelingHelp(ops: readonly string[]) {
  const groups = new Map<string, string[]>()
  for (const row of modelingDirectory(ops).actions) {
    const bucket = groups.get(row.family) ?? []
    bucket.push(row.op)
    groups.set(row.family, bucket)
  }
  if (!groups.size) return ''
  return [
    '建模动作采用顶层 op 和同级 modeling，场景动作另传 session_id。',
    '查询参数使用 op="catalog" 和 args={"family":"modeling","op":"动作名"}。',
    ...[...groups].map(([group, names]) => `${group}  ${names.join(' / ')}`),
  ].join('\n')
}
