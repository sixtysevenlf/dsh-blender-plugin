import { describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import { sourceSha256 } from '../../../scripts/gen/source-hash.mjs'

// One JSON document, three checkout line endings. No repository file is read,
// so the test asserts the rule itself rather than the state of the worktree.
const LF = JSON.stringify({ version: 1, stages: ['queue', 'render'], note: '换行' }, null, 2) + '\n'
const CRLF = LF.replace(/\n/g, '\r\n')
const CR = LF.replace(/\n/g, '\r')

function rawSha256(text: string): string {
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
}

describe('sourceSha256', () => {
  it('returns a lowercase 64-character hex digest', () => {
    expect(sourceSha256(LF)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('hashes LF, CRLF and lone CR versions of the same text identically', () => {
    const lf = sourceSha256(LF)
    expect(sourceSha256(CRLF)).toBe(lf)
    expect(sourceSha256(CR)).toBe(lf)
  })

  it('normalizes mixed line endings the same way', () => {
    expect(sourceSha256('a\r\nb\rc\nd\n')).toBe(sourceSha256('a\nb\nc\nd\n'))
  })

  it('is the raw-byte hash of the LF text, and not of the CRLF bytes', () => {
    // Anchor: the LF checkout's hash stays what it always was.
    expect(sourceSha256(LF)).toBe(rawSha256(LF))
    // Regression: the old generators hashed the CRLF bytes and stored this
    // different digest, which is what made the Windows header stale in CI.
    expect(rawSha256(CRLF)).not.toBe(sourceSha256(CRLF))
  })

  it('keeps bytes other than line endings significant', () => {
    expect(sourceSha256('\ufeff' + LF)).not.toBe(sourceSha256(LF))
    expect(sourceSha256(LF.replace('queue', 'queue '))).not.toBe(sourceSha256(LF))
  })

  it('rejects non-text input', () => {
    expect(() => sourceSha256(/** @type {any} */ undefined)).toThrow(TypeError)
  })
})
