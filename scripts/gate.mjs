#!/usr/bin/env node
/**
 * scripts/gate.mjs — the single, data-only gate table.
 *
 * Every merge-blocking check is one row. A row declares its argv commands
 * (never a shell string), the layer, whether local runs include it, the
 * platforms it runs on, its prerequisites, its dependencies and the paths it
 * writes. The runner only executes the table.
 *
 * Usage:
 *   npm run gate                         # local rows for this platform
 *   npm run gate -- --only contract      # selected rows plus their needs
 *   npm run gate -- --list               # JSON table
 *   npm run gate -- --self-test          # in-memory self test
 *
 * In GitHub Actions the runner appends the result table to
 * GITHUB_STEP_SUMMARY; local runs do not write a summary.
 *
 * Working-tree convention: the build row compares the index with the
 * worktree. Before running the gate for a change, stage it with `git add -A`
 * (do not commit); otherwise the generated files look inconsistent.
 *
 * Statuses: passed / failed / blocked map to exit codes 0 / 1 / 3. A failed
 * row stops later rows; a blocked row continues independent rows; rows whose
 * needs failed or blocked become blocked. A table error exits 2.
 */

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const IS_WIN = process.platform === 'win32'
const PLATFORM = IS_WIN ? 'windows' : process.platform === 'linux' ? 'ubuntu' : process.platform

/* ------------------------------------------------------------------ table */

