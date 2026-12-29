import { describe, expect, it } from 'vitest'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_SCHEMAS,
  MODELING_ACTION_VALIDATION,
} from '../../../shared/protocol/tool-surface.generated.js'
import { MODELING_OP_POLICY } from '../../../shared/protocol/op-policy.generated.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pkgPath } from '../../helpers/pkg.js'

const corpus = () =>
  JSON.parse(readFileSync(pkgPath('contracts', 'source', 'modeling.json'), 'utf8'))
const scene =
  `effect_list effect_add effect_set effect_move effect_enable effect_remove effect_bake cylinder_create prism_create loft_create stack_create boolean_cut hole_cut slots_cut bevel_bake shade_auto shade_flat normals_recalc mirror_create array_create join_world_space mesh_repair mesh_decimate sculpt_remesh sculpt_multires sculpt_displace`.split(
    ' ',
  )
const compute =
  `surface_spec_normalize surface_mesh_data shape_plan shape_draft shape_draft_check shape_help`.split(
    ' ',
  )
const op = (name: string) => 'modeling_' + name
const code = async () => import(pathToFileURL(join(pkgPath('scripts'), 'gen', 'modeling.mjs')).href)

describe('incremental migration from the published 30-action surface', () => {
  it('retains exact ordered additions and execution policies', () => {
    const rows = MODELING_ACTION_DESCRIPTORS.slice(30)
    expect(rows.map((d) => d.op)).toEqual([...scene, ...compute].map(op))
    for (const item of rows) {
      const pure = compute.map(op).includes(item.op)
      const identity = {
        owner: pure ? 'C' : 'P',
        tier: pure ? 'pure-compute' : 'blender-session',
        effect: pure || String(item.op) === op('effect_list') ? 'read' : 'write',
      }
      expect(item).toMatchObject(identity)
      expect(Reflect.get(MODELING_OP_POLICY, item.op)).toMatchObject(identity)
      for (const table of [MODELING_ACTION_SCHEMAS, MODELING_ACTION_VALIDATION]) {
        const schema = Reflect.get(table, item.op)
        expect(schema.additionalProperties).toBe(false)
        for (const key of [
          'owner',
          'actor',
          'role',
          'scope',
          'callback',
          'script',
          'caller',
          'checkpoint',
        ])
          expect(schema.properties).not.toHaveProperty(key)
      }
    }
  })
  it('limits optional field records and nested vector data and rejects unauthorised mutation of the compute tier', async () => {
    const { parseModeling } = await code()
    const src = corpus()
    const parse = (s: typeof src) => parseModeling(JSON.stringify(s), new Set(src.errors.existing))
    const model = parse(src)
    expect(model.counts).toEqual({ total: 62, hostLocal: 8, blenderSession: 48, pureCompute: 6 })
    expect(Object.keys(model.pythonActions)).toHaveLength(48)
    expect(model.validation.modeling_effect_add.properties.parameters).toMatchObject({
      additionalProperties: false,
      required: [],
    })
    expect(model.validation.modeling_loft_create.properties.rings_mm.items.items).toMatchObject({
      minItems: 3,
      maxItems: 3,
      items: { type: 'number' },
    })
    for (const patch of [
      { effect: 'write' },
      { owner: 'H', tier: 'host-local' },
      { owner: 'P', tier: 'blender-session' },
    ]) {
      const bad = structuredClone(src)
      Object.assign(bad.actions.at(-1), patch)
      expect(() => parse(bad)).toThrow()
    }
    for (const desc of [
      { $array: 'gn_number', minItems: 3, maxItems: 1 },
      { $array: 'missing', minItems: 1 },
      { $fields: { axis: 'text' }, required: ['owner'] },
      { $fields: { constructor: 'text' }, required: [] },
      { $array: 'gn_number', minItems: 2, open: true },
    ]) {
      const bad = structuredClone(src)
      bad.types.bad_descriptor = desc
      expect(() => parse(bad)).toThrow()
    }
  })
})
