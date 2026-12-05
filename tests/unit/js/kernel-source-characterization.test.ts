import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { ACT, BOOT } from '../../../shared/protocol/boot.generated.js'
import { sourceDigest } from '../../../runtime/kernel/python-source.js'

// The host no longer carries Python source strings. The generated manifest is
// the characterization: every entry point hashes its committed .py file, so a
// source edit without regeneration fails here before Blender sees the drift.
describe('kernel boot/act characterization', () => {
  it('hashes the committed boot source', () => {
    expect(sourceDigest(fs.readFileSync(BOOT.path, 'utf8'))).toBe(BOOT.sha256)
  })

  it('hashes the committed act source', () => {
    expect(sourceDigest(fs.readFileSync(ACT.path, 'utf8'))).toBe(ACT.sha256)
  })

  it('keeps the entry points under the runtime package', () => {
    expect(BOOT.path).toMatch(/^blender\/python\/dsh_blender_runtime\/kernel\/boot\.py$/)
    expect(ACT.path).toMatch(/^blender\/python\/dsh_blender_runtime\/kernel\/act\.py$/)
  })
})
