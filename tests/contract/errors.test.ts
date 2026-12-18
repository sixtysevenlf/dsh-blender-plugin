import { describe, expect, it } from 'vitest'
import errors from '../../contracts/source/errors.json'
import corpus from '../fixtures/failure-corpus.json'
import { FAILURE_CODES } from '../../shared/protocol/failure-codes.generated.js'
import { failure, failureFromUnknown, isFailureCode } from '../../shared/protocol/failure.js'
import { legacyEnvelope } from '../../runtime/http/legacy-envelope.js'

describe('failure contract', () => {
  it('derives every registered code from errors.json', () => {
    expect(Object.keys(FAILURE_CODES).sort()).toEqual(errors.codes.map((c) => c.code).sort())
    for (const code of errors.codes) {
      expect(FAILURE_CODES[code.code as keyof typeof FAILURE_CODES]).toMatchObject({
        stage: code.stage,
        http: code.http,
        retryable: code.retryable,
        fix: code.fix,
      })
    }
  })

  it('registers GATEWAY_IN_USE as a config failure', () => {
    expect(isFailureCode('GATEWAY_IN_USE')).toBe(true)
    expect(failure('GATEWAY_IN_USE')).toMatchObject({
      ok: false,
      code: 'GATEWAY_IN_USE',
      stage: 'config',
      retryable: false,
    })
  })

  it('registers the port-switch protocol failure codes', () => {
    for (const code of [
      'forbidden',
      'confirmation_required',
      'confirmation_stale',
      'switch_blocked',
      'switch_in_progress',
      'switch_failed',
    ]) {
      expect(isFailureCode(code), code).toBe(true)
      expect(failure(code as never)).toMatchObject({ ok: false, code })
    }
    expect(failure('switch_in_progress')).toMatchObject({
      stage: 'config',
      http: 409,
      retryable: true,
    })
  })

  it('constructs defaults from the code and lets details override aliases', () => {
    const f = failure(
      'session_in_use',
      { error: 'legacy_error', hint: 'legacy hint' },
      { legacyAliases: true },
    )
    expect(f).toMatchObject({
      ok: false,
      code: 'session_in_use',
      error: 'legacy_error',
      hint: 'legacy hint',
      stage: 'session',
      http: 409,
      retryable: true,
    })
    expect(failure('addon_timeout')).toMatchObject({ http: 503, stage: 'addon', retryable: true })
  })

  it('rejects an unregistered code', () => {
    expect(isFailureCode('nope')).toBe(false)
    expect(() => failure('nope' as never)).toThrow(/unregistered failure code/)
  })

  it('maps unknown exceptions to internal_error without guessing a stage', () => {
    expect(failureFromUnknown(new Error('boom'))).toMatchObject({
      code: 'internal_error',
      stage: 'internal',
      http: 500,
      error: 'internal_error',
      cause: 'boom',
    })
    expect(failureFromUnknown(42)).toMatchObject({ code: 'internal_error', cause: '42' })
  })

  it('keeps the legacy envelope corpus byte-identical', () => {
    for (const testCase of corpus.cases) {
      expect(legacyEnvelope(testCase.input), testCase.id).toEqual(testCase.expected)
    }
  })
})
