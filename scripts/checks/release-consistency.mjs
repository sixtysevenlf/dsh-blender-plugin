#!/usr/bin/env node
/**
 * scripts/checks/release-consistency.mjs — release version consistency.
 *
 * This is the former release.yml version-validation step as data: the plugin
 * VERSION (from the environment), package.json, PLUGIN_VERSION, the addon
 * protocol constant in the generated gateway schema, the addon manifest and
 * contracts/source/protocol.json must all agree. A missing or empty VERSION is a
 * failure, not a skip.
 *
 * Usage: VERSION=3.1.0-alpha.1 node scripts/checks/release-consistency.mjs
 *
 * Paths live in PATHS so the Blender-side move updates one object.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export const PATHS = {
  packageJson: 'package.json',
  constants: 'src/constants.ts',
  gatewaySchema: 'blender/addon/dsh_blender_bridge/gateway_schema.py',
  generatedGatewaySchema: 'runtime/transport/gateway-schema.generated.ts',
  manifest: 'blender/addon/dsh_blender_bridge/blender_manifest.toml',
  gatewayConfig: 'contracts/source/protocol.json',
  releaseWorkflow: '.github/workflows/release.yml',
  workflowCoverage: 'scripts/checks/workflow-coverage.mjs',
  behaviorMatrix: 'tests/BEHAVIOR_MATRIX.json',
  routeMatrix: 'tests/fixtures/route-matrix.rows.json',
  docs: [
    'README.md',
    'docs/zh/README.md',
    'docs/architecture.md',
    'docs/AI-安装提示词.md',
    'AGENTS.md',
    'llms.txt',
  ],
}

/**
 * Historical records are deliberately excluded from the active-version scan:
 * CHANGELOG.md and MIGRATIONS.md quote older releases (for example
 * 3.1.0-alpha.1) as history, and failing on those would punish keeping an
 * accurate upgrade record. Only active install/marker surfaces are scanned.
 */
export const HISTORICAL_VERSION_FILES = new Set(['CHANGELOG.md', 'MIGRATIONS.md'])
const VERSION_RE = '\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?'
const DOC_VERSION_PATTERNS = [
  new RegExp('dsh-blender-plugin@(' + VERSION_RE + ')', 'g'),
  new RegExp('(?:plugin|插件)\\s+\\*{0,2}v?(' + VERSION_RE + ')', 'gi'),
  new RegExp('当前版本[^\\n]*?v?(' + VERSION_RE + ')', 'g'),
]

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

function field(errors, name, expected, actual) {
  errors.push(name + ': expected ' + expected + ', actual ' + actual)
}

/**
 * Pure validator: every argument is already-read content.
 * Returns {ok, errors, version, addonVersion, protocol}.
 */
function scanStrings(value, pattern, out) {
  if (typeof value === 'string') {
    for (const match of value.matchAll(pattern)) out.push(match[1])
  } else if (Array.isArray(value)) {
    for (const item of value) scanStrings(item, pattern, out)
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) scanStrings(item, pattern, out)
  }
}

