#!/usr/bin/env node
// Doc/config port gate: the Gateway default moved from 9877 to 39877 in 3.1,
// and both retired defaults are replaced by 29877.
//
// 9877 and 39877 may only appear in tests, historical release notes, archived
// docs, and lines explicitly marked as historical (历史/historical). Everything
// a user is told today must use 29877, so a stray retired default is a
// documentation bug or a config regression, not a style choice.
//
// The add-on no longer listens on an inbound port in 3.1, so this gate only
// checks the Gateway port. Legacy 9876 mentions are reviewed by hand where
// they describe an old 3.0.x addon or a third-party MCP bridge.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const RETIRED_PORTS = ['9877', '39877']
const RETIRED_PORT_RES = RETIRED_PORTS.map((port) => new RegExp('(?<!\\d)' + port + '(?!\\d)'))
const SKIP_DIRS = new Set([
  '.git',
  '.dsh',
  '.dsh-ops',
  '.review-tmp',
  'node_modules',
  'lib',
  'coverage',
  'local-workspace',
  // The MiniMax Code adapter vendors dsh-blender-plugin v3.0.6, whose backend
  // default was 9877; it is version-locked historical material, not current docs.
  'mcode-adapter',
  'openspec',
  'tests',
  'docs/archive',
  'pytest-of-villa',
  'tmp',
  'temp',
])
const SKIP_FILES = new Set(['CHANGELOG.md', 'package-lock.json', 'scripts/check-ports.mjs'])
// Only explicitly labelled historical lines may keep a retired default in
// maintained docs. The file itself (notably MIGRATIONS.md) is still scanned.
const HISTORY_LINE = /(?:历史|historical)/i

function posix(p) {
  return p.split(path.sep).join('/')
}

function walk(root, rel, out) {
  const dir = path.join(root, rel)
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const next = posix(path.join(rel, entry.name))
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(next) || SKIP_DIRS.has(entry.name) || entry.name.startsWith('.venv'))
        continue
      walk(root, next, out)
    } else if (entry.isFile() && !SKIP_FILES.has(next)) {
      if (/[.](md|json|ts|mts|cts|js|mjs|cjs|py|txt|yml|yaml|sh|ps1)$/i.test(entry.name))
        out.push(next)
    }
  }
}

export function findLegacyPortReferences(root = DEFAULT_ROOT) {
  const files = []
  walk(root, '', files)
  const hits = []
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), 'utf8')
    text.split(/\r?\n/).forEach((line, index) => {
      if (HISTORY_LINE.test(line)) return
      if (RETIRED_PORT_RES.some((pattern) => pattern.test(line)))
        hits.push({ file, line: index + 1, text: line.trim() })
    })
  }
  return hits
}

function main() {
  const rootArg = process.argv.indexOf('--root')
  const root = rootArg >= 0 ? path.resolve(process.argv[rootArg + 1]) : DEFAULT_ROOT
  const hits = findLegacyPortReferences(root)
  if (hits.length === 0) {
    console.log('check-ports: PASS — no retired 9877/39877 default-port references outside history')
    return
  }
  console.error('check-ports: FAIL — retired 9877/39877 default-port references in current files:')
  for (const hit of hits) console.error('  ' + hit.file + ':' + hit.line + '  ' + hit.text)
  console.error('Replace them with 29877 (the current Gateway default).')
  process.exit(1)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