export const ROWS = [
  // static
  {
    id: 'typecheck',
    title: 'TypeScript typecheck',
    commands: [
      ['node', 'scripts/typecheck.mjs', '-b', 'tsconfig.build.json'],
      ['node', 'scripts/typecheck.mjs', '-p', 'tests/tsconfig.json'],
    ],
    layer: 'static',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 600000,
    requires: [],
    needs: [],
    writes: ['lib/'],
  },
  {
    id: 'typecheck-scripts',
    title: 'Script typecheck',
    commands: [['node', 'scripts/typecheck.mjs', '-p', 'scripts/tsconfig.json']],
    layer: 'static',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 120000,
    requires: [],
    needs: [],
    writes: [],
  },
  {
    id: 'lint',
    title: 'Lint',
    commands: [
      ['node', 'node_modules/eslint/bin/eslint.js', '.', '--max-warnings=0'],
      ['node', 'scripts/check-any.mjs'],
      ['node', 'scripts/check-exceptions.mjs'],
      ['node', 'scripts/check-plan-ids.mjs', '--enforce'],
      ['node', 'scripts/check-doc-paths.mjs', '--enforce'],
      ['node', 'scripts/check-ports.mjs'],
      ['node', 'scripts/check-tsconfig-layout.mjs'],
      ['node', 'scripts/checks/contracts.mjs'],
      ['node', 'scripts/checks/workflow-coverage.mjs'],
      ['node', 'scripts/checks/test-layers.mjs', '--check'],
    ],
    layer: 'static',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 600000,
    requires: [],
    needs: [],
    writes: [],
  },
  {
    id: 'python-imports',
    title: 'Python import boundaries',
    commands: [['node', 'scripts/check-python-imports.mjs']],
    layer: 'static',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 180000,
    requires: ['venv'],
    needs: [],
    writes: [],
  },
  {
    id: 'format',
    title: 'Format check',
    commands: [
      [
        'node',
        'node_modules/prettier/bin/prettier.cjs',
        '--check',
        '{src,tests,scripts,runtime,shared}/**/*.{ts,mts,cts,js,mjs,cjs,json}',
        '*.{ts,json,yml,yaml}',
        '*.mjs',
        '.prettierrc.json',
        '.github/**/*.{yml,yaml}',
      ],
    ],
    layer: 'static',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 180000,
    requires: [],
    needs: [],
    writes: [],
  },
  {
    id: 'build',
    title: 'Generate and build',
    commands: [
      ['node', 'scripts/gen.mjs'],
      ['node', 'scripts/ensure-build.mjs', '--force'],
      [
        'git',
        'diff',
        '--exit-code',
        '--',
        'runtime/transport/gateway-schema.generated.ts',
        'blender/addon/dsh_blender_bridge/gateway_schema.py',
        'shared/protocol/availability.generated.ts',
        'blender/addon/dsh_blender_bridge/availability_schema.py',
        'runtime/core/dispatcher/routes.generated.ts',
        'runtime/catalog/data.generated.ts',
        'runtime/http/routes.generated.ts',
        'shared/protocol/op-policy.generated.ts',
        'shared/protocol/tool-surface.generated.ts',
        'shared/protocol/failure-codes.generated.ts',
        'contracts/derived/counts.json',
        'tests/fixtures/public-contract.json',
      ],
    ],
    layer: 'static',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 600000,
    requires: [],
    needs: [],
    writes: [
      'lib/',
      'runtime/transport/gateway-schema.generated.ts',
      'blender/addon/dsh_blender_bridge/gateway_schema.py',
      'shared/protocol/availability.generated.ts',
      'blender/addon/dsh_blender_bridge/availability_schema.py',
      'runtime/core/dispatcher/routes.generated.ts',
      'runtime/catalog/data.generated.ts',
      'runtime/http/routes.generated.ts',
      'shared/protocol/op-policy.generated.ts',
      'shared/protocol/tool-surface.generated.ts',
      'shared/protocol/failure-codes.generated.ts',
      'contracts/derived/counts.json',
      'tests/fixtures/public-contract.json',
    ],
  },
  {
    id: 'structure',
    title: 'Structure and line budgets',
    commands: [['node', 'scripts/check-structure.mjs']],
    layer: 'static',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 180000,
    requires: [],
    needs: [],
    writes: [],
  },
  {
    id: 'old-paths',
    title: 'Old path and package guard',
    commands: [['node', 'scripts/checks/old-paths.mjs', '--blocking']],
    layer: 'static',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 120000,
    requires: [],
    needs: [],
    writes: [],
  },
  {
    id: 'no-transitional-job',
    title: 'No transitional job layer',
    commands: [['node', 'scripts/checks/no-transitional-job.mjs', '--blocking']],
    layer: 'static',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 120000,
    requires: [],
    needs: [],
    writes: [],
  },
  {
    id: 'process-boundary',
    title: 'Process spawn boundary',
    commands: [['node', 'scripts/check-process-boundary.mjs', '--blocking']],
    layer: 'static',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 120000,
    requires: [],
    needs: [],
    writes: [],
  },
  {
    id: 'build-check',
    title: 'Build contract',
    commands: [['node', 'scripts/check-build.mjs']],
    layer: 'static',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 600000,
    requires: [],
    needs: ['build'],
    writes: ['lib/'],
  },
  {
    id: 'parity',
    title: 'Runtime parity',
    commands: [['node', 'scripts/check-parity.mjs']],
    layer: 'static',
    local: false,
    runsOn: ['ubuntu'],
    network: false,
    timeoutMs: 600000,
    requires: [],
    needs: ['build'],
    writes: [],
  },
  {
    id: 'git-hygiene',
    title: 'Git hygiene',
    commands: [['node', 'scripts/check-git-hygiene.mjs']],
    layer: 'static',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 60000,
    requires: [],
    needs: [],
    writes: [],
  },
  {
    id: 'finalization',
    title: 'Finalization checks',
    commands: [
      ['node', 'scripts/check-routes.mjs'],
      ['node', 'scripts/check-function-budget.mjs'],
      ['node', 'scripts/check-no-shims.mjs'],
      ['node', 'scripts/check-runtime-layout.mjs'],
      ['node', 'scripts/check-gateway-schema.mjs'],
      ['node', 'scripts/check-availability-schema.mjs'],
      ['node', 'scripts/gen-py-versions.mjs', '--check'],
      ['node', 'scripts/check-py-source-strings.mjs'],
    ],
    layer: 'static',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 300000,
    requires: [],
    needs: ['build'],
    writes: [],
  },
  // test
  {
    id: 'unit',
    title: 'Unit tests',
    commands: [['node', 'scripts/test.mjs', 'unit']],
    layer: 'test',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 600000,
    requires: [],
    needs: ['build'],
    writes: [],
  },
  {
    id: 'integration',
    title: 'Integration tests',
    commands: [['node', 'scripts/test.mjs', 'integration']],
    layer: 'test',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 600000,
    requires: [],
    needs: ['build'],
    writes: [],
  },
  {
    id: 'contract',
    title: 'Contract tests',
    commands: [
      ['node', 'scripts/test.mjs', 'contract'],
      ['node', 'scripts/test.mjs', 'python-contract'],
    ],
    layer: 'test',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 600000,
    requires: ['venv'],
    needs: ['build'],
    writes: [],
  },
  {
    id: 'python',
    title: 'Python tests',
    commands: [['node', 'scripts/test.mjs', 'python']],
    layer: 'test',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 900000,
    requires: ['venv'],
    needs: [],
    writes: [],
  },
  {
    id: 'matrix',
    title: 'Behavior matrix',
    commands: [['node', 'scripts/check-behavior-matrix.mjs', '--release']],
    layer: 'test',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 300000,
    requires: [],
    needs: ['build'],
    writes: [],
  },
  {
    id: 'extension-unit',
    title: 'Addon unit tests',
    commands: [['node', 'scripts/test.mjs', 'extension-unit']],
    layer: 'test',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 300000,
    requires: ['venv'],
    needs: [],
    writes: [],
  },
  {
    id: 'extension-typecheck',
    title: 'Addon typecheck',
    commands: [['node', 'node_modules/pyright/index.js', '-p', 'pyrightconfig.extension.json']],
    layer: 'test',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 300000,
    requires: ['venv'],
    needs: [],
    writes: [],
  },
  {
    id: 'python-static',
    title: 'Python static gate',
    commands: [['node', 'scripts/check-python-static.mjs']],
    layer: 'test',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 600000,
    requires: ['venv'],
    needs: [],
    writes: [],
  },
  // package / platform
  {
    id: 'extension-check',
    title: 'Extension package matches sources',
    commands: [['node', 'scripts/build-extension.mjs', '--check']],
    layer: 'package',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 180000,
    requires: [],
    needs: [],
    writes: [],
  },
  {
    id: 'extension-build',
    title: 'Rebuild extension zip',
    commands: [
      ['node', 'scripts/build-extension.mjs'],
      ['git', 'diff', '--exit-code', '--', 'blender/addon/dsh_blender_bridge.zip'],
    ],
    layer: 'package',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 300000,
    requires: [],
    needs: [],
    writes: ['blender/addon/dsh_blender_bridge.zip'],
  },
  {
    id: 'package',
    title: 'Package dry run',
    commands: [['npm', 'pack', '--dry-run']],
    layer: 'package',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 300000,
    requires: [],
    needs: ['build', 'extension-build'],
    writes: ['lib/'],
  },
  {
    id: 'blender-validate',
    title: 'Blender extension validation',
    commands: [['node', 'scripts/check-blender-extension.mjs']],
    layer: 'platform',
    local: false,
    runsOn: ['ubuntu'],
    network: false,
    timeoutMs: 300000,
    requires: ['blender'],
    needs: ['extension-build'],
    writes: [],
  },
  {
    id: 'blender-native-animation',
    title: 'Blender native animation end-to-end',
    commands: [
      [
        'python',
        '-m',
        'pytest',
        '-o',
        'addopts=',
        '-m',
        'blender',
        'tests/e2e/blender/test_native_e2e.py',
        '-k',
        'animation',
      ],
    ],
    layer: 'platform',
    local: false,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 900000,
    requires: ['blender', 'venv'],
    needs: [],
    writes: [],
  },
  {
    id: 'win-helper-build',
    title: 'Build Windows helper',
    commands: [['node', 'scripts/build-win-helper.mjs']],
    layer: 'platform',
    local: true,
    runsOn: ['windows'],
    network: false,
    timeoutMs: 600000,
    requires: ['msvc'],
    needs: [],
    writes: ['native/win-hidden-desktop/out/'],
  },
  {
    id: 'win-helper-e2e',
    title: 'Windows helper end-to-end',
    commands: [
      [
        'node',
        'tests/e2e/win_hidden_desktop.mjs',
        '--json',
        'local-workspace/audit/win-helper-e2e.json',
      ],
    ],
    layer: 'platform',
    local: true,
    runsOn: ['windows'],
    network: false,
    timeoutMs: 600000,
    requires: [],
    needs: ['win-helper-build'],
    writes: ['local-workspace/audit/win-helper-e2e.json'],
  },
  {
    id: 'win-helper-check',
    title: 'Windows helper package check',
    commands: [
      ['node', 'scripts/stage-win-helper.mjs'],
      ['node', 'scripts/check-win-helper.mjs', '--packed'],
    ],
    layer: 'platform',
    local: true,
    runsOn: ['windows'],
    network: false,
    timeoutMs: 300000,
    requires: [],
    needs: ['win-helper-build'],
    writes: ['vendor/win-hidden-desktop/'],
  },
  {
    id: 'smoke-install',
    title: 'Install smoke',
    commands: [['node', 'scripts/install-smoke.mjs']],
    layer: 'package',
    local: true,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 600000,
    requires: [],
    needs: ['build', 'package', 'extension-build'],
    writes: [],
  },
  {
    id: 'linux-preview',
    title: 'Linux preview virtual-gui and see',
    commands: [
      [
        'node',
        'tests/e2e/linux_preview_see.mjs',
        '--json',
        'local-workspace/audit/linux-preview-see.json',
      ],
    ],
    layer: 'platform',
    local: false,
    runsOn: ['ubuntu'],
    network: false,
    timeoutMs: 900000,
    requires: ['blender'],
    needs: ['build'],
    writes: ['local-workspace/audit/linux-preview-see.json'],
  },
  {
    id: 'coverage-js',
    title: 'JavaScript coverage',
    commands: [
      [
        'node',
        'node_modules/vitest/vitest.mjs',
        'run',
        '--coverage',
        '--no-file-parallelism',
        '--coverage.reporter=text-summary',
        '--coverage.reporter=json-summary',
        '--coverage.reporter=lcov',
        '--coverage.reporter=cobertura',
      ],
    ],
    layer: 'package',
    local: false,
    runsOn: ['ubuntu'],
    network: false,
    timeoutMs: 900000,
    requires: ['venv'],
    needs: ['build'],
    writes: ['coverage/'],
  },
  {
    id: 'coverage-python',
    title: 'Python coverage',
    commands: [
      [
        'python',
        '-m',
        'pytest',
        'tests/unit/python',
        'tests/integration/python',
        '--cov=blender/addon',
        '--cov-branch',
        '--cov-report=json:coverage/python-coverage.json',
        '--cov-report=term',
      ],
    ],
    layer: 'package',
    local: false,
    runsOn: ['ubuntu'],
    network: false,
    timeoutMs: 600000,
    requires: ['venv'],
    needs: [],
    writes: ['coverage/python-coverage.json'],
  },
  {
    id: 'coverage-check',
    title: 'Coverage ratchet',
    commands: [['node', 'scripts/coverage-diff.mjs']],
    layer: 'package',
    local: false,
    runsOn: ['ubuntu'],
    network: false,
    timeoutMs: 300000,
    requires: ['venv'],
    needs: ['coverage-js', 'coverage-python'],
    writes: ['coverage/diff-cover.json', 'coverage/check-coverage-result.json'],
  },
  {
    id: 'release-consistency',
    title: 'Release version consistency',
    commands: [['node', 'scripts/checks/release-consistency.mjs']],
    layer: 'package',
    local: false,
    runsOn: ['ubuntu', 'windows'],
    network: false,
    timeoutMs: 60000,
    requires: [],
    needs: [],
    writes: [],
  },
]