function checkActiveVersions(errors, version, input) {
  const workflow = String(input.workflow || '')
  const workflowMatch = workflow.match(
    /^\s*version:\s*\n(?:[ \t]+[^\n]*\n)*?[ \t]+default:\s*['"]([^'"]+)['"]/m,
  )
  if (!workflowMatch) {
    errors.push(PATHS.releaseWorkflow + '#inputs.version.default: version default is missing')
  } else if (workflowMatch[1] !== version) {
    field(errors, PATHS.releaseWorkflow + '#inputs.version.default', version, workflowMatch[1])
  }

  const coverage = String(input.workflowCoverage || '')
  const coverageDefaults = [...coverage.matchAll(/default:\s*['"]([^'"]+)['"]/g)]
    .map((match) => match[1])
    .filter((value) => new RegExp('^' + VERSION_RE + '$').test(value))
  if (coverageDefaults.length === 0) {
    errors.push(PATHS.workflowCoverage + '#fixtureRelease.default: version default is missing')
  }
  for (const value of coverageDefaults) {
    if (value !== version)
      field(errors, PATHS.workflowCoverage + '#fixtureRelease.default', version, value)
  }

  const matrixVersion = input.behaviorMatrix && input.behaviorMatrix.pluginVersion
  if (typeof matrixVersion !== 'string') {
    errors.push(PATHS.behaviorMatrix + '#pluginVersion: version is missing')
  } else if (matrixVersion !== version) {
    field(errors, PATHS.behaviorMatrix + '#pluginVersion', version, matrixVersion)
  }
  const matrixEvidence = []
  scanStrings(
    input.behaviorMatrix,
    /plugin\.version=([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/g,
    matrixEvidence,
  )
  for (const value of matrixEvidence) {
    if (value !== version) field(errors, PATHS.behaviorMatrix + '#evidence', version, value)
  }

  const routeEvidence = []
  scanStrings(
    input.routeMatrix,
    /plugin\.version=([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/g,
    routeEvidence,
  )
  for (const value of routeEvidence) {
    if (value !== version) field(errors, PATHS.routeMatrix + '#evidence', version, value)
  }

  const docs = input.docs || {}
  for (const [name, raw] of Object.entries(docs)) {
    if (HISTORICAL_VERSION_FILES.has(name)) continue
    const text = String(raw || '')
    const found = []
    for (const pattern of DOC_VERSION_PATTERNS) {
      for (const match of text.matchAll(pattern)) found.push(match[1])
    }
    for (const value of found) {
      if (value !== version) field(errors, 'docs/' + name + '#active-version', version, value)
    }
  }

  const generated = String(input.generatedGatewaySchema || '')
  const generatedVersion = generated.match(/ADDON_VERSION\s*=\s*['"]([^'"]+)['"]/)
  if (!generatedVersion) {
    errors.push(PATHS.generatedGatewaySchema + ': ADDON_VERSION is missing')
  } else if (input.manifestVersion && generatedVersion[1] !== input.manifestVersion) {
    field(
      errors,
      PATHS.generatedGatewaySchema + '#ADDON_VERSION',
      input.manifestVersion,
      generatedVersion[1],
    )
  }
}

export function checkRelease(input) {
  const errors = []
  const version = typeof input.version === 'string' ? input.version.trim() : ''
  if (!version) {
    errors.push('VERSION: missing or empty')
    return { ok: false, errors, version, addonVersion: null, protocol: null }
  }
  if (!VERSION_PATTERN.test(version)) {
    errors.push('VERSION: ' + version + ' does not match the release version pattern')
  }
  if (input.packageJson.version !== version) {
    field(errors, 'package.json#version', version, input.packageJson.version)
  }
  const plugin = String(input.constants || '').match(/PLUGIN_VERSION\s*=\s*['"]([^'"]+)['"]/)
  if (!plugin) {
    errors.push('src/constants.ts: PLUGIN_VERSION is missing')
  } else if (plugin[1] !== version) {
    field(errors, 'src/constants.ts#PLUGIN_VERSION', version, plugin[1])
  }
  const protocolMatch = String(input.gatewaySchema || '').match(
    /ADDON_PROTOCOL_VERSION\s*=\s*(\d+)/,
  )
  const manifestMatch = String(input.manifest || '').match(/^version\s*=\s*"([^"]+)"/m)
  if (!protocolMatch) {
    errors.push('gateway schema: ADDON_PROTOCOL_VERSION is missing')
  }
  if (!manifestMatch) {
    errors.push('blender_manifest.toml: version is missing')
  }
  const protocol = protocolMatch ? Number(protocolMatch[1]) : null
  const addonVersion = manifestMatch ? manifestMatch[1] : null
  const gateway = input.gateway || {}
  if (!gateway.addon || typeof gateway.addon !== 'object') {
    errors.push('contracts/source/protocol.json: addon section is missing')
  } else {
    if (protocol !== null && protocol !== gateway.addon.protocol) {
      field(errors, 'ADDON_PROTOCOL_VERSION', gateway.addon.protocol, protocol)
    }
    if (addonVersion !== null && addonVersion !== gateway.addon.version) {
      field(errors, 'blender_manifest.toml#version', gateway.addon.version, addonVersion)
    }
  }
  checkActiveVersions(errors, version, input)
  return { ok: errors.length === 0, errors, version, addonVersion, protocol }
}

export function readReleaseInputs(root = ROOT) {
  const read = (name) => readFileSync(path.join(root, name), 'utf8')
  const docs = {}
  for (const name of PATHS.docs) docs[name] = read(name)
  const input = {
    version: process.env.VERSION || '',
    packageJson: JSON.parse(read(PATHS.packageJson)),
    constants: read(PATHS.constants),
    gatewaySchema: read(PATHS.gatewaySchema),
    generatedGatewaySchema: read(PATHS.generatedGatewaySchema),
    manifest: read(PATHS.manifest),
    gateway: JSON.parse(read(PATHS.gatewayConfig)),
    workflow: read(PATHS.releaseWorkflow),
    workflowCoverage: read(PATHS.workflowCoverage),
    behaviorMatrix: JSON.parse(read(PATHS.behaviorMatrix)),
    routeMatrix: JSON.parse(read(PATHS.routeMatrix)),
    docs,
  }
  input.manifestVersion = (String(input.manifest).match(/^version\s*=\s*"([^"]+)"/m) || [])[1] || ''
  return input
}

function main() {
  let result
  try {
    result = checkRelease(readReleaseInputs())
  } catch (error) {
    console.error('release-consistency: ' + String(error && error.message ? error.message : error))
    process.exit(1)
  }
  if (!result.ok) {
    for (const error of result.errors) console.error('release-consistency: ' + error)
    process.exit(1)
  }
  console.log(
    'VERSION OK ' +
      result.version +
      ' (addon ' +
      result.addonVersion +
      ', protocol ' +
      result.protocol +
      ')',
  )
}

function isMain() {
  if (!process.argv[1]) return false
  try {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMain()) main()
