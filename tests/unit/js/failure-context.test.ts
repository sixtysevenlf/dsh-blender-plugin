import { describe, expect, it } from 'vitest'
import {
  failure,
  failureFromUnknown,
  failureFromUnknownWithContext,
} from '../../../shared/protocol/failure.js'
import { FAILURE_CODES } from '../../../shared/protocol/failure-codes.generated.js'

describe('failureFromUnknownWithContext', () => {
  it('keeps existing failure() and failureFromUnknown() behavior intact', () => {
    expect(failure('internal_error')).toMatchObject({
      ok: false,
      code: 'internal_error',
      error: 'internal_error',
      stage: 'internal',
      http: 500,
      retryable: false,
    })
    expect(failureFromUnknown(new Error('plain'))).toMatchObject({
      code: 'internal_error',
      error: 'internal_error',
      cause: 'plain',
    })
  })

  it('constructs canonical four-question fields from Error("boom")', () => {
    const f = failureFromUnknownWithContext(new Error('boom'), {
      requestId: 'req-1',
      addonRequestId: 'addon-2',
      jobId: 'job-3',
      instanceId: 'inst-4',
      route: '/plan',
      method: 'POST',
    })
    const spec = FAILURE_CODES.internal_error as {
      fix: string
      stage: string
      http: number
      retryable: boolean
    }
    expect(f).toMatchObject({
      ok: false,
      code: 'internal_error',
      error: 'boom',
      root_cause: 'boom',
      fix: spec.fix,
      stage: spec.stage,
      http: spec.http,
      retryable: spec.retryable,
      fallback: { kind: 'unavailable', summary: spec.fix },
    })
    expect(f.evidence).toMatchObject({
      message: 'boom',
      requestId: 'req-1',
      addonRequestId: 'addon-2',
      jobId: 'job-3',
      instanceId: 'inst-4',
      route: '/plan',
      method: 'POST',
    })
    expect(f).not.toHaveProperty('stack')
  })

  it('does not use base.error (internal_error) as the original message', () => {
    const f = failureFromUnknownWithContext(new TypeError('real failure'))
    expect(f.error).toBe('real failure')
    expect(f.root_cause).toBe('real failure')
    expect((f.evidence as Record<string, unknown>).message).toBe('real failure')
    expect(f.code).toBe('internal_error')
  })

  it('applies context stage/http overrides and bounds context values', () => {
    const f = failureFromUnknownWithContext(new Error('x'), {
      stage: 'bpy',
      http: 503,
      requestId: 'req-' + 'a'.repeat(300),
      addonRequestId: 'addon\nbad',
      route: '/r'.repeat(200),
    })
    expect(f.stage).toBe('bpy')
    expect(f.http).toBe(503)
    const ev = f.evidence as Record<string, unknown>
    expect(String(ev.requestId).length).toBeLessThanOrEqual(128)
    expect(ev.addonRequestId).toBeUndefined()
    expect(String(ev.route).length).toBeLessThanOrEqual(128)
  })

  it('handles non-Error values with registered internal_error', () => {
    const f = failureFromUnknownWithContext('raw string')
    expect(f.code).toBe('internal_error')
    expect(f.error).toBe('raw string')
    expect(f.root_cause).toBe('raw string')
    expect(f.fallback).toEqual({
      kind: 'unavailable',
      summary: (FAILURE_CODES.internal_error as { fix: string }).fix,
    })
  })
})
