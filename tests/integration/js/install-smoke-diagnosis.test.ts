import { describe, expect, it } from 'vitest'
import { checkPackFiles, REQUIRED_FILES } from '../../../scripts/checks/install-smoke-contract.mjs'
import { pkgPath } from '../../helpers/pkg'
import fs from 'node:fs'

const pkg = JSON.parse(fs.readFileSync(pkgPath('package.json'), 'utf8'))
const baseFiles = [
  ...REQUIRED_FILES,
  'package.json',
  'lib/runtime/gateway.js',
  'lib/runtime/catalog/index.js',
]

describe('install smoke tarball diagnosis fixtures', () => {
  it('names the missing path and fix for zip, client and GPU-DIY removal', () => {
    const cases = [
      ['blender/addon/dsh_blender_bridge.zip', 'build:extension'],
      ['lib/client.js', 'npm run build'],
      ['runtime/vision/assets/GPU-DIY.md', 'restore'],
    ] as const
    for (const [missing, fix] of cases) {
      const result = checkPackFiles(
        baseFiles.filter((file) => file !== missing),
        pkg,
      )
      expect(result.ok, missing).toBe(false)
      const text = result.errors.join('\n')
      expect(text, missing).toContain(missing)
      expect(text, missing).toContain(fix)
      expect(text, missing).not.toContain('ENOENT')
    }
  })

  it('accepts the complete fixture', () => {
    expect(checkPackFiles(baseFiles, pkg).ok).toBe(true)
  })
})
