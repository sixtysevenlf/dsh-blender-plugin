import { describe, expect, it, vi } from 'vitest'
import { createRuntimeEnv } from '../../../runtime/app-context.js'
import { createPlanCallInner, type PlanCallDeps } from '../../../runtime/core/dispatcher/index.js'
import {
  prepareEvidencePayload,
  montageKwargs,
  routeMainPlanOps,
  routeModulePlanOps,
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
  it('routes public montage through kwargs and serializes its result', async () => {
    const { deps, sends } = makeDeps()
    const decision = await routeMainPlanOps(deps, 'montage', {
      images: ['a.png', 'b.png'],
      cols: 2,
      tile: 256,
      out: 'out.png',
    })
    expect(decision.matched).toBe(true)
    await (decision as { result: Promise<unknown> }).result
    expect(sends).toHaveLength(1)
    const code = String((sends[0].payload as Record<string, unknown>).code)
    expect(code).toContain('K.api("render.montage")["montage"](**_json.loads(')
    expect(code).toContain('print("LOOP " + _json.dumps(')
    expect(code).not.toContain('K.api("render.montage")["dispatch"]')
    expect(code).toContain('a.png')
    expect(code).toContain('b.png')
    expect(
      montageKwargs({ images: ['a.png', 'b.png'], cols: 2, tile: 256, out: 'out.png' }),
    ).toEqual({ paths: ['a.png', 'b.png'], cols: 2, tile: 256, out: 'out.png' })
  })

  it('accepts the paths alias with the same result and rejects conflicts/empty input without sending', async () => {
    const { deps, sends } = makeDeps()
    const viaImages = await routeMainPlanOps(deps, 'montage', { images: ['a.png'], out: 'o.png' })
    const viaPaths = await routeMainPlanOps(deps, 'montage', { paths: ['a.png'], out: 'o.png' })
    await (viaImages as { result: Promise<unknown> }).result
    await (viaPaths as { result: Promise<unknown> }).result
    expect(sends).toHaveLength(2)
    expect((sends[0]?.payload as Record<string, unknown>).code).toBe(
      (sends[1]?.payload as Record<string, unknown>).code,
    )
    expect(montageKwargs({ paths: ['a.png'], out: 'o.png' })).toEqual({
      paths: ['a.png'],
      out: 'o.png',
    })
    expect(montageKwargs({ images: ['a.png'], paths: ['a.png'], out: 'o.png' })).toEqual({
      paths: ['a.png'],
      out: 'o.png',
    })
    const before = sends.length
    for (const payload of [
      {},
      { images: [] },
      { images: ['a.png'], paths: ['b.png'] },
      { images: ['a.png'], magic: 1 },
    ]) {
      const decision = await routeMainPlanOps(deps, 'montage', payload)
      const out = await (decision as { result: Promise<Record<string, unknown>> }).result
      expect(out.ok, JSON.stringify(payload)).toBe(false)
      expect(out.code).toBe('invalid_params')
    }
    expect(sends).toHaveLength(before)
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

describe('asset module dispatch serialization (task 3.1)', () => {
  it('prints dict/list dispatch results as JSON while preserving string results', async () => {
    const { deps, sends } = makeDeps()
    const routes = [
      ['asset_selftest', {}, 'selftest'],
      ['asset_list', { source: 'current_file' }, 'list'],
    ] as const
    for (const [op, payload, subOp] of routes) {
      const decision = await routeModulePlanOps(deps, op, payload)
      expect(decision.matched).toBe(true)
      const out = await (decision as { result: Promise<unknown> }).result
      expect(out).toMatchObject({ ok: true })
      const code = String((sends[sends.length - 1]?.payload as Record<string, unknown>).code)
      expect(code).not.toContain('print("LOOP " + K.api(')
      expect(code).toContain('_dsh_loop_text')
      expect(code).toContain('isinstance(_value, str)')
      expect(code).toContain('_json.dumps(_value, ensure_ascii=False)')
      expect(code).toContain(
        'K.api("workflow.asset")["dispatch"](' + JSON.stringify(subOp),
      )
      expect(code.split('(').length).toBe(code.split(')').length)
      expect(code).toMatch(/print\("LOOP " \+ _dsh_loop_text\(K\.api\(/)
    }
    expect(sends).toHaveLength(2)
  })
})