const FIELDS = [
  'id',
  'title',
  'commands',
  'layer',
  'local',
  'runsOn',
  'network',
  'timeoutMs',
  'requires',
  'needs',
  'writes',
]
const LAYERS = new Set(['static', 'test', 'package', 'platform'])
const REQUIRES = new Set(['venv', 'blender', 'msvc'])

/* --------------------------------------------------------------- helpers */

function git(args) {
  return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' })
}

export function gitTracked(entry) {
  const clean = entry.replace(/\/$/, '')
  if (!clean) return false
  const result = git(['ls-files', '--', clean])
  return result.status === 0 && String(result.stdout || '').trim() !== ''
}

function commandCoversWrite(argv, write) {
  if (argv[0] !== 'git' || argv[1] !== 'diff' || !argv.includes('--exit-code')) return false
  const paths = argv.slice(argv.indexOf('--') + 1)
  const clean = write.replace(/\/$/, '')
  return paths.some((p) => p === clean || p.startsWith(clean + '/'))
}

export function validateTable(rows, options = {}) {
  const tracked = options.isTracked || gitTracked
  const errors = []
  const ids = new Set()
  for (const row of rows) {
    if (!row || typeof row !== 'object') {
      errors.push('row is not an object')
      continue
    }
    for (const key of Object.keys(row)) {
      if (!FIELDS.includes(key)) errors.push(row.id + ': unknown field ' + key)
    }
    if (typeof row.id !== 'string' || row.id === '') {
      errors.push('row without a string id')
      continue
    }
    if (ids.has(row.id)) errors.push(row.id + ': duplicate id')
    ids.add(row.id)
    if (!Array.isArray(row.commands) || row.commands.length === 0) {
      errors.push(row.id + ': commands must be a non-empty argv array list')
    } else {
      for (const argv of row.commands) {
        if (!Array.isArray(argv) || argv.length === 0 || argv.some((a) => typeof a !== 'string')) {
          errors.push(row.id + ': each command must be a non-empty string argv')
        }
      }
    }
    if (!LAYERS.has(row.layer)) errors.push(row.id + ': unknown layer ' + row.layer)
    if (typeof row.local !== 'boolean') errors.push(row.id + ': local must be boolean')
    if (!Array.isArray(row.runsOn)) errors.push(row.id + ': runsOn must be an array')
    if (typeof row.network !== 'boolean') errors.push(row.id + ': network must be boolean')
    if (!Number.isInteger(row.timeoutMs) || row.timeoutMs <= 0) {
      errors.push(row.id + ': timeoutMs must be a positive integer')
    }
    if (row.local === true && row.network === true) {
      errors.push(row.id + ': local and network cannot both be true')
    }
    for (const name of Array.isArray(row.requires) ? row.requires : []) {
      if (!REQUIRES.has(name)) errors.push(row.id + ': unknown requires ' + name)
    }
    const writes = Array.isArray(row.writes) ? row.writes : []
    for (const entry of writes) {
      if (typeof entry !== 'string' || entry === '') {
        errors.push(row.id + ': invalid write entry')
        continue
      }
      if (path.isAbsolute(entry)) errors.push(row.id + ': absolute write ' + entry)
      const normalized = path.posix.normalize(entry).replace(/\/$/, '')
      if (normalized === '..' || normalized.startsWith('../')) {
        errors.push(row.id + ': write escapes the repository: ' + entry)
        continue
      }
      if (tracked(entry)) {
        const paired = (row.commands || []).some((argv) => commandCoversWrite(argv, entry))
        if (!paired) {
          errors.push(row.id + ': tracked write ' + entry + ' has no git diff --exit-code')
        }
      }
    }
  }
  for (const row of rows) {
    if (!row || typeof row.id !== 'string') continue
    for (const need of Array.isArray(row.needs) ? row.needs : []) {
      if (!ids.has(need)) errors.push(row.id + ': unknown needs ' + need)
      if (need === row.id) errors.push(row.id + ': needs itself')
    }
  }
  // cycle detection
  const state = new Map()
  const visit = (id, stack) => {
    if (state.get(id) === 'done') return
    if (state.get(id) === 'visiting') {
      errors.push(id + ': needs cycle ' + stack.concat(id).join(' -> '))
      return
    }
    state.set(id, 'visiting')
    const row = rows.find((entry) => entry && entry.id === id)
    for (const need of row && Array.isArray(row.needs) ? row.needs : []) {
      if (ids.has(need)) visit(need, stack.concat(id))
    }
    state.set(id, 'done')
  }
  for (const row of rows) {
    if (row && typeof row.id === 'string') visit(row.id, [])
  }
  return errors
}

