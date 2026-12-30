/**
 * Migrated scene-action readiness and gating: group generated P descriptors by
 * their published category, verify the real Python migration modules and their
 * algorithm dependencies exist, and gate each slice through rollout selectors.
 * Comments, strings and single-quoted literals never stand in for real routes.
 */
import path from 'node:path'
import { isGraphModelingOp } from '../../contracts/modeling-op.js'
import { MODELING_ACTION_DESCRIPTORS } from '#shared/protocol/tool-surface.generated.js'
import type { WorkflowSelectors } from '../rollout.js'
import { isEffectOp, isImmediateOp, isJoinOp, isMeshFixOp, isSculptOp } from './migration-input.js'
import { actionDescriptor, isCreationOp } from './registry.js'

interface DescriptorRow {
  readonly op: string
  readonly owner: string
  readonly tier: string
  readonly effect: string
}

export type MigrationCategory = 'effect' | 'immediate' | 'join' | 'mesh' | 'sculpt'

const DESCRIPTORS = MODELING_ACTION_DESCRIPTORS as unknown as readonly DescriptorRow[]
const isKernelP = (entry: DescriptorRow): boolean =>
  entry.owner === 'P' && entry.tier === 'blender-session'
function semanticMigrationCategory(op: string): MigrationCategory | null {
  if (isEffectOp(op)) return 'effect'
  if (isJoinOp(op)) return 'join'
  if (isMeshFixOp(op)) return 'mesh'
  if (isSculptOp(op)) return 'sculpt'
  if (isImmediateOp(op)) return 'immediate'
  return null
}
const MIGRATION_OPS = DESCRIPTORS.filter(
  (entry) =>
    isKernelP(entry) &&
    (entry.effect === 'read' || entry.effect === 'write') &&
    semanticMigrationCategory(entry.op) !== null,
).map((entry) => entry.op)
const MIGRATION_SET = new Set<string>(MIGRATION_OPS)

/** Classify migrated P actions by explicit semantics plus generated descriptors only. */
export function migrationCategoryOf(op: string): MigrationCategory | null {
  if (!MIGRATION_SET.has(op)) return null
  return semanticMigrationCategory(op)
}

export interface KernelOpGroups {
  readonly base: string[]
  readonly evaluation: string[]
  readonly graph: string[]
  readonly primitive: string[]
  readonly effect: string[]
  readonly join: string[]
  readonly mesh: string[]
  readonly sculpt: string[]
}

export function partitionKernelOps(ops: readonly string[]): KernelOpGroups {
  const groups: {
    base: string[]
    evaluation: string[]
    graph: string[]
    primitive: string[]
    effect: string[]
    join: string[]
    mesh: string[]
    sculpt: string[]
  } = {
    base: [],
    evaluation: [],
    graph: [],
    primitive: [],
    effect: [],
    join: [],
    mesh: [],
    sculpt: [],
  }
  for (const op of ops) {
    if (op === 'modeling_evaluate') {
      groups.evaluation.push(op)
      continue
    }
    if (isCreationOp(op)) {
      groups.primitive.push(op)
      continue
    }
    if (isGraphModelingOp(op)) {
      groups.graph.push(op)
      continue
    }
    const category = migrationCategoryOf(op)
    if (category === null) groups.base.push(op)
    else if (category === 'immediate') groups.primitive.push(op)
    else groups[category].push(op)
  }
  return groups
}

/** Re-evaluate every slice selector on each call while preserving generated order. */
export function filterGatedKernelOps(
  ops: readonly string[],
  workflow: WorkflowSelectors,
): string[] {
  const groups = partitionKernelOps(ops)
  const enabled = new Set<string>([
    ...groups.base,
    ...workflow.evaluationEvidence(
      () => [],
      () => groups.evaluation,
    ),
    ...workflow.graphActions(
      () => [],
      () => groups.graph,
    ),
    ...workflow.primitiveActions(
      () => [],
      () => groups.primitive,
    ),
    ...workflow.effectActions(
      () => [],
      () => groups.effect,
    ),
    ...workflow.joinActions(
      () => [],
      () => groups.join,
    ),
    ...workflow.meshActions(
      () => [],
      () => groups.mesh,
    ),
    ...workflow.sculptActions(
      () => [],
      () => groups.sculpt,
    ),
  ])
  return ops.filter((op) => enabled.has(op))
}

const CATEGORY_MODULES: Record<
  MigrationCategory,
  { readonly module: string; readonly routing: string; readonly deps: readonly string[] }
