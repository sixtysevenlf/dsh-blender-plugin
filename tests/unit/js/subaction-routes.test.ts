import { describe, expect, it, vi } from 'vitest'
import { actionOpError } from '../../../src/tools/op/execute.js'
import { createLoopRoutes } from '../../../runtime/http/routes/loop.js'
import { createOptRoutes } from '../../../runtime/http/routes/opt.js'
import { createPresetRoutes } from '../../../runtime/http/routes/preset.js'
import { TOOL_OP_SUBACTIONS } from '../../../shared/protocol/tool-surface.generated.js'

function ctx(payload: Record<string, unknown>) {
  const out: Array<Record<string, unknown>> = []
  return {
    payload,
    out,
    json: (_status: number, value: Record<string, unknown>) => out.push(value),
    stream: async (fn: () => Promise<Record<string, unknown>>) => {
      out.push(await fn())
    },
  }
}
describe('action-scoped op validation', () => {
  it('accepts only each action vocabulary and explains cross-action names', () => {
    for (const action of ['loop', 'opt', 'preset'] as const)
      for (const op of TOOL_OP_SUBACTIONS[action])
        expect(actionOpError(action, op), action + ':' + op).toBeNull()
    for (const plan of ['audit_mesh', 'catalog', 'montage', 'material_scan', 'sculpt_help'])
      expect(actionOpError('plan', plan)).toBeNull()
    expect(actionOpError('plan', 'apply')).toContain('action=preset')
    expect(actionOpError('plan', 'start')).toContain('action=loop')
    expect(actionOpError('plan', 'bench')).toContain('action=loop')
    expect(actionOpError('loop', 'apply')).toContain('不属于 action=loop')
    expect(actionOpError('opt', 'start')).toContain('不属于 action=opt')
    expect(actionOpError('preset', 'join')).toContain('不属于 action=preset')
    expect(actionOpError('loop', undefined)).toBeNull()
  })
  it('Gateway routes reject unknown wire ops before calling engine', async () => {
    const engine = { loopStatus: vi.fn(), loopStop: vi.fn(), opt: vi.fn(), preset: vi.fn() }
    const stats: Record<string, unknown> = {}
    const deps = { engine, stats } as never
    const lc = ctx({ op: 'apply' })
    await createLoopRoutes(deps).loop(lc as never)
    expect(lc.out[0]).toMatchObject({ ok: false, code: 'invalid_params' })
    expect(engine.loopStatus).not.toHaveBeenCalled()
    expect(engine.loopStop).not.toHaveBeenCalled()
    const oc = ctx({ op: 'start' })
    await createOptRoutes(deps).opt(oc as never)
    expect(oc.out[0]).toMatchObject({ ok: false, code: 'invalid_params' })
    expect(engine.opt).not.toHaveBeenCalled()
    const pc = ctx({ op: 'join' })
    await createPresetRoutes(deps).preset(pc as never)
    expect(pc.out[0]).toMatchObject({ ok: false, code: 'invalid_params' })
    expect(engine.preset).not.toHaveBeenCalled()
  })
})