/* ------------------------------------------------------ requirements/env */

function executable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

function which(command) {
  const finder = IS_WIN ? 'where' : 'which'
  const result = spawnSync(finder, [command], { encoding: 'utf8' })
  if (result.status !== 0) return null
  const first = String(result.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)
  return first || null
}

function findMsvcCl() {
  const direct = which('cl')
  if (direct) return direct
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const vswhere = path.join(programFilesX86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  if (!fs.existsSync(vswhere)) return null
  const found = spawnSync(
    vswhere,
    [
      '-latest',
      '-products',
      '*',
      '-requires',
      'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-property',
      'installationPath',
    ],
    { encoding: 'utf8' },
  )
  const install = String(found.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)
  if (!install) return null
  const tools = path.join(install, 'VC', 'Tools', 'MSVC')
  if (!fs.existsSync(tools)) return null
  for (const version of fs.readdirSync(tools).sort().reverse()) {
    const cl = path.join(tools, version, 'bin', 'Hostx64', 'x64', 'cl.exe')
    if (executable(cl)) return cl
  }
  return null
}

export function resolveRequires(name, options = {}) {
  const env = options.env || process.env
  if (name === 'venv') {
    const candidates = env.PYTHON
      ? [env.PYTHON]
      : [path.join(ROOT, '.venv', IS_WIN ? 'Scripts/python.exe' : 'bin/python')]
    const found = candidates.find((candidate) => executable(candidate))
    return found ? { ok: true, path: found, candidates } : { ok: false, candidates }
  }
  if (name === 'blender') {
    const candidates = [
      env.BLENDER_BIN,
      env.DSH_BLENDER_EXE,
      path.join(ROOT, '.cache/blender-4.2.23/blender'),
    ].filter(Boolean)
    const found = candidates.find((candidate) => executable(candidate))
    return found ? { ok: true, path: found, candidates } : { ok: false, candidates }
  }
  if (name === 'msvc') {
    const found = findMsvcCl()
    return found
      ? { ok: true, path: found, candidates: ['cl on PATH', 'vswhere VS Build Tools cl'] }
      : { ok: false, candidates: ['cl on PATH', 'vswhere VS Build Tools cl'] }
  }
  return { ok: false, candidates: [] }
}

/* -------------------------------------------------------------- cleanup */

const cleaned = new Set()

export function resetCleanupForTest() {
  cleaned.clear()
}

export function cleanWrites(rows, options = {}) {
  const isTracked = options.isTracked || gitTracked
  const root = options.root || ROOT
  const remove = options.remove || ((target) => fs.rmSync(target, { recursive: true, force: true }))
  const removed = []
  for (const row of rows) {
    for (const entry of Array.isArray(row.writes) ? row.writes : []) {
      const target = path.resolve(root, entry)
      if (!target.startsWith(root + path.sep) && target !== root) continue
      if (isTracked(entry)) continue
      remove(target)
      removed.push(entry)
    }
  }
  return removed
}

export function cleanSelectedWrites(rows, options = {}) {
  if (cleaned.size > 0) return []
  cleaned.add('cleaned')
  return cleanWrites(rows, options)
}

/* -------------------------------------------------------------- outputs */

function prefixLines(stream, label, write) {
  let buffer = ''
  return (chunk) => {
    buffer += chunk.toString()
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() || ''
    for (const line of lines) write(label + line + '\n')
  }
}

function flushLines(stream, label, write) {
  if (stream.buffer) {
    write(label + stream.buffer + '\n')
    stream.buffer = ''
  }
}

function windowsQuote(value) {
  if (!/[\s"&|<>^]/.test(value)) return value
  return '"' + value.replace(/"/g, '""') + '"'
}

function killTree(child) {
  if (!child.pid) return
  if (IS_WIN) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
}

function runCommand(argv, options) {
  return new Promise((resolve) => {
    const env = { ...process.env, ...(options.env || {}) }
    const args = [...argv]
    if (args[0] === 'python' && options.python) args[0] = options.python
    if (args[0] === 'blender' && options.blender) args[0] = options.blender
    let command = args[0]
    let spawnArgs = args.slice(1)
    let spawnOptions = {
      cwd: ROOT,
      env,
      shell: false,
      detached: !IS_WIN,
      windowsHide: true,
    }
    if (IS_WIN && command === 'npm') {
      command = process.env.ComSpec || 'cmd.exe'
      const line = ['npm.cmd', ...spawnArgs].map(windowsQuote).join(' ')
      spawnArgs = ['/d', '/s', '/c', line]
    }
    const child = spawn(command, spawnArgs, spawnOptions)
    const out = { buffer: '' }
    const err = { buffer: '' }
    child.stdout.on(
      'data',
      prefixLines(child.stdout, '    ', (line) => process.stdout.write(line)),
    )
    child.stderr.on(
      'data',
      prefixLines(child.stderr, '    ', (line) => process.stderr.write(line)),
    )
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, options.timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      process.stderr.write('    ' + String(error.message || error) + '\n')
      resolve({ status: 1, timedOut })
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      flushLines(out, '    ', (line) => process.stdout.write(line))
      flushLines(err, '    ', (line) => process.stderr.write(line))
      if (timedOut) {
        process.stderr.write('    timeout after ' + options.timeoutMs + 'ms\n')
        resolve({ status: 1, timedOut })
        return
      }
      if (code === 0) resolve({ status: 0, timedOut })
      else resolve({ status: typeof code === 'number' ? code || 1 : 1, timedOut, signal })
    })
  })
}

async function runRow(row) {
  const requires = {}
  for (const name of row.requires) {
    const found = resolveRequires(name)
    if (!found.ok) {
      return {
        status: 'blocked',
        detail: 'missing ' + name + ' (candidates: ' + found.candidates.join(', ') + ')',
      }
    }
    requires[name] = found.path
  }
  const env = {}
  if (requires.venv) env.PYTHON = requires.venv
  if (requires.blender) {
    env.BLENDER_BIN = requires.blender
    env.DSH_BLENDER_EXE = requires.blender
  }
  for (const argv of row.commands) {
    const label = '$ ' + argv.join(' ')
    process.stdout.write('    ' + label + '\n')
    const result = await runCommand(argv, {
      env,
      python: requires.venv,
      blender: requires.blender,
      timeoutMs: row.timeoutMs,
    })
    if (result.status !== 0) {
      return { status: 'failed', detail: 'exit ' + result.status + ' from ' + label }
    }
  }
  return { status: 'passed', detail: '' }
}

function topoOrder(ids, rows) {
  const selected = new Set(ids)
  const state = new Map()
  const order = []
  const visit = (id) => {
    if (state.get(id) === 'done') return
    if (state.get(id) === 'visiting') return
    state.set(id, 'visiting')
    const row = rows.find((entry) => entry.id === id)
    for (const need of row.needs) {
      if (selected.has(need)) visit(need)
    }
    state.set(id, 'done')
    order.push(id)
  }
  for (const row of rows) {
    if (selected.has(row.id)) visit(row.id)
  }
  return order
}

function selectRows(rows, only) {
  if (only.length === 0) {
    return rows.filter((row) => row.local && row.runsOn.includes(PLATFORM))
  }
  const selected = new Set()
  const add = (id) => {
    if (selected.has(id)) return
    selected.add(id)
    const row = rows.find((entry) => entry.id === id)
    if (!row) return
    for (const need of row.needs) add(need)
  }
  for (const id of only) add(id)
  return rows.filter((row) => selected.has(row.id))
}

function parseOnly(argv) {
  const ids = []
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--only' && argv[index + 1]) {
      ids.push(...argv[index + 1].split(','))
      index += 1
    } else if (arg.startsWith('--only=')) {
      ids.push(...arg.slice('--only='.length).split(','))
    }
  }
  return ids.map((id) => id.trim()).filter(Boolean)
}

