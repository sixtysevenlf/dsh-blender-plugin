#!/usr/bin/env node
/**
 * scripts/stage-win-helper.mjs — copy the Windows helper build output into the
 * packaged resource directory (vendor/win-hidden-desktop), replacing the old
 * contents.
 *
 * Usage: node scripts/stage-win-helper.mjs
 */

import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = path.join(ROOT, 'native', 'win-hidden-desktop', 'out')
const TARGET = path.join(ROOT, 'vendor', 'win-hidden-desktop')

if (!existsSync(SOURCE)) {
  console.error('stage-win-helper: missing build output ' + SOURCE)
  process.exit(1)
}
rmSync(TARGET, { recursive: true, force: true })
mkdirSync(TARGET, { recursive: true })
cpSync(SOURCE, TARGET, { recursive: true })
console.log('stage-win-helper: staged ' + path.relative(ROOT, TARGET))
