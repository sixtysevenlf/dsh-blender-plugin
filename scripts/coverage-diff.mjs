#!/usr/bin/env node
/** Resolve the base once, run diff-cover against it, then evaluate the gate. */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

function fail(message) {
  console.error('coverage-diff: ' + message)
  process.exit(1)
}

const base = spawnSync(process.execPath, [path.join(HERE, 'coverage-base.mjs'), '--require'], {
  cwd: ROOT,
  encoding: 'utf8',
})
if (base.status !== 0) fail((base.stderr || '').trim() || 'no coverage base')
const commit = (base.stdout || '').trim().split('\n').pop()
if (!commit) fail('coverage-base returned no commit')

const python = process.env.PYTHON ?? 'python'
const diff = spawnSync(
  python,
  [
    '-m',
    'diff_cover.diff_cover_tool',
    'coverage/cobertura-coverage.xml',
    '--compare-branch=' + commit,
    '--json-report',
    'coverage/diff-cover.json',
  ],
  { cwd: ROOT, stdio: 'inherit', env: process.env },
)
if (diff.error) fail('diff-cover failed to start: ' + diff.error.message)
if (diff.status !== 0) fail('diff-cover exited ' + diff.status)

const check = spawnSync(process.execPath, [path.join(HERE, 'check-coverage.mjs')], {
  cwd: ROOT,
  stdio: 'inherit',
  env: process.env,
})
process.exit(typeof check.status === 'number' ? check.status : 1)