/* -------------------------------------------------------------- self-test */

function selfTest() {
  const failures = []
  const check = (name, condition) => {
    if (!condition) failures.push(name)
  }
  const base = () => [
    {
      id: 'a',
      title: 'A',
      commands: [['node', '-e', '0']],
      layer: 'static',
      local: true,
      runsOn: ['ubuntu', 'windows'],
      network: false,
      timeoutMs: 1000,
      requires: [],
      needs: [],
      writes: [],
    },
    {
      id: 'b',
      title: 'B',
      commands: [['node', '-e', '0']],
      layer: 'test',
      local: true,
      runsOn: ['ubuntu', 'windows'],
      network: false,
      timeoutMs: 1000,
      requires: [],
      needs: ['a'],
      writes: [],
    },
  ]
  const errorsOf = (rows, isTracked = () => false) => validateTable(rows, { isTracked })
  const expectError = (name, mutate, needle, isTracked = () => false) => {
    const rows = base()
    mutate(rows)
    const errors = errorsOf(rows, isTracked)
    check(name, errors.length > 0 && errors.some((entry) => entry.includes(needle)))
  }
  expectError('duplicate id', (rows) => rows.push({ ...rows[0] }), 'duplicate id')
  expectError('unknown needs', (rows) => (rows[1].needs = ['missing']), 'unknown needs')
  expectError(
    'needs cycle',
    (rows) => {
      rows[0].needs = ['b']
    },
    'needs cycle',
  )
  expectError('local+network', (rows) => (rows[0].network = true), 'local and network')
  expectError('writes escape', (rows) => (rows[0].writes = ['../outside']), 'escapes')
  expectError(
    'tracked write without diff',
    (rows) => {
      rows[0].writes = ['package.json']
      rows[0].commands = [['node', '-e', '0']]
    },
    'no git diff',
    (entry) => entry === 'package.json',
  )
  check(
    'status mapping',
    statusExit('passed') === 0 && statusExit('failed') === 1 && statusExit('blocked') === 3,
  )
  const baseRow = base()[1]
  check(
    'failed or blocked need blocks the dependent row',
    rowDecision(baseRow, ['failed', 'passed'], 'ubuntu') === 'blocked' &&
      rowDecision(baseRow, ['blocked', 'passed'], 'ubuntu') === 'blocked' &&
      rowDecision(baseRow, ['passed', 'passed'], 'ubuntu') === 'run',
  )
  const otherPlatform = PLATFORM === 'windows' ? 'ubuntu' : 'windows'
  const otherRow = { ...baseRow, runsOn: [otherPlatform] }
  check(
    'runsOn mismatch is blocked when selected',
    rowDecision(otherRow, ['passed', 'passed'], PLATFORM) === 'blocked',
  )
  check(
    'runsOn mismatch is skipped by the default selection',
    !selectRows([otherRow], []).includes(otherRow),
  )
  check('missing requires is blocked', requiresStatus('nope') === 'blocked')

  // Writes cleanup: before the first row only, and never a tracked path.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gate-self-'))
  const trackedFile = path.join(tmp, 'tracked.txt')
  const looseFile = path.join(tmp, 'loose.txt')
  fs.writeFileSync(trackedFile, 'tracked')
  fs.writeFileSync(looseFile, 'loose')
  const removals = []
  const cleanupRows = [{ ...base()[0], writes: ['tracked.txt', 'loose.txt'] }]
  resetCleanupForTest()
  const cleanupOptions = {
    root: tmp,
    isTracked: (entry) => entry === 'tracked.txt',
    remove: (target) => {
      removals.push(target)
      fs.rmSync(target, { force: true })
    },
  }
  cleanSelectedWrites(cleanupRows, cleanupOptions)
  cleanSelectedWrites(cleanupRows, cleanupOptions)
  check('cleanup removes only untracked paths', removals.length === 1 && removals[0] === looseFile)
  check('cleanup keeps the tracked path', fs.existsSync(trackedFile))
  fs.rmSync(tmp, { recursive: true, force: true })
  resetCleanupForTest()

  if (failures.length > 0) {
    console.error('gate self-test failed: ' + failures.join(', '))
    process.exit(1)
  }
  console.log('gate self-test OK')
  process.exit(0)
}

