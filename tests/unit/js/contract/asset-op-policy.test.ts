import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  PLAN_HOST_LOCAL_OPS,
  PLAN_READ_ONLY_OPS,
  PLAN_SESSION_FREE_OPS,
  PLAN_SESSION_READ_OPS,
  isSessionFreePlanOp,
  planGateMode,
} from '../../../../shared/protocol/op-policy.generated.js'

const source = JSON.parse(fs.readFileSync('contracts/source/op-policy.json', 'utf8')) as {
  readOnlyOps: string[]
  hostLocalOps: string[]
  sessionReadOps: string[]
  sessionFreeOps: string[]
  argSessionRules: Record<string, { arg: string; equals: unknown }>
}

const ASSET_READ_OPS = ['asset_list', 'asset_get', 'asset_help']

describe('asset op-policy contract', () => {
  it('adds the three asset read ops without changing host-local or session-read lists', () => {
    expect(source.readOnlyOps).toHaveLength(101)
    expect(source.sessionFreeOps).toHaveLength(19)
    expect(source.hostLocalOps).toEqual([
      'vision_status',
      'vision_analyze',
      'vision_compare',
      'vision_detect',
      'vision_track',
      'vision_pass',
      'vision_selftest',
      'vision_help',
      'vision_infer',
    ])
    expect(source.sessionReadOps).toEqual(['animation_report', 'animation_help'])
    for (const op of ASSET_READ_OPS) {
      expect(source.readOnlyOps, op).toContain(op)
      expect(source.sessionFreeOps, op).toContain(op)
      expect(PLAN_READ_ONLY_OPS as readonly string[], op).toContain(op)
      expect(PLAN_SESSION_FREE_OPS as readonly string[], op).toContain(op)
    }
    expect(PLAN_READ_ONLY_OPS).toHaveLength(101)
    expect(PLAN_SESSION_FREE_OPS).toHaveLength(19)
    expect(PLAN_HOST_LOCAL_OPS).toHaveLength(9)
    expect(PLAN_HOST_LOCAL_OPS as readonly string[]).not.toContain('asset_list')
    expect(PLAN_SESSION_READ_OPS).toHaveLength(2)
    for (const op of ['asset_save', 'asset_import', 'asset_selftest']) {
      expect(PLAN_READ_ONLY_OPS as readonly string[]).not.toContain(op)
      expect(PLAN_SESSION_FREE_OPS as readonly string[]).not.toContain(op)
      expect(isSessionFreePlanOp(op)).toBe(false)
    }
  })

  it('declares the exact argSessionRules table and validates it in the source', () => {
    expect(source.argSessionRules).toEqual({
      asset_list: { arg: 'source', equals: 'current_file' },
      asset_get: { arg: 'ref.source', equals: 'current_file' },
    })
    const keys = Object.keys(source.argSessionRules).sort()
    expect(keys).toEqual(['asset_get', 'asset_list'])
    for (const op of keys) {
      expect(source.sessionFreeOps).toContain(op)
      expect(source.readOnlyOps).toContain(op)
      const rule = source.argSessionRules[op]
      expect(rule.arg.includes('.') || /^[a-z_]+$/.test(rule.arg)).toBe(true)
      expect(typeof rule.equals).toBe('string')
    }
  })

  it('only matches explicit current_file args and never guesses missing/non-object refs', () => {
    expect(isSessionFreePlanOp('asset_list')).toBe(true)
    expect(isSessionFreePlanOp('asset_list', {})).toBe(true)
    expect(isSessionFreePlanOp('asset_list', { source: 'dsh' })).toBe(true)
    expect(isSessionFreePlanOp('asset_list', { source: 'essentials' })).toBe(true)
    expect(isSessionFreePlanOp('asset_list', { source: 'current_file' })).toBe(false)
    expect(isSessionFreePlanOp('asset_get')).toBe(true)
    expect(isSessionFreePlanOp('asset_get', {})).toBe(true)
    expect(isSessionFreePlanOp('asset_get', { ref: { source: 'dsh' } })).toBe(true)
    expect(isSessionFreePlanOp('asset_get', { ref: null })).toBe(true)
    expect(isSessionFreePlanOp('asset_get', { ref: 'current_file' })).toBe(true)
    expect(isSessionFreePlanOp('asset_get', { ref: { source: 'current_file' } })).toBe(false)
    expect(isSessionFreePlanOp('asset_help')).toBe(true)
  })

  it('returns sessionRead/needsSession on rule hits while keeping readOnly as no-write-grant', () => {
    expect(planGateMode('asset_list', false, { source: 'dsh' })).toEqual({
      readOnly: true,
      sessionRead: false,
      needsSession: false,
    })
    expect(planGateMode('asset_list', false, { source: 'current_file' })).toEqual({
      readOnly: true,
      sessionRead: true,
      needsSession: true,
    })
    expect(planGateMode('asset_list', true, { source: 'current_file' })).toEqual({
      readOnly: true,
      sessionRead: true,
      needsSession: true,
    })
    expect(planGateMode('asset_get', false, { ref: { source: 'current_file' } })).toEqual({
      readOnly: true,
      sessionRead: true,
      needsSession: true,
    })
    expect(planGateMode('asset_get', true, { ref: { source: 'current_file' } })).toEqual({
      readOnly: true,
      sessionRead: true,
      needsSession: true,
    })
    expect(planGateMode('asset_get', true, { ref: { source: 'dsh' } })).toEqual({
      readOnly: true,
      sessionRead: false,
      needsSession: false,
    })
    expect(planGateMode('asset_help', true, {})).toEqual({
      readOnly: true,
      sessionRead: false,
      needsSession: false,
    })
    expect(planGateMode('asset_save', false, {})).toEqual({
      readOnly: false,
      sessionRead: false,
      needsSession: true,
    })
    expect(planGateMode('asset_import', false, {})).toEqual({
      readOnly: false,
      sessionRead: false,
      needsSession: true,
    })
    expect(planGateMode('asset_selftest', false, {})).toEqual({
      readOnly: false,
      sessionRead: false,
      needsSession: true,
    })
  })
})