> = {
  effect: {
    module: 'actions/protected_effects.py',
    routing: 'protected_effects',
    deps: ['effects/__init__.py', 'effects/spec.py', 'effects/args.py', 'effects/handlers.py'],
  },
  immediate: {
    module: 'actions/protected_immediate.py',
    routing: 'protected_immediate',
    deps: [
      'immediate/__init__.py',
      'immediate/common.py',
      'immediate/primitives.py',
      'immediate/cut.py',
      'immediate/finish.py',
      'immediate/mesh_ops.py',
      'immediate/compensation.py',
    ],
  },
  join: {
    module: 'actions/protected_join.py',
    routing: 'protected_join',
    deps: ['immediate/__init__.py', 'immediate/join.py'],
  },
  mesh: {
    module: 'actions/protected_adapters.py',
    routing: 'protected_adapters',
    deps: ['adapters/mesh_fix.py', 'adapters/sculpt.py', '../kernel/kit.py'],
  },
  sculpt: {
    module: 'actions/protected_adapters.py',
    routing: 'protected_adapters',
    deps: ['adapters/mesh_fix.py', 'adapters/sculpt.py', '../kernel/kit.py'],
  },
}

const PYTHON_IDENTIFIER = /[A-Za-z0-9_]/

function skipPythonQuoted(text: string, index: number): number {
  const triple = text.startsWith('"""', index)
    ? '"""'
    : text.startsWith("'''", index)
      ? "'''"
      : null
  if (triple) {
    let i = index + 3
    while (i < text.length && !text.startsWith(triple, i)) {
      if (text[i] === '\\') i += 1
      i += 1
    }
    return i < text.length ? i + 3 : text.length
  }
  const quote = text[index]
  if (quote !== '"' && quote !== "'") return index
  let i = index + 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === quote) return i + 1
    if (ch === '\n') return i
    i += 1
  }
  return i
}

function stripPythonCommentsAndStrings(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '#') {
      while (i < text.length && text[i] !== '\n') i += 1
      continue
    }
    const skipped = skipPythonQuoted(text, i)
    if (skipped > i) {
      out += ' '
      i = skipped
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function findTopLevelAssignment(text: string, name: string, opener: '(' | '{'): number | null {
  let i = 0
  let depth = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '#') {
      while (i < text.length && text[i] !== '\n') i += 1
      continue
    }
    const skipped = skipPythonQuoted(text, i)
    if (skipped > i) {
      i = skipped
      continue
    }
    if (depth === 0 && text.startsWith(name, i)) {
      const previous = i > 0 ? text[i - 1] : ''
      const following = text[i + name.length] ?? ''
      if (!PYTHON_IDENTIFIER.test(previous) && !PYTHON_IDENTIFIER.test(following)) {
        let j = i + name.length
        while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j += 1
        if (text[j] === '=') {
          j += 1
          while (
            j < text.length &&
            (text[j] === ' ' || text[j] === '\t' || text[j] === '\r' || text[j] === '\n')
          ) {
            j += 1
          }
          if (text[j] === opener) return j
        }
      }
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1)
    i += 1
  }
  return null
}

function skipPythonLayout(text: string, index: number): number {
  let i = index
  while (i < text.length) {
    const ch = text[i]
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1
      continue
    }
    if (ch === '#') {
      while (i < text.length && text[i] !== '\n') i += 1
      continue
    }
    break
  }
  return i
}

function readPythonDoubleQuoted(
  text: string,
  index: number,
): { value: string; next: number } | null {
  if (text[index] !== '"') return null
  let i = index + 1
  let value = ''
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\') {
      const next = text[i + 1]
      if (next === '"' || next === '\\') {
        value += next
        i += 2
        continue
      }
      return null
    }
    if (ch === '"') return { value, next: i + 1 }
    if (ch === '\n' || ch === '\r') return null
    value += ch
    i += 1
  }
  return null
}

function parsePythonStringTuple(text: string, name: string): string[] | null {
  const start = findTopLevelAssignment(text, name, '(')
  if (start === null) return null
  const values: string[] = []
  let i = skipPythonLayout(text, start + 1)
  if (text[i] === ')') return values
  for (;;) {
    i = skipPythonLayout(text, i)
    const parsed = readPythonDoubleQuoted(text, i)
    if (!parsed) return null
    values.push(parsed.value)
    i = skipPythonLayout(text, parsed.next)
    if (text[i] === ',') {
      i = skipPythonLayout(text, i + 1)
      if (text[i] === ')') return values
      continue
    }
    if (text[i] === ')') return values
    return null
  }
}

