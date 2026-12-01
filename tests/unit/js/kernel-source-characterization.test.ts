import { describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { kernelBootstrap } from '../../../runtime/kernel/python-source.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'
import { isWsl } from '../../../runtime/config/platform.js'

const RUNTIME = createRuntimeEnv()
const KERNEL_BOOTSTRAP = kernelBootstrap({
  winTmp: RUNTIME.paths.WIN_TMP,
  pyRoot: RUNTIME.paths.PY_ROOT,
  envSettings: RUNTIME.paths.ENV_SETTINGS,
  blenderExe: RUNTIME.config.blenderExe,
  isWsl: isWsl(),
})

const FIXTURE = JSON.parse(fs.readFileSync('tests/fixtures/paths-characterization.json', 'utf8'))

// kernelBootstrap embeds these paths inside a JSON string literal, so the text
// under test also carries the JSON-escaped spelling (D:\\work\\pkg). Normalizing only
// the literal paths leaves the checkout's real location inside the digest and
// pins the fixture to one machine. Both spellings are replaced, and the fixture
// hash below was produced by this normalization.
function normalize(value: string): string {
  const root = process.cwd()
  const home = process.env.HOME || process.env.USERPROFILE || ''
  const escaped = (pathValue: string): string => JSON.stringify(pathValue).slice(1, -1)
  return value
    .split(escaped(root))
    .join('<pkg>')
    .split(escaped(home))
    .join('<home>')
    .split(root)
    .join('<pkg>')
    .split(root.split(path.sep).join('/'))
    .join('<pkg>')
    .split(home)
    .join('<home>')
    .split(home.split(path.sep).join('/'))
    .join('<home>')
}

describe('kernel bootstrap characterization', () => {
  it('keeps the pre-migration script bytes', () => {
    const digest = crypto.createHash('sha256').update(normalize(KERNEL_BOOTSTRAP)).digest('hex')
    expect(digest).toBe(FIXTURE.kernelBootstrapSha256)
  })
})
