// @ts-check
/**
 * scripts/gen/source-hash.mjs — the one rule for a projection's source-sha256.
 *
 * Provenance must describe the source text, not the checkout's line endings:
 * the index stores LF (`.gitattributes`: `* text=auto eol=lf`), a Windows
 * worktree may hold CRLF, and CI checks out LF. Hashing raw bytes therefore
 * produced a different header per platform. Every generator and
 * scripts/checks/contracts.mjs must come through here, so the writer and the
 * freshness check cannot drift apart again.
 */
import { createHash } from 'node:crypto'

/**
 * Fold CRLF and lone CR to LF. Every other code unit (BOM included) is kept.
 * @param {string} text UTF-8 decoded source text
 * @returns {string} text with LF line endings
 */
function normalizeEol(text) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

/**
 * SHA-256 of the source text after line-ending normalization.
 * @param {string} text UTF-8 decoded source text
 * @returns {string} 64 lowercase hex characters
 */
export function sourceSha256(text) {
  if (typeof text !== 'string') throw new TypeError('sourceSha256: text must be a string')
  return createHash('sha256').update(normalizeEol(text), 'utf8').digest('hex')
}
