import { describe, expect, it } from 'vitest'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_VALIDATION,
} from '../../../shared/protocol/tool-surface.generated.js'
import { modelingDirectory } from '../../../src/contracts/modeling-discovery.js'

const names = MODELING_ACTION_DESCRIPTORS.map((d) => d.op)

describe('modeling directory against generated contracts', () => {
  it('distinguishes live effects, immediate solid geometry, independent copies and read-only calculations', () => {
    const directory = modelingDirectory(names)
    const ops = directory.actions.map((x) => x.op)
    expect(ops).toEqual(names)
    expect(new Set(ops).size).toBe(names.length)
    expect(new Set(directory.actions.map((x) => x.family))).toEqual(
      new Set([
        'tasks',
        'observe',
        'modifiers',
        'primitives',
        'geometry',
        'nodes',
        'evaluation',
        'join',
        'mesh',
        'sculpt',
        'surface',
        'shape',
      ]),
    )
    for (const d of MODELING_ACTION_DESCRIPTORS) {
      const detail = modelingDirectory(names, d.op).actions[0]
      expect(detail).toMatchObject({
        op: d.op,
        effect: d.effect,
        summary: d.summary,
        tier: d.tier,
        requires_session: d.owner === 'P',
        requires_write_scope: d.owner === 'P' && d.effect === 'write',
      })
      expect(detail.input).toEqual(MODELING_ACTION_VALIDATION[d.op])
      expect(detail.errors).toEqual(d.errors)
    }
    expect(modelingDirectory(names, 'modeling_effect_add').actions[0].persistence).toEqual([
      'keep_live',
      'bake',
    ])
    expect(modelingDirectory(names, 'modeling_array_create').actions[0].persistence).toEqual([
      'bake',
    ])
  })
  it('keeps disabled and unknown operations out of browse and lookup', () => {
    const shown = ['modeling_gn_sample', 'modeling_gn_sample', 'modeling_unapproved']
    expect(modelingDirectory(shown).actions.map((x) => x.op)).toEqual(['modeling_gn_sample'])
    expect(modelingDirectory(shown, 'modeling_box_create').actions).toEqual([])
    expect(modelingDirectory([], 'not-a-real-operation').actions).toEqual([])
  })
})
