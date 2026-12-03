#!/usr/bin/env node
/**
 * Process boundary check: every long-running child process starts through
 * `runtime/capabilities/process-supervisor.ts`.
 *
 *   node scripts/check-process-boundary.mjs --report    # list violations, exit 0
 *   node scripts/check-process-boundary.mjs --blocking  # exit 1 on violations
 *
 * Type-only imports of `node:child_process` are allowed. Five bounded
 * synchronous probes are listed exemptions; they may use execFileSync/spawnSync
 * but not the async spawn/execFile/exec family.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const SUPERVISOR = 'runtime/capabilities/process-supervisor.ts'

export const SYNC_PROBES = [
  'runtime/blender-detect.ts',
  'runtime/config/probe.ts',
  'runtime/catalog/logic.ts',
  'runtime/core/plan/ext-check.ts',
  'runtime/core/plan/ext-check-candidates.ts',
]

const SYNC_NAMES = new Set(['spawnSync', 'execFileSync', 'execSync'])
const ASYNC_NAMES = new Set(['spawn', 'execFile', 'exec', 'fork'])

function toPosix(value) {
  return value.split(path.sep).join('/')
}

function walk(dir, out = []) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.isFile() && full.endsWith('.ts')) out.push(full)
  }
  return out
}

/** Extract the value-imported names and whether a runtime dynamic import exists. */
export function childProcessImports(text) {
  const names = new Set()
  let dynamic = false
  // [^'"] stops at the first quoted module specifier, so a match cannot cross
  // an earlier import statement; multi-line named imports still fit.
  const importRe = /import\s+(type\s+)?[^'"]*from\s+['"]node:child_process['"]/g
  for (const match of text.matchAll(importRe)) {
    if (match[1]) continue // import type ...
    const statement = match[0]
    const clause = statement.slice(statement.indexOf('import') + 6, statement.indexOf('from'))
    const braces = /\{([\s\S]*?)\}/.exec(clause)
    if (braces) {
      for (const raw of braces[1].split(',')) {
        const item = raw.trim()
        if (!item || /^type\s/.test(item)) continue
        const name = item.split(/\s+as\s+/)[0].trim()
        if (name) names.add(name)
      }
      continue
    }
    const namespace = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(clause)
    if (namespace) {
      names.add('*:' + namespace[1])
      continue
    }
    const defaultName = clause.split(',')[0].trim()
    if (defaultName) names.add('default:' + defaultName)
  }
  const dynamicRe = /(typeof\s+)?import\s*\(\s*['"]node:child_process['"]\s*\)/g
  for (const match of text.matchAll(dynamicRe)) {
    if (!match[1]) {
      dynamic = true
      continue
    }
    // `typeof import('node:child_process').spawnSync` is a type-only name.
    const tail = text.slice(
      (match.index || 0) + match[0].length,
      (match.index || 0) + match[0].length + 40,
    )
    const member = /^\s*\.\s*([A-Za-z_$][\w$]*)/.exec(tail)
    if (member && (SYNC_NAMES.has(member[1]) || ASYNC_NAMES.has(member[1]))) names.add(member[1])
  }
  return { names: Array.from(names), dynamic }
}

function entryFor(root, file) {
  const rel = toPosix(path.relative(root, file))
  const text = fs.readFileSync(file, 'utf8')
  const { names, dynamic } = childProcessImports(text)
  if (rel === SUPERVISOR) return { rel, status: 'allowed', names, dynamic }
  if (names.length === 0 && !dynamic) return null
  const onlySync = names.length > 0 && names.every((name) => SYNC_NAMES.has(name))
  if (onlySync && SYNC_PROBES.includes(rel)) return { rel, status: 'exempt', names, dynamic }
  if (dynamic && SYNC_PROBES.includes(rel)) {
    // A bounded probe may load the namespace inside an async op and still only
    // call the sync family (ext-check.ts does this); async calls stay illegal.
    const asyncCall = /\.(?:spawn|execFile|exec|fork)\s*\(/.test(text)
    if (!asyncCall) {
      return { rel, status: 'exempt', names: ['dynamic-import'], dynamic }
    }
  }
  const effective = dynamic ? [...names, 'dynamic-import'] : names
  return { rel, status: 'violation', names: effective, dynamic }
}

/** Scan a repository root (or a fixture root) for process-boundary entries. */
export function scanProcessBoundary(root) {
  const runtime = path.join(root, 'runtime')
  const entries = []
  for (const file of [...walk(runtime), ...walk(path.join(root, 'src/cli'))]) {
    const entry = entryFor(root, file)
    if (entry) entries.push(entry)
  }
  entries.sort((a, b) => a.rel.localeCompare(b.rel))
  return {
    entries,
    violations: entries.filter((entry) => entry.status === 'violation'),
    exemptions: entries.filter((entry) => entry.status === 'exempt'),
  }
}

function main() {
  const args = new Set(process.argv.slice(2))
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const { entries, violations, exemptions } = scanProcessBoundary(root)
  for (const entry of entries) {
    if (entry.status === 'allowed') {
      console.log('ALLOWED ' + entry.rel)
      continue
    }
    const label = entry.status === 'exempt' ? 'EXEMPT' : 'VIOLATION'
    console.log(label + ' ' + entry.rel + ' [' + entry.names.join(', ') + ']')
  }
  console.log(
    'process-boundary: ' +
      String(violations.length) +
      ' violation(s), ' +
      String(exemptions.length) +
      ' exemption(s)',
  )
  if (args.has('--blocking') && violations.length > 0) process.exit(1)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
