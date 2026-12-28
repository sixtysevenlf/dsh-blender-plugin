/**
 * GN kernel readiness: verify the real Python GN handler modules and dependencies
 * exist, dispatch routes graph reads/writes, and the actual top-level
 * IMPLEMENTED_ACTIONS tuple / EXPECTED_EFFECTS dict are double-quoted literals
 * (comments and single-quoted strings cannot stand in for implemented ops).
 */
import path from 'node:path'
import { actionDescriptor } from './registry.js'

const GRAPH_DEPENDENCY_FILES = [
  'gn/__init__.py',
  'gn/actions.py',
  'gn/action_inputs.py',
  'gn/action_results.py',
  'gn/checkpoint_graph.py',
  'gn/guard.py',
  'gn/model.py',
  'gn/validation.py',
  'gn/catalog.py',
  'gn/graph.py',
  'gn/edit_nodes.py',
  'gn/edit_links.py',
  'gn/interface.py',
  'gn/edit_controls.py',
  'gn/evaluate.py',
  'gn/report.py',
  'gn/intents.py',
] as const
const GRAPH_ROUTE_MARKERS = [
  'from ..gn import actions',
  'from ..gn import guard',
  'actions.execute_read(',
  'guard.execute_write(',
] as const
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

export function graphImplementationOps(
  dispatchPath: string,
  text: string,
  exists: (file: string) => boolean,
  readText: (file: string) => string,
  ops: readonly string[],
): string[] {
  if (ops.length === 0) return []
  const domain = path.dirname(path.dirname(dispatchPath))
  if (!GRAPH_DEPENDENCY_FILES.every((relative) => exists(path.resolve(domain, relative)))) return []
  let actionsText: string
  let guardText: string
  try {
    actionsText = readText(path.resolve(domain, 'gn/actions.py'))
    guardText = readText(path.resolve(domain, 'gn/guard.py'))
  } catch {
    return []
  }
  if (!/def\s+execute_read\s*\(/.test(stripPythonCommentsAndStrings(actionsText))) return []
  if (!/def\s+execute_write\s*\(/.test(stripPythonCommentsAndStrings(guardText))) return []
  const code = stripPythonCommentsAndStrings(text)
  if (!GRAPH_ROUTE_MARKERS.every((marker) => code.includes(marker))) return []
  const implemented = parsePythonStringTuple(text, 'IMPLEMENTED_ACTIONS')
  const effects = parsePythonStringDict(text, 'EXPECTED_EFFECTS')
  if (!implemented || !effects) return []
  const available = new Set(implemented)
  for (const op of ops) {
    if (!available.has(op)) return []
    const descriptor = actionDescriptor(op)
    if (!descriptor || effects[op] !== descriptor.effect) return []
  }
  return [...ops]
}
