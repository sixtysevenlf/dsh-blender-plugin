#!/usr/bin/env node
/**
 * scripts/test.mjs — one entry point for the layered test stack.
 *
 * Usage:
 *   node scripts/test.mjs            # Vitest (unit + integration) + pytest
 *   node scripts/test.mjs js         # Vitest only
 *   node scripts/test.mjs python [--] [tests/path.py ...] # pytest, default full selection
 *   node scripts/test.mjs unit       # Vitest unit only
 *   node scripts/test.mjs integration  # Vitest integration only
 *   node scripts/test.mjs extension-unit    # pytest: Blender addon unit tests only
 *   node scripts/test.mjs python-static # ruff + pure-logic pyright gate
 *
 * Legacy selftest scripts are retired; see tests/MIGRATION.md for the mapping.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { LAYERS } from './checks/test-layers.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.resolve(HERE, '..')
const VALID = new Set([
  'all',
  'js',
  'python',
  'unit',
  'integration',
  'contract',
  'python-contract',
  'extension-unit',
  'python-static',
  'e2e',
  'e2e:gui',
])
const VITEST_MODES = new Set(['all', 'js', 'unit', 'integration', 'contract'])

function pythonFile(value, root) {
  if (!value || value.startsWith('-') || value.includes('\0') || path.extname(value) !== '.py') {
    throw new Error('expected an existing Python file under tests/')
  }
  const base = path.join(fs.realpathSync(root), 'tests')
  const file = path.resolve(root, value)
  const checkInside = (target) => {
    const relative = path.relative(base, target)
    if (
      path.isAbsolute(relative) ||
      relative === '..' ||
      relative.startsWith('..' + path.sep) ||
      path.extname(target) !== '.py'
    ) {
      throw new Error('Python selection must stay under tests/')
    }
  }
  checkInside(file)
  checkInside(fs.realpathSync(file))
  if (!fs.statSync(file).isFile()) throw new Error('expected a regular .py file')
  return path.relative(root, file).split(path.sep).join('/')
}

export function parseTestSelection(args, root = PKG) {
  const mode = (args[0] || 'all').toLowerCase()
  if (!VALID.has(mode))
    throw new Error(`unknown mode "${mode}"; expected one of ${[...VALID].join(', ')}`)
  const rest = args.slice(1)
  if (mode === 'python') {
    // npm strips its own delimiter. Direct callers may include one.
    const names = rest[0] === '--' ? rest.slice(1) : rest
    if (rest.length && !names.length) throw new Error('expected a Python file after --')
    return { mode, filters: [...new Set(names.map((file) => pythonFile(file, root)))] }
  }
  if (rest.length && !VITEST_MODES.has(mode)) throw new Error(`mode ${mode} rejects filters`)
  const delimiter = rest.indexOf('--')
  return { mode, filters: delimiter < 0 ? [] : rest.slice(delimiter + 1) }
}

function fail(msg) {
  console.error('test: ' + msg)
  process.exit(2)
}

function run(file, args, label) {
  console.log('\n== ' + label + ' ==')
  const r = spawnSync(file, args, { cwd: PKG, stdio: 'inherit', env: process.env })
  if (r.error) fail(label + ' failed to start: ' + String(r.error.message || r.error))
  if (r.status !== 0) process.exit(typeof r.status === 'number' ? r.status : 1)
}

function detectJsPython() {
  if (process.env.PYTHON) return
  const py = python()
  if (path.isAbsolute(py)) {
    if (fs.existsSync(py)) process.env.PYTHON = py
    return
  }
  const probe = spawnSync(py, ['-c', 'import sys'], { stdio: 'ignore', env: process.env })
  if (!probe.error && probe.status === 0) process.env.PYTHON = py
}

function runBudget() {
  run(process.execPath, [path.join(PKG, 'scripts', 'check-function-budget.mjs')], 'Function budget')
}

function runJs(mode, filters) {
  // Modeling integration contains real pure-Python worker acceptance; expose the managed venv
  // detected by python() so it does not depend on a developer shell exporting PYTHON.
  detectJsPython()
  const vitest = path.join(PKG, 'node_modules', 'vitest', 'vitest.mjs')
  if (!fs.existsSync(vitest)) fail('vitest not installed; run npm install first')
  const args = [vitest, 'run']
  if (mode === 'unit') {
    args.push(...LAYERS.unit.vitest)
    LAYERS.unit.vitestExclude.forEach((pattern) => args.push('--exclude', pattern))
  }
  if (mode === 'integration') {
    // The port-conflict contract asserts a 3s wall-clock budget; oversubscribed
    // workers on a small machine add enough CPU contention to miss it. Cap the
    // pool instead of relaxing the assertion.
    args.push('--maxWorkers=4')
    args.push(...LAYERS.integration.vitest)
  }
  if (mode === 'contract') {
    // Contract runs include full-repository documentation scans; cap the pool so
    // worker startup/CPU contention does not push the fixed 20s scan timeout over.
    args.push('--maxWorkers=4')
    args.push(...LAYERS.contract.vitest)
  }
  args.push(...filters)
  run(process.execPath, args, 'Vitest (' + (mode === 'all' ? 'unit + integration' : mode) + ')')
}

function python() {
  if (process.env.PYTHON) return process.env.PYTHON
  const venv = path.join(
    PKG,
    '.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  )
  if (fs.existsSync(venv)) return venv
  return process.platform === 'win32' ? 'python' : 'python3'
}

function runPythonStatic() {
  run(
    process.execPath,
    [path.join(PKG, 'scripts', 'check-python-static.mjs')],
    'Python static (ruff + pure-logic pyright)',
  )
}

function runPythonContract() {
  const py = python()
  const probe = spawnSync(py, ['-m', 'pytest', '--version'], { cwd: PKG, encoding: 'utf8' })
  if (probe.status !== 0) {
    fail('pytest is not available via "' + py + ' -m pytest"; install -r requirements-dev.txt')
  }
  run(py, ['-m', 'pytest', ...LAYERS.contract.python], 'pytest (Python contract tests)')
}

function runPython(mode, filters) {
  const py = python()
  const probe = spawnSync(py, ['-m', 'pytest', '--version'], { cwd: PKG, encoding: 'utf8' })
  if (probe.status !== 0) {
    fail('pytest is not available via "' + py + ' -m pytest"; install -r requirements-dev.txt')
  }
  if (mode === 'extension-unit') {
    run(
      py,
      ['-m', 'pytest', 'tests/unit/python', '-k', 'addon'],
      'pytest (Blender addon unit tests, bpy stubs, no Blender)',
    )
    return
  }
  if (mode === 'e2e') {
    // pyproject.toml excludes blender/gui by default; clear addopts for the E2E layer.
    run(
      py,
      ['-m', 'pytest', '-o', 'addopts=', '-m', 'blender and not gui', 'tests/e2e'],
      'pytest (Blender headless E2E; set DSH_BLENDER_EXE)',
    )
    return
  }
  if (mode === 'e2e:gui') {
    run(
      py,
      ['-m', 'pytest', '-o', 'addopts=', '-m', 'gui', 'tests/e2e/gui'],
      'pytest (Blender GUI E2E; set DSH_BLENDER_EXE)',
    )
    return
  }
  run(
    py,
    ['-m', 'pytest', ...filters],
    filters.length
      ? 'pytest (selected files)'
      : 'pytest (unit + integration, blender/gui excluded)',
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let selection
  try {
    selection = parseTestSelection(process.argv.slice(2))
  } catch (error) {
    fail(error.message)
  }
  const { mode, filters } = selection
  const runTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-run-'))
  for (const key of ['TEMP', 'TMP', 'TMPDIR']) process.env[key] = runTemp
  process.on('exit', () => {
    try {
      fs.rmSync(runTemp, { recursive: true, force: true })
    } catch {
      /* best effort */
    }
  })
  if (mode === 'all') {
    runBudget()
    runJs(mode, filters)
    runPython(mode, [])
    runPythonStatic()
  } else if (mode === 'js' || mode === 'unit' || mode === 'integration' || mode === 'contract') {
    runBudget()
    runJs(mode, filters)
  } else if (mode === 'python-static') {
    runPythonStatic()
  } else if (mode === 'python-contract') {
    runPythonContract()
  } else runPython(mode, mode === 'python' ? filters : [])
}
