#!/usr/bin/env node
/**
 * scripts/coverage-base.mjs — the only place that resolves the diff-coverage base.
 *
 * COVERAGE_BASE_REF wins when set; otherwise the merge-base with origin/main is
 * used. A missing base is diagnostic by default and fatal with --require.
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const requireBase = process.argv.includes('--require')

function run(args) {
  return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' })
}

function resolveRef(ref) {
  if (!ref) return null
  const verify = run(['rev-parse', '--verify', '--quiet', ref + '^{commit}'])
  if (verify.status !== 0) return null
  return (verify.stdout || '').trim() || null
}

const configured = (process.env.COVERAGE_BASE_REF || '').trim()
let ref = configured
let source = 'COVERAGE_BASE_REF'
if (!ref) {
  source = 'merge-base origin/main HEAD'
  const merge = run(['merge-base', 'origin/main', 'HEAD'])
  if (merge.status === 0) ref = (merge.stdout || '').trim()
}

const commit = resolveRef(ref)
if (commit) {
  console.log(commit)
  process.exit(0)
}

console.error(
  'coverage-base: no usable base (' +
    source +
    ')' +
    (configured ? ' for COVERAGE_BASE_REF=' + configured : '') +
    '; set COVERAGE_BASE_REF or fetch origin/main',
)
process.exit(requireBase ? 1 : 0)
