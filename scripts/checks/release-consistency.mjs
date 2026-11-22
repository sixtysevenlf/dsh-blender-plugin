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
  manifest: 'blender/addon/dsh_blender_bridge/blender_manifest.toml',
  gatewayConfig: 'contracts/source/protocol.json',
}

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

function field(errors, name, expected, actual) {
  errors.push(name + ': expected ' + expected + ', actual ' + actual)
}

/**
 * Pure validator: every argument is already-read content.
 * Returns {ok, errors, version, addonVersion, protocol}.
 */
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
  return { ok: errors.length === 0, errors, version, addonVersion, protocol }
}

export function readReleaseInputs(root = ROOT) {
  const read = (name) => readFileSync(path.join(root, name), 'utf8')
  return {
    version: process.env.VERSION || '',
    packageJson: JSON.parse(read(PATHS.packageJson)),
    constants: read(PATHS.constants),
    gatewaySchema: read(PATHS.gatewaySchema),
    manifest: read(PATHS.manifest),
    gateway: JSON.parse(read(PATHS.gatewayConfig)),
  }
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