function parsePythonStringDict(text: string, name: string): Record<string, string> | null {
  const start = findTopLevelAssignment(text, name, '{')
  if (start === null) return null
  const out: Record<string, string> = {}
  let i = skipPythonLayout(text, start + 1)
  if (text[i] === '}') return out
  for (;;) {
    i = skipPythonLayout(text, i)
    const key = readPythonDoubleQuoted(text, i)
    if (!key || Object.hasOwn(out, key.value)) return null
    i = skipPythonLayout(text, key.next)
    if (text[i] !== ':') return null
    i = skipPythonLayout(text, i + 1)
    const value = readPythonDoubleQuoted(text, i)
    if (!value || (value.value !== 'read' && value.value !== 'write')) return null
    out[key.value] = value.value
    i = skipPythonLayout(text, value.next)
    if (text[i] === ',') {
      i = skipPythonLayout(text, i + 1)
      if (text[i] === '}') return out
      continue
    }
    if (text[i] === '}') return out
    return null
  }
}

const PROTECTED_EXECUTE =
  /\bdef\s+execute\s*\(\s*op\s*,\s*value\s*,\s*trusted\s*,\s*\*\s*,\s*scene\s*=\s*None\s*\)/
const MIGRATION_EXECUTE = /\bdef\s+execute\s*\(\s*op\s*,\s*value\s*,\s*trusted\b/
const ROUTE_MARKERS = ['from . import migration'] as const
const MIGRATION_CALL = /\bmigration\s*\.\s*execute\s*\(\s*op\s*,\s*value\s*,\s*trusted\s*\)/
const KIT_API = /\bdef\s+api_optional\s*\(/

function categoryInstalled(
  category: MigrationCategory,
  domain: string,
  migrationCode: string,
  exists: (file: string) => boolean,
  readText: (file: string) => string,
): boolean {
  const spec = CATEGORY_MODULES[category]
  let ok = true
  const route = new RegExp('\\b' + spec.routing + '\\s*\\.\\s*execute\\s*\\(')
  if (!route.test(migrationCode)) ok = false
  if (ok) {
    const modulePath = path.resolve(domain, spec.module)
    if (!exists(modulePath)) ok = false
    else {
      try {
        const source = stripPythonCommentsAndStrings(readText(modulePath))
        if (!PROTECTED_EXECUTE.test(source)) ok = false
      } catch {
        ok = false
      }
    }
  }
  if (ok) {
    for (const relative of spec.deps) {
      const depPath = path.resolve(domain, relative)
      if (!exists(depPath)) {
        ok = false
        break
      }
      if (relative === '../kernel/kit.py') {
        try {
          if (!KIT_API.test(stripPythonCommentsAndStrings(readText(depPath)))) {
            ok = false
            break
          }
        } catch {
          ok = false
          break
        }
      }
    }
  }
  return ok
}

/** Return only generated migrated P ops with real dispatch, routing, modules and dependencies. */
export function migrationImplementationOps(
  dispatchPath: string,
  text: string,
  exists: (file: string) => boolean,
  readText: (file: string) => string,
  ops: readonly string[],
): string[] {
  if (ops.length === 0) return []
  const domain = path.dirname(path.dirname(dispatchPath))
  const migrationPath = path.resolve(domain, 'actions/migration.py')
  if (!exists(migrationPath)) return []
  const dispatchCode = stripPythonCommentsAndStrings(text)
  if (!ROUTE_MARKERS.every((marker) => dispatchCode.includes(marker))) return []
  if (!MIGRATION_CALL.test(dispatchCode)) return []
  const implemented = parsePythonStringTuple(text, 'IMPLEMENTED_ACTIONS')
  const effects = parsePythonStringDict(text, 'EXPECTED_EFFECTS')
  if (!implemented || !effects) return []
  let migrationSource: string
  try {
    migrationSource = readText(migrationPath)
  } catch {
    return []
  }
  const migrationCode = stripPythonCommentsAndStrings(migrationSource)
  if (!MIGRATION_EXECUTE.test(migrationCode)) return []
  const ready = new Map<MigrationCategory, boolean>()
  const categoryReady = (category: MigrationCategory): boolean => {
    if (!ready.has(category))
      ready.set(category, categoryInstalled(category, domain, migrationCode, exists, readText))
    return ready.get(category) === true
  }
  const available = new Set(implemented)
  const out: string[] = []
  for (const op of ops) {
    const descriptor = actionDescriptor(op)
    if (!descriptor || descriptor.owner !== 'P' || descriptor.tier !== 'blender-session') continue
    if (descriptor.effect !== 'read' && descriptor.effect !== 'write') continue
    if (!available.has(op) || effects[op] !== descriptor.effect) continue
    const category = migrationCategoryOf(op)
    if (category === null || !categoryReady(category)) continue
    out.push(op)
  }
  return out
}
