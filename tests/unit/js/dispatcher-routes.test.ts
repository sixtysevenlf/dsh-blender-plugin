import { describe, expect, it, vi } from 'vitest'
import { createRuntimeEnv } from '../../../runtime/app-context.js'
import { createPlanCallInner, type PlanCallDeps } from '../../../runtime/core/dispatcher/index.js'
import {
  prepareEvidencePayload,
  routeMainPlanOps,
} from '../../../runtime/core/dispatcher/plan-call.js'

function makeDeps() {
  const sends: Array<{ op: unknown; payload: unknown; timeout: unknown }> = []
  const send = vi.fn(async (op: unknown, payload: unknown, timeout: unknown) => {
    sends.push({ op, payload, timeout })
    return { result: 'LOOP {"ok":true}' }
  })
  const pyImportExpr = vi.fn((addr: string) => '# import ' + addr)
  const deps = {
    kernelBootstrap: 'K = 1',
    paths: createRuntimeEnv().paths,
    SESSION_NAME: 'unit-test',
    addon: { send } as unknown as PlanCallDeps['addon'],
    jobStart: vi.fn(() => ({ id: 'j1' })),
    pyImportExpr,
  } as unknown as PlanCallDeps
  return { deps, send, sends, pyImportExpr }
}

describe('dispatcher regression guards', () => {
  it('routes montage through the direct montage API, not generic dispatch', async () => {
    const { deps, sends } = makeDeps()
    const decision = await routeMainPlanOps(deps, 'montage_create', { label: 'x' })
    expect(decision.matched).toBe(true)
    await (decision as { result: Promise<unknown> }).result
    expect(sends).toHaveLength(1)
    const code = String((sends[0].payload as Record<string, unknown>).code)
    expect(code).toContain('K.api("render.montage")["montage"]')
    expect(code).not.toContain('K.api("render.montage")["dispatch"]')
  })

  it('prepares the evidence payload without a preload round-trip', async () => {
    const { deps, sends } = makeDeps()
    const prepared = (await prepareEvidencePayload(deps, 'evidence', {})) as Record<string, unknown>
    expect(sends).toHaveLength(0)
    expect((prepared.view as Record<string, unknown>).path).toContain('dsh_evidence_unit-test')
  })

  it('sends the evidence contract call with the module address', async () => {
    const { deps, sends } = makeDeps()
    const out = await createPlanCallInner(deps).planCallInner('evidence', {})
    expect(sends).toHaveLength(1)
    const code = String((sends[0].payload as Record<string, unknown>).code)
    expect(code).toContain('K.api("workflow.contract")["dispatch"]')
    expect(out).toMatchObject({ ok: true })
  })

  it('imports qc modules by address for the asJob qc_render path', async () => {
    const { deps, pyImportExpr } = makeDeps()
    const decision = await routeMainPlanOps(deps, 'qc_render_views', { asJob: true })
    await (decision as { result: Promise<unknown> }).result
    expect(pyImportExpr.mock.calls.map((call) => call[0])).toEqual([
      'render.qc',
      'render.qc_render',
    ])
    const jobStart = deps.jobStart as unknown as ReturnType<typeof vi.fn>
    const opts = jobStart.mock.calls[0]?.[0] as Record<string, unknown>
    expect(String(opts.script)).toContain('# import render.qc')
    expect(String(opts.script)).toContain('# import render.qc_render')
    expect(String(opts.script)).toContain('K.api("render.qc_render")["render_views"]')
  })
})
