import { describe, expect, it } from 'vitest'
import {
  HOST_FEATURES,
  captureDefaultsFrom,
  diagnosticsDefaultsFrom,
  engineDefaultFrom,
  featuresListFrom,
} from '../../../runtime/settings-values.js'
import { planEngine } from '../../../runtime/services/jobs/executors/args.js'

describe('session preferences (settings > config > built-in)', () => {
  it('normalises engine aliases and rejects unknown names', () => {
    expect(engineDefaultFrom({ engine: { default: 'EEVEE' } })).toBe('eevee')
    expect(engineDefaultFrom({ engine: { default: 'blender_eevee_next' } })).toBe('eevee')
    expect(engineDefaultFrom({ engineDefault: 'cycles' })).toBe('cycles')
    expect(engineDefaultFrom({ engine: { default: 'octane' } })).toBe('')
    expect(engineDefaultFrom({})).toBe('')
  })

  it('uppercases a valid shading and drops an invalid one', () => {
    expect(captureDefaultsFrom({ capture: { shading: 'solid' } }).shading).toBe('SOLID')
    expect(captureDefaultsFrom({ capture: { shading: 'xray' } }).shading).toBeNull()
    expect(captureDefaultsFrom({}).shading).toBeNull()
  })

  it('treats capture booleans as tri-state for overlays and default-true elsewhere', () => {
    const defaults = captureDefaultsFrom({})
    expect(defaults.overlays).toBeNull()
    expect(defaults.background).toBe(true)
    expect(defaults.color_management).toBe(true)
    const explicit = captureDefaultsFrom({
      capture: { overlays: false, background: false, colorManagement: false },
    })
    expect(explicit).toEqual({
      overlays: false,
      background: false,
      color_management: false,
      shading: null,
    })
    expect(captureDefaultsFrom({ capture: { color_management: false } }).color_management).toBe(
      false,
    )
  })

  it('reads diagnostics probes from either spelling', () => {
    expect(diagnosticsDefaultsFrom({ diagnostics: { readbackProbe: 'always' } })).toEqual({
      readback_probe: 'always',
      timings: false,
    })
    expect(
      diagnosticsDefaultsFrom({ diagnostics: { readback_probe: 'once', timings: true } }),
    ).toEqual({
      readback_probe: 'once',
      timings: true,
    })
    expect(diagnosticsDefaultsFrom({}).readback_probe).toBe('once')
  })

  it('advertises the host capabilities plus configured extras, sorted and unique', () => {
    expect(featuresListFrom({})).toEqual([...HOST_FEATURES].sort())
    expect(featuresListFrom({ features: ['reload', 'extra.one'] })).toEqual(
      [...new Set([...HOST_FEATURES, 'extra.one'])].sort(),
    )
    expect(featuresListFrom({ features: { supported: ['extra.two'] } })).toContain('extra.two')
  })
})

describe('planEngine prefers the session default', () => {
  it('returns null when neither the call nor the fallback names an engine', () => {
    expect(planEngine(undefined)).toBeNull()
    expect(planEngine('')).toBeNull()
    expect(planEngine(null, '')).toBeNull()
  })

  it('uses the fallback only when the call is empty', () => {
    expect(planEngine('', 'eevee')).toMatchObject({
      kind: 'eevee',
      expr: '("BLENDER_EEVEE_NEXT" if (4, 2, 0) <= bpy.app.version < (5, 0, 0) else "BLENDER_EEVEE")',
    })
    expect(planEngine('cycles', 'eevee')).toEqual({ kind: 'cycles', expr: '"CYCLES"' })
    expect(planEngine('workbench')).toEqual({ kind: 'workbench', expr: '"BLENDER_WORKBENCH"' })
  })

  it('rejects an unknown engine instead of silently keeping the scene engine', () => {
    expect(() => planEngine('octane')).toThrow(/engine/)
  })
})
