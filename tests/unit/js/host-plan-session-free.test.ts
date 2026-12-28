import { describe, expect, it } from 'vitest'
import { PLAN_SESSION_FREE_OPS } from '../../../shared/protocol/op-policy.generated.js'
import { opGateMode } from '../../../src/tools/op/session-read.js'
import { planRequestBody } from '../../../src/tools/op/plan.js'
describe('host consumes generated plan gate for session-free ops', () => {
  it('never resolves a session or declares write_scope for the 19 session-free ops', () => {
    for (const op of PLAN_SESSION_FREE_OPS) {
      expect(opGateMode(op, false), op).toMatchObject({ needsSession: false })
      expect(planRequestBody(op, {}, {}, {}).write_scope, op).toBeUndefined()
    }
  })
  it('scene reads resolve a session without write grant; writes still declare scope', () => {
    expect(opGateMode('audit_mesh', false)).toMatchObject({
      sessionRead: false,
      needsSession: true,
    })
    expect(planRequestBody('audit_mesh', {}, {}, {}).write_scope).toBeUndefined()
    expect(opGateMode('material_apply', false)).toMatchObject({
      needsSession: true,
      readOnly: false,
    })
    expect(planRequestBody('material_apply', {}, {}, {}).write_scope).toBe('exclusive')
    expect(
      planRequestBody('material_build', { write_scope: 'collection:X' }, {}, {}).write_scope,
    ).toBe('collection:X')
  })
  it('routes asset current_file args through the session-read gate on host side', () => {
    expect(opGateMode('asset_list', false, { source: 'dsh' })).toMatchObject({
      needsSession: false,
      readOnly: true,
      sessionRead: false,
    })
    expect(opGateMode('asset_list', true, { source: 'current_file' })).toMatchObject({
      needsSession: true,
      sessionRead: true,
    })
    expect(opGateMode('asset_list', false, { source: 'current_file' })).toMatchObject({
      needsSession: true,
      sessionRead: true,
    })
    expect(opGateMode('asset_get', true, { ref: { source: 'current_file' } })).toMatchObject({
      needsSession: true,
      sessionRead: true,
    })
    expect(opGateMode('asset_get', false, { ref: { source: 'dsh' } })).toMatchObject({
      needsSession: false,
    })
    expect(
      planRequestBody('asset_list', {}, { source: 'current_file', dry_run: true }, {}).write_scope,
    ).toBeUndefined()
    expect(
      planRequestBody('asset_get', {}, { ref: { source: 'current_file' } }, {}).write_scope,
    ).toBeUndefined()
    expect(opGateMode('asset_save', false, {})).toEqual({
      readOnly: false,
      sessionRead: false,
      needsSession: true,
    })
    expect(planRequestBody('asset_save', {}, {}, {}).write_scope).toBe('exclusive')
    expect(planRequestBody('asset_import', {}, {}, {}).write_scope).toBe('exclusive')
    expect(planRequestBody('asset_selftest', {}, {}, {}).write_scope).toBe('exclusive')
  })
})
