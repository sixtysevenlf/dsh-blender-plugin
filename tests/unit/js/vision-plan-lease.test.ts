/**
 * Regression: /plan must not demand a GUI session for host-local vision ops.
 *
 * The router gate is covered by tests/contract/route-gate.test.ts; this file
 * pins the handler contract for a context whose caller has no attached session,
 * which is the precondition behind the original session_unavailable 409.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { createPlanRoutes } from '../../../runtime/http/routes/plan.js'
import type { RequestContext } from '../../../runtime/http/context.js'
import { VISION_OPS } from '../../../runtime/vision/dispatch.js'

function route() {
  return createPlanRoutes({
    engine: { plan: async (op: string) => ({ op, host_local: true }) } as never,
    pushRtt: () => {},
    stats: {},
  } as never)
}

let response: { code: number; obj: unknown } | null = null

function lastResponse(): { code: number; obj: unknown } {
  if (!response) throw new Error('route did not respond')
  return response
}

function context(payload: Record<string, unknown>): RequestContext {
  return {
    payload,
    body: JSON.stringify(payload),
    caller: null,
    json: (code: number, obj: unknown) => {
      response = { code, obj }
    },
  } as RequestContext
}

describe('/plan host-local vision ops', () => {
  beforeEach(() => {
    response = null
  })

  it('serves vision_status without a session or a lease', async () => {
    await route().plan(context({ op: 'vision_status', args: {}, write_scope: 'exclusive' }))
    expect(response?.code).toBe(200)
    expect(response?.obj).toMatchObject({ ok: true, op: 'vision_status' })
    expect(response?.obj).not.toMatchObject({ stage: 'session' })
    expect(response?.obj).not.toHaveProperty('code', 'session_unavailable')
  })

  it('declares nine host-local vision ops including vision_infer', () => {
    expect([...VISION_OPS]).toHaveLength(9)
    expect([...VISION_OPS]).toContain('vision_infer')
  })

  it('serves vision_infer without a session', async () => {
    await route().plan(context({ op: 'vision_infer', args: {}, write_scope: 'exclusive' }))
    expect(response?.code).toBe(200)
    expect(response?.obj).toMatchObject({ ok: true, op: 'vision_infer' })
    expect(response?.obj).not.toMatchObject({ stage: 'session' })
  })

  it('serves every host-local vision op without a session', async () => {
    for (const op of VISION_OPS) {
      response = null
      await route().plan(context({ op, args: {}, write_scope: 'exclusive' }))
      const res = lastResponse()
      expect(res.code, op).toBe(200)
      expect(res.obj, op).not.toMatchObject({ stage: 'session' })
    }
  })
})
