#!/usr/bin/env node
/**
 * scripts/checks/no-transitional-job.mjs — C 阶段过渡物回流守卫。
 *
 * Forbids the deleted /job aliases and legacy queue markers anywhere in the
 * tracked tree. `--self-test` exercises the matcher in memory; `--blocking`
 * runs the self-test first and then fails closed on any finding.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export const PATTERNS = [
  { rule: 'inputOp', regex: /\binputOp\b/ },
  { rule: 'submit-kill-alias', regex: /\braw\s*===\s*['"](?:submit|kill)['"]/ },
  { rule: 'surface-input', regex: /\b(?:payload|body|params)\.surface\b/ },
  { rule: 'legacy-queue-marker', regex: /\.legacy-queue-v1\b/ },
  { rule: 'legacy-import-marker', regex: /\.legacy-import-v1\b/ },
  { rule: 'restoreLegacyRow', regex: /\brestoreLegacyRow\b/ },
  { rule: 'importLedger', regex: /\bimportLedger\b/ },
]

const SKIP = [
  'openspec/',
  'CHANGELOG.md',
  'MIGRATIONS.md',
  'docs/planning/',
  'scripts/checks/no-transitional-job.mjs',
]

const TEXT = /\.(?:ts|mts|cts|js|mjs|cjs|json|md|py)$/

export function scanText(text) {
  const hits = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    for (const { rule, regex } of PATTERNS) {
      if (regex.test(lines[i])) hits.push({ rule, line: i + 1, text: lines[i].trim() })
    }
  }
  return hits
}

function selfTest() {
  const positives = [
    'ctx.payload.inputOp = raw',
    "if (raw === 'submit' || raw === 'kill') {}",
    'const surface = payload.surface',
    "marker = '.legacy-queue-v1'",
    "marker = '.legacy-import-v1'",
    'restoreLegacyRow(row)',
    'importLedger()',
  ]
  const negatives = [
    'const surface = new JobSurface(queue)',
    "if (op === 'start') {}",
    'surface handle(caller, payload)',
  ]
  for (const text of positives) {
    if (scanText(text).length === 0) throw new Error('self-test missed: ' + text)
  }
  for (const text of negatives) {
    if (scanText(text).length !== 0) throw new Error('self-test false positive: ' + text)
  }
  console.log('no-transitional-job: self-test OK')
}

function main() {
  const args = process.argv.slice(2)
  if (args.includes('--self-test')) {
    selfTest()
    return
  }
  if (!args.includes('--blocking')) {
    console.log('no-transitional-job: nothing to do (use --blocking or --self-test)')
    return
  }
  selfTest()
  const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split(/\r?\n/)
    .filter((file) => file && TEXT.test(file) && !SKIP.some((prefix) => file.startsWith(prefix)))
  let failed = 0
  for (const file of files) {
    let text
    try {
      text = fs.readFileSync(path.join(ROOT, file), 'utf8')
    } catch {
      continue
    }
    for (const hit of scanText(text)) {
      console.error(file + ':' + hit.line + ' [' + hit.rule + '] ' + hit.text)
      failed += 1
    }
  }
  if (failed) {
    console.error('no-transitional-job: ' + failed + ' transitional job reference(s) found')
    process.exit(1)
  }
  console.log('no-transitional-job: OK (' + files.length + ' files)')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
