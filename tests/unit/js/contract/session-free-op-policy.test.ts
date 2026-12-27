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
  it('declares exactly the 19 explicit local ops and never includes scene/write ops', () => {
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
        'asset_list',
        'asset_get',
        'asset_help',
      ].sort(),
    )
    expect(PLAN_SESSION_FREE_OPS).toHaveLength(19)
    expect(PLAN_READ_ONLY_OPS).toHaveLength(101)
    for (const op of ['asset_list', 'asset_get', 'asset_help']) {
      expect(isSessionFreePlanOp(op), op).toBe(true)
    }
    expect(isSessionFreePlanOp('asset_list', { source: 'current_file' })).toBe(false)
    expect(isSessionFreePlanOp('asset_list', { source: 'dsh' })).toBe(true)
    expect(isSessionFreePlanOp('asset_list', {})).toBe(true)
    expect(isSessionFreePlanOp('asset_get', { ref: { source: 'current_file' } })).toBe(false)
    expect(isSessionFreePlanOp('asset_get', { ref: { source: 'dsh' } })).toBe(true)
    expect(isSessionFreePlanOp('asset_save')).toBe(false)
    expect(isSessionFreePlanOp('asset_import')).toBe(false)
    expect(isSessionFreePlanOp('asset_selftest')).toBe(false)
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
  it('applies argSessionRules to asset current_file queries even on dry_run', () => {
    expect(planGateMode('asset_list', false, { source: 'dsh' })).toEqual({
      readOnly: true,
      sessionRead: false,
      needsSession: false,
    })
    expect(planGateMode('asset_list', true, { source: 'current_file' })).toEqual({
      readOnly: true,
      sessionRead: true,
      needsSession: true,
    })
    expect(planGateMode('asset_list', false, { source: 'current_file' })).toMatchObject({
      sessionRead: true,
      needsSession: true,
    })
    expect(
      planGateMode('asset_get', true, { ref: { source: 'current_file' } }),
    ).toMatchObject({
      sessionRead: true,
      needsSession: true,
    })
    expect(planGateMode('asset_get', true, { ref: { source: 'dsh' } })).toEqual({
      readOnly: true,
      sessionRead: false,
      needsSession: false,
    })
    expect(planGateMode('asset_save', false, {})).toEqual({
      readOnly: false,
      sessionRead: false,
      needsSession: true,
    })
  })
})
