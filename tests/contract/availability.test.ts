/**
 * Availability contract corpus.
 *
 * The corpus pins the canonical failure envelope produced by the runtime
 * (Gateway) entry. The host's duplicated stage messages are intentionally not
 * exercised here; that divergence is handled when the two entries merge.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  availabilityFailure,
  normalizeAvailability,
  validateAvailabilityEnvelope,
} from '../../runtime/core/availability'
import { PKG_ROOT } from '../helpers/pkg'

interface CorpusCase {
  id: string
  operation: 'construct' | 'validate' | 'normalize'
  input: Record<string, unknown>
  expected: {
    ok: boolean
    messages: string[]
    envelope?: Record<string, unknown>
    normalized?: Record<string, unknown>
  }
}

interface Corpus {
  version: number
  cases: CorpusCase[]
}

const corpusPath = path.join(PKG_ROOT, 'tests', 'fixtures', 'availability-corpus.json')
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus
const EXPECTED_IDS = [
  'normal',
  'stage-missing',
  'root-cause-missing',
  'fix-missing',
  'fallback-missing',
  'evidence-missing',
  'unknown-fallback-kind',
  'legacy-execute-code',
  'legacy-execute-code-dash',
]

function detail(testCase: CorpusCase, expected: unknown, actual: unknown): string {
  return (
    'case ' +
    testCase.id +
    '\nexpected: ' +
    JSON.stringify(expected) +
    '\nactual: ' +
    JSON.stringify(actual)
  )
}

describe('availability corpus', () => {
  it('uses exactly the fixture cases', () => {
    expect(corpus.version, corpusPath + '.version').toBe(1)
    const ids = corpus.cases.map((testCase) => testCase.id)
    expect(ids, corpusPath + ' case ids').toEqual(EXPECTED_IDS)
    expect(new Set(ids).size, corpusPath + ' case ids must be unique').toBe(ids.length)
  })

  for (const testCase of corpus.cases) {
    it('case ' + testCase.id, () => {
      if (testCase.operation === 'construct') {
        const actual = availabilityFailure(
          testCase.input as unknown as Parameters<typeof availabilityFailure>[0],
        )
        expect(actual, detail(testCase, testCase.expected.envelope, actual)).toEqual(
          testCase.expected.envelope,
        )
        expect(validateAvailabilityEnvelope(actual), detail(testCase, [], actual)).toEqual(
          testCase.expected.messages,
        )
        return
      }
      if (testCase.operation === 'validate') {
        const actual = validateAvailabilityEnvelope(testCase.input)
        expect(actual, detail(testCase, testCase.expected.messages, actual)).toEqual(
          testCase.expected.messages,
        )
        expect(testCase.input.ok, detail(testCase, testCase.expected.ok, testCase.input.ok)).toBe(
          testCase.expected.ok,
        )
        return
      }
      const actual = normalizeAvailability(testCase.input) as Record<string, unknown>
      expect(actual, detail(testCase, testCase.expected.normalized, actual)).toMatchObject(
        testCase.expected.normalized ?? {},
      )
      expect(validateAvailabilityEnvelope(actual), detail(testCase, [], actual)).toEqual(
        testCase.expected.messages,
      )
    })
  }
})
