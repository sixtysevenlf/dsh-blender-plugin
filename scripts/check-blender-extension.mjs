#!/usr/bin/env node
/**
 * scripts/check-blender-extension.mjs — validate the committed extension zip
 * with the pinned Blender validator (Blender 4.2.10).
 *
 * The gate supplies BLENDER_BIN (or DSH_BLENDER_EXE); the release workflow
 * downloads the same version and checks its sha256 before calling this row.
 *
 * Usage: node scripts/check-blender-extension.mjs
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ZIP = path.join(ROOT, 'blender', 'addon', 'dsh_blender_bridge.zip')

function fail(message) {
  console.error('check-blender-extension: ' + message)
  process.exit(1)
}

const blender = process.env.BLENDER_BIN || process.env.DSH_BLENDER_EXE || ''
if (!blender) fail('BLENDER_BIN or DSH_BLENDER_EXE is required')
if (!existsSync(blender)) fail('Blender executable not found: ' + blender)
if (!existsSync(ZIP)) fail('extension zip not found: ' + ZIP)

const result = spawnSync(blender, ['--command', 'extension', 'validate', ZIP], {
  cwd: ROOT,
  stdio: 'inherit',
})
if (result.error) fail(String(result.error.message || result.error))
if (result.status !== 0) fail('Blender rejected the extension package (exit ' + result.status + ')')
console.log('check-blender-extension: OK')
