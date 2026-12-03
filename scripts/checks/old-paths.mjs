#!/usr/bin/env node
/**
 * scripts/checks/old-paths.mjs — old-layout and old-package-name guard.
 *
 * The scan set is every tracked text file (`git ls-files`); only the explicit
 * allowlist or a scoped line exemption can suppress a finding. `--report`
 * prints findings and exits 0; `--blocking` exits 1 when anything is found.
 * `--self-test` uses in-memory fixtures and does not read git.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export const RULES = [
  'py-root-runtime',
  'bare-py-root',
  'extension-addon',
  'dotted-addon',
  'dsh-runtime',
  'segmented-old-path',
  'addon-version-2.1.0',
]

const ALLOW_FILES = [
  'CHANGELOG.md',
  'MIGRATIONS.md',
  'openspec/future/',
  'openspec/changes/',
  'openspec/specs/repo-gates/',
  'openspec/specs/repo-architecture/',
  'docs/planning/',
  'docs/adr/',
  'tests/fixtures/addon/',
  'blender/addon/dsh_blender_bridge.zip',
  'scripts/checks/old-paths.mjs',
  'scripts/checks/test-layers.mjs',
  'scripts/checks/test_layers_py.py',
]

const IDENTITY_FILES = new Set([
  'contracts/source/protocol.json',
  'blender/addon/dsh_blender_bridge/blender_manifest.toml',
  'blender/addon/dsh_blender_bridge/gateway_schema.py',
  'runtime/transport/gateway-schema.generated.ts',
  'runtime/classes.ts',
  'runtime/launch/resolve.ts',
  'runtime/transport/addon-handshake.ts',
  'runtime/transport/addon-handshake-host.ts',
  'runtime/core/engine-api/doctor-addon.ts',
  'README.md',
  'docs/zh/README.md',
  'AGENTS.md',
  'llms.txt',
  'SECURITY.md',
  'blender/addon/README.md',
  'docs/操作教程.md',
  'docs/配置参考.md',
  'docs/部署SOP.md',
  'docs/AI-安装提示词.md',
  'docs/宿主集成-接口契约-v2.3增补.md',
  'docs/DSH-更新适配.md',
  'docs/给第三方的安装清单.md',
  'docs/architecture.md',
  'docs/zh/SECURITY.md',
  'tests/README.md',
  'runtime/core/engine/lifecycle.ts',
  'runtime/core/sessions/attach.ts',
  'runtime/core/sessions/virtual-gui.ts',
  'runtime/transport/settings.ts',
  'skills/blender-modeling/SKILL.md',
  'blender/addon/README.zh.md',
])

const PY_ROOT_RUNTIME = /(?<![A-Za-z0-9_./-])py\/dsh_runtime(?![A-Za-z0-9_])/g
const BARE_PY_ROOT = /(?<![A-Za-z0-9_.:/_-])py\//g
const EXTENSION_ADDON = /extension\/dsh_blender_bridge(?![A-Za-z0-9_])/g
const DOTTED_ADDON = /(?<![A-Za-z0-9_])extension\.dsh_blender_bridge(?![A-Za-z0-9_])/g
const DSH_RUNTIME = /(?<![A-Za-z0-9_])dsh_runtime(?![A-Za-z0-9_])/g
const ADDON_VERSION = /\b2\.1\.0\b/g
const SEGMENT_CONSTRUCT =
  /path\.(?:join|resolve)|Path\s*\(|pathlib|execFileSync|git['"\s,]+show|legacyZip/

export function isAllowedFile(file) {
  return ALLOW_FILES.some((entry) =>
    entry.endsWith('/') ? file.startsWith(entry) : file === entry,
  )
}

function isHistoricalTagLine(file, line) {
  if (file !== 'tests/e2e/addon_extension_install.mjs') return false
  const show =
    /execFileSync\(['"]git['"],\s*\[['"]show['"],\s*tag\s*\+\s*['"]:extension\/dsh_blender_bridge\.zip['"]\]/.test(
      line,
    )
  const legacy =
    /legacyZip:\s*hasLegacy\s*\?\s*['"]v\d+\.\d+\.\d+:extension\/dsh_blender_bridge\.zip['"]\s*:\s*null/.test(
      line,
    )
  return show || legacy
}

function isScopedSettingsLine(file, line) {
  if (file !== 'blender/addon/dsh_blender_bridge/settings_apply.py') return false
  return (
    /stale/i.test(line) ||
    /os\.path\.isdir\(os\.path\.join\(entry, "dsh_runtime"\)\)/.test(line) ||
    /importlib\.import_module\(["']dsh_blender_runtime["']\)/.test(line) ||
    /(?:cannot|imported)\s+(?:import\s+)?dsh_blender_runtime\s+from/.test(line)
  )
}

export function classifyLine(file, line) {
  if (isAllowedFile(file)) return []
  if (isHistoricalTagLine(file, line)) return []
  if (file === 'docs/architecture.md' && line.includes('Superseded by ADR-')) return []
  if (isScopedSettingsLine(file, line)) return []
  const found = []
  const pyRuntime = PY_ROOT_RUNTIME.test(line)
  if (pyRuntime) found.push('py-root-runtime')
  PY_ROOT_RUNTIME.lastIndex = 0
  if (!pyRuntime && BARE_PY_ROOT.test(line)) found.push('bare-py-root')
  BARE_PY_ROOT.lastIndex = 0
  if (EXTENSION_ADDON.test(line)) found.push('extension-addon')
  EXTENSION_ADDON.lastIndex = 0
  if (DOTTED_ADDON.test(line)) found.push('dotted-addon')
  DOTTED_ADDON.lastIndex = 0
  if (DSH_RUNTIME.test(line)) found.push('dsh-runtime')
  DSH_RUNTIME.lastIndex = 0
  const zipSegments = /\bextension\b/.test(line) && /dsh_blender_bridge\.zip/.test(line)
  const pySegments =
    (/['"]py['"]/.test(line) || /\bpy\s*\/\s*['"]/.test(line)) &&
    /\bdsh_blender_runtime\b/.test(line)
  if (SEGMENT_CONSTRUCT.test(line) && (zipSegments || pySegments)) found.push('segmented-old-path')
  if (IDENTITY_FILES.has(file) && ADDON_VERSION.test(line)) found.push('addon-version-2.1.0')
  ADDON_VERSION.lastIndex = 0
  return [...new Set(found)]
}

function scanText(file, text) {
  const findings = []
  text.split(/\r?\n/).forEach((line, index) => {
    for (const rule of classifyLine(file, line)) {
      findings.push({ file, line: index + 1, rule, text: line.trim().slice(0, 200) })
    }
  })
  return findings
}

function trackedFiles() {
  const output = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
  return output
    .split(/\r?\n/)
    .filter(Boolean)
    .filter((file) => !/^(?:node_modules|\.git|lib|coverage)\//.test(file))
    .filter((file) => !file.startsWith('tests/fixtures/addon/'))
}

function isBinary(buffer, file) {
  if (buffer.includes(0)) return true
  return /\.(?:zip|png|jpg|jpeg|gif|webp|bmp|ico|pdf|exe|dll|so|dylib|woff2?|ttf)$/i.test(file)
}

function scanTracked() {
  const findings = []
  for (const file of trackedFiles()) {
    let buffer
    try {
      buffer = fs.readFileSync(path.join(ROOT, file))
    } catch {
      continue
    }
    if (isBinary(buffer, file)) continue
    findings.push(...scanText(file, buffer.toString('utf8')))
  }
  return findings
}

function selfTest() {
  const cases = [
    [
      'tests/unit/example.test.ts',
      'const root = "py/dsh_runtime"',
      ['py-root-runtime', 'dsh-runtime'],
    ],
    ['tests/unit/example.test.ts', 'copy/ and py/ are different', ['bare-py-root']],
    ['tests/unit/example.test.ts', 'extension/dsh_blender_bridge/foo.py', ['extension-addon']],
    ['tests/unit/example.test.ts', 'import extension.dsh_blender_bridge', ['dotted-addon']],
    ['tests/unit/example.test.ts', 'from dsh_runtime import core', ['dsh-runtime']],
    [
      'blender/addon/dsh_blender_bridge/blender_manifest.toml',
      'version = "2.1.0"',
      ['addon-version-2.1.0'],
    ],
    [
      'tests/unit/example.test.ts',
      "path.join(root, 'blender', 'addon', 'dsh_blender_bridge.zip')",
      ['segmented-old-path'],
    ],
    ['docs/architecture.md', 'old layout, Superseded by ADR-0005', []],
    ['docs/architecture.md', 'blender/python/dsh_blender_runtime is current', []],
    [
      'tests/e2e/addon_extension_install.mjs',
      "execFileSync('git', ['show', tag + ':extension/dsh_blender_bridge.zip'])",
      [],
    ],
    [
      'tests/e2e/addon_extension_install.mjs',
      "legacyZip: hasLegacy ? 'v3.0.6:extension/dsh_blender_bridge.zip' : null",
      [],
    ],
    ['docs/adr/0001.md', 'blender/python/dsh_blender_runtime', []],
    ['openspec/specs/repo-gates/spec.md', 'blender/python/dsh_blender_runtime', []],
    [
      'openspec/specs/old-path-probe/probe.md',
      'py/dsh_runtime',
      ['py-root-runtime', 'dsh-runtime'],
    ],
    [
      'blender/addon/dsh_blender_bridge/settings_apply.py',
      'drop stale sys.path entries before import dsh_runtime',
      [],
    ],
    ['tests/unit/example.test.ts', 'plain prose mentions py/ but not a path', ['bare-py-root']],
  ]
  for (const [file, line, expected] of cases) {
    const actual = classifyLine(file, line)
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      console.error('old-paths self-test failed: ' + file + ' :: ' + line)
      console.error('  expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual))
      process.exit(1)
    }
  }
  console.log('old-paths self-test OK')
}

function main() {
  const args = new Set(process.argv.slice(2))
  if (args.has('--self-test')) {
    selfTest()
    return
  }
  const blocking = args.has('--blocking')
  const findings = scanTracked()
  for (const finding of findings) {
    console.log(finding.file + ':' + finding.line + ':' + finding.rule + ':' + finding.text)
  }
  console.log(
    'old-paths: ' + findings.length + ' finding(s); mode=' + (blocking ? 'blocking' : 'report'),
  )
  process.exit(blocking && findings.length > 0 ? 1 : 0)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