function statusExit(status) {
  return status === 'passed' ? 0 : status === 'failed' ? 1 : 3
}

export function rowDecision(row, needStatuses, platform) {
  if (needStatuses.some((status) => status === 'failed' || status === 'blocked')) {
    return 'blocked'
  }
  if (!row.runsOn.includes(platform)) return 'blocked'
  return 'run'
}

function requiresStatus(name) {
  return ['venv', 'blender', 'msvc'].includes(name) ? 'passed' : 'blocked'
}

/* --------------------------------------------------------------- summary */

function escapeSummaryCell(value) {
  return String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
}

export function renderStepSummary(platform, outcomes) {
  const counts = { passed: 0, failed: 0, blocked: 0 }
  for (const outcome of outcomes) counts[outcome.status] += 1
  const rows = outcomes.map((outcome) => {
    const check = outcome.id + ' — ' + outcome.title
    return (
      '| ' +
      escapeSummaryCell(check) +
      ' | ' +
      outcome.status +
      ' | ' +
      escapeSummaryCell(outcome.detail || '') +
      ' |'
    )
  })
  return [
    '## Gate (' + platform + ')',
    '',
    '| Check | Status | Detail |',
    '| --- | --- | --- |',
    ...rows,
    '',
    '**Result:** ' +
      counts.passed +
      ' passed, ' +
      counts.failed +
      ' failed, ' +
      counts.blocked +
      ' blocked',
    '',
  ].join('\n')
}

