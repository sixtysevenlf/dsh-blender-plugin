import { describe, expect, it } from 'vitest'
import {
  isSessionFreePlanOp,
  PLAN_HOST_LOCAL_OPS,
  PLAN_READ_ONLY_OPS,
  PLAN_SESSION_FREE_OPS,
  PLAN_SESSION_READ_OPS,
  planGateMode,
} from '../../../../shared/protocol/op-policy.generated.js'
describe('session-free plan op policy', () => {
  it('declares exactly the 16 explicit local ops and never includes scene/write ops', () => {
    expect([...PLAN_SESSION_FREE_OPS].sort()).toEqual(
      [
        'catalog',
        'catalog_help',
        'help_all',
        'gltf_validate',
        'ext_mesh_check',
        'render_state',
        'render_wait',
        'vision_status',
        'vision_analyze',
        'vision_compare',
        'vision_detect',
        'vision_track',
        'vision_pass',
        'vision_selftest',
        'vision_help',
        'vision_infer',
      ].sort(),
    )
    expect(PLAN_SESSION_FREE_OPS).toHaveLength(16)
    for (const op of PLAN_SESSION_FREE_OPS)
      expect(PLAN_SESSION_READ_OPS as readonly string[]).not.toContain(op)
    expect(PLAN_SESSION_FREE_OPS as readonly string[]).toContain('ext_mesh_check')
    for (const op of [
      'audit_mesh',
      'montage',
      'material_apply',
      'shape_search',
      'render_reset',
      'render_guard_install',
    ])
      expect(isSessionFreePlanOp(op)).toBe(false)
    for (const op of PLAN_HOST_LOCAL_OPS) {
      expect(isSessionFreePlanOp(op)).toBe(true)
      expect(PLAN_SESSION_FREE_OPS as readonly string[]).toContain(op)
    }
    for (const op of ['catalog', 'gltf_validate', 'render_state', 'render_wait']) {
      expect(PLAN_READ_ONLY_OPS as readonly string[]).toContain(op)
      expect(isSessionFreePlanOp(op)).toBe(true)
    }
  })
  it('keeps scene read ops requiring a session while no-write grant is distinct', () => {
    expect(planGateMode('audit_mesh', false)).toEqual({
      readOnly: true,
      sessionRead: false,
      needsSession: true,
    })
    expect(planGateMode('catalog', false)).toEqual({
      readOnly: true,
      sessionRead: false,
      needsSession: false,
    })
    expect(planGateMode('ext_mesh_check', false)).toEqual({
      readOnly: true,
      sessionRead: false,
      needsSession: false,
    })
    expect(planGateMode('material_apply', false)).toEqual({
      readOnly: false,
      sessionRead: false,
      needsSession: true,
    })
    expect(planGateMode('animation_report', true)).toMatchObject({
      sessionRead: true,
      needsSession: true,
    })
  })
})
