#!/usr/bin/env node
// @ts-check
// Coverage gate: single source of thresholds for the local gate and CI.
// Inputs: coverage/coverage-summary.json (vitest json-summary),
//         coverage/diff-cover.json (diff-cover --json-report),
//         coverage/python-coverage.json (pytest --cov-report=json).
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'))
const errorMessage = (error) => (error instanceof Error ? error.message : String(error))
const norm = (s) => s.replace(/\\/g, '/')
const fails = []
const rows = []

function check(name, actual, minimum, detail = '', precision = 2) {
  const ok = Number.isFinite(actual) && actual + 1e-9 >= minimum
  rows.push({
    name,
    actual: Number.isFinite(actual) ? Number(actual.toFixed(precision)) : null,
    minimum,
    ok,
    detail,
  })
  if (!ok) fails.push(name + ': ' + actual + ' < ' + minimum + (detail ? ' (' + detail + ')' : ''))
}

const thresholds = readJson('config/coverage-thresholds.json')
const baseline = readJson('config/coverage-baseline.json')

// 1) JavaScript global floor
const js = readJson('coverage/coverage-summary.json')
check('js.global.lines', js.total?.lines?.pct, thresholds.javascript.globalFloor.lines)
check('js.global.branches', js.total?.branches?.pct, thresholds.javascript.globalFloor.branches)
check('js.global.functions', js.total?.functions?.pct, thresholds.javascript.globalFloor.functions)

// 2) JavaScript changed logical lines, vs the resolved merge base
const diffPath = path.join(root, 'coverage/diff-cover.json')
const diff = fs.existsSync(diffPath) ? readJson('coverage/diff-cover.json') : { src_stats: {} }
let changed = 0,
  missing = 0
for (const stat of Object.values(diff.src_stats || {})) {
  changed += (stat.covered_lines?.length || 0) + (stat.violation_lines?.length || 0)
  missing += stat.violation_lines?.length || 0
}
if (!fs.existsSync(diffPath)) fails.push('diff-cover: coverage/diff-cover.json is missing')
const changedPct = changed ? ((changed - missing) / changed) * 100 : 100
if (changed) {
  check(
    'js.changedLines',
    changedPct,
    thresholds.javascript.changedLinesFloor.lines,
    changed +
      ' changed, ' +
      missing +
      ' missing; target ' +
      thresholds.javascript.changedLinesFloor.targetLines +
      '; +' +
      thresholds.javascript.changedLinesFloor.ratchetPerPr +
      '/PR (' +
      (thresholds.javascript.changedLinesFloor.ratchetMode || 'manual') +
      ')',
    3,
  )
} else {
  rows.push({
    name: 'js.changedLines',
    actual: null,
    minimum: thresholds.javascript.changedLinesFloor.lines,
    ok: true,
    detail: '0 changed, 0 missing; no coverable changed lines',
  })
}

// 3) Critical contract modules
for (const mod of thresholds.javascript.criticalModules) {
  const key = Object.keys(js).find((k) => k !== 'total' && norm(k).endsWith(mod.module))
  if (!key) {
    fails.push('critical module missing from coverage: ' + mod.module)
    continue
  }
  check('critical ' + mod.module + '.lines', js[key].lines?.pct, mod.lines)
  check('critical ' + mod.module + '.branches', js[key].branches?.pct, mod.branches)
}

// 3b) Execution-engine lifecycle modules (ratchet floors, see config)
for (const mod of thresholds.javascript.executionModules || []) {
  const key = Object.keys(js).find((k) => k !== 'total' && norm(k).endsWith(mod.module))
  if (!key) {
    fails.push('execution module missing from coverage: ' + mod.module)
    continue
  }
  check('execution ' + mod.module + '.lines', js[key].lines?.pct, mod.lines)
  check('execution ' + mod.module + '.branches', js[key].branches?.pct, mod.branches)
}

// 4) Python pure-logic scope (UI/bpy/registration/network transport omitted, see config)
const py = readJson('coverage/python-coverage.json')
let pyLines = 0,
  pyCovered = 0,
  pyBranches = 0,
  pyBranchCovered = 0
for (const mod of thresholds.python.scope) {
  const key = Object.keys(py.files).find((k) => norm(k).endsWith(mod))
  if (!key) {
    fails.push('python scope module missing from coverage: ' + mod)
    continue
  }
  const s = py.files[key].summary
  pyLines += s.num_statements || 0
  pyCovered += s.covered_lines || 0
  pyBranches += s.num_branches || 0
  pyBranchCovered += s.covered_branches || 0
}
const pyLinePct = pyLines ? (pyCovered / pyLines) * 100 : 0
const pyBranchPct = pyBranches ? (pyBranchCovered / pyBranches) * 100 : 0
check('python.pureLogic.lines', pyLinePct, thresholds.python.floor.lines, pyCovered + '/' + pyLines)
check(
  'python.pureLogic.branches',
  pyBranchPct,
  thresholds.python.floor.branches,
  pyBranchCovered + '/' + pyBranches,
)

const result = {
  at: new Date().toISOString(),
  commit: null,
  baselineCommit: baseline.commit,
  thresholdsVersion: thresholds.version,
  rows,
  fails,
  pass: fails.length === 0,
}
try {
  fs.mkdirSync(path.join(root, 'coverage'), { recursive: true })
  fs.writeFileSync(
    path.join(root, 'coverage/check-coverage-result.json'),
    JSON.stringify(result, null, 2) + '\n',
  )
} catch (error) {
  fails.push('coverage result was not written: ' + errorMessage(error))
  result.pass = false
}

for (const r of rows) {
  console.log(
    (r.ok ? 'PASS' : 'FAIL') +
      '  ' +
      r.name.padEnd(38) +
      ' ' +
      String(r.actual).padStart(7) +
      '  >= ' +
      String(r.minimum).padStart(6) +
      (r.detail ? '  ' + r.detail : ''),
  )
}
if (fails.length) {
  console.error('\nCOVERAGE FAIL')
  for (const f of fails) console.error(' - ' + f)
  process.exit(1)
}
console.log(
  '\nCOVERAGE PASS (' +
    (changed ? changedPct.toFixed(1) + '% changed lines' : 'no coverable changed lines') +
    ', ' +
    ((pyCovered / pyLines) * 100).toFixed(1) +
    '% python pure logic)',
)