export function writeStepSummary(markdown, target = process.env.GITHUB_STEP_SUMMARY) {
  if (!target) return
  try {
    fs.appendFileSync(target, markdown, 'utf8')
  } catch (error) {
    console.error(
      'gate: failed to write step summary: ' +
        String(error && error.message ? error.message : error),
    )
  }
}

/* ------------------------------------------------------------------ main */

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--self-test')) selfTest()
  const errors = validateTable(ROWS)
  if (errors.length > 0) {
    console.error('gate: table validation failed')
    for (const error of errors) console.error('  - ' + error)
    process.exit(2)
  }
  if (argv.includes('--list')) {
    console.log(JSON.stringify({ version: 1, rows: ROWS }, null, 2))
    process.exit(0)
  }
  const only = parseOnly(argv)
  const known = new Set(ROWS.map((row) => row.id))
  for (const id of only) {
    if (!known.has(id)) {
      console.error('gate: unknown row id ' + id)
      process.exit(2)
    }
  }
  const selected = selectRows(ROWS, only)
  if (selected.length === 0) {
    console.error('gate: no rows selected')
    process.exit(2)
  }
  cleanSelectedWrites(selected)
  const byId = new Map(ROWS.map((row) => [row.id, row]))
  const order = topoOrder(
    selected.map((row) => row.id),
    ROWS,
  )
  const statuses = new Map()
  const outcomes = []
  let failed = false
  for (const id of order) {
    if (failed) break
    const row = byId.get(id)
    const title = id + ' — ' + row.title
    const needs = row.needs.map((need) => statuses.get(need) || 'skipped')
    const decision = rowDecision(row, needs, PLATFORM)
    if (decision === 'blocked') {
      statuses.set(id, 'blocked')
      const detail = 'needs ' + row.needs.join(', ')
      outcomes.push({ id, title: row.title, status: 'blocked', detail })
      console.error('BLOCKED ' + title + ' (' + detail + ')')
      continue
    }
    console.log('RUN ' + title)
    const started = Date.now()
    const result = await runRow(row)
    statuses.set(id, result.status)
    const seconds = ((Date.now() - started) / 1000).toFixed(1)
    const detail =
      result.status === 'passed'
        ? seconds + 's'
        : result.status === 'blocked'
          ? result.detail
          : result.detail + ' (' + seconds + 's)'
    outcomes.push({ id, title: row.title, status: result.status, detail })
    if (result.status === 'passed') console.log('PASS ' + title + ' (' + seconds + 's)')
    else if (result.status === 'blocked') console.error('BLOCKED ' + title + ': ' + result.detail)
    else {
      failed = true
      console.error('FAIL ' + title + ': ' + result.detail + ' (' + seconds + 's)')
    }
  }
  const values = [...statuses.values()]
  const exit = failed ? 1 : values.includes('blocked') ? 3 : 0
  console.log(
    'gate: ' +
      values.filter((value) => value === 'passed').length +
      ' passed, ' +
      values.filter((value) => value === 'failed').length +
      ' failed, ' +
      values.filter((value) => value === 'blocked').length +
      ' blocked',
  )
  writeStepSummary(renderStepSummary(PLATFORM, outcomes))
  process.exit(exit)
}

function isMain() {
  if (!process.argv[1]) return false
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMain()) {
  main().catch((error) => {
    console.error('gate: ' + String(error && error.message ? error.message : error))
    process.exit(1)
  })
}
