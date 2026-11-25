import { describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { KERNEL_BOOTSTRAP } from '../../../runtime/core/kernel/bootstrap.js'

const FIXTURE = JSON.parse(fs.readFileSync('tests/fixtures/paths-characterization.json', 'utf8'))

function normalize(value: string): string {
  const root = process.cwd()
  const home = process.env.HOME || process.env.USERPROFILE || ''
  return value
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
