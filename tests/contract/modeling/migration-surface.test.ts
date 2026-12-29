import { describe, expect, it } from 'vitest'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_SCHEMAS,
  MODELING_ACTION_VALIDATION,
} from '../../../shared/protocol/tool-surface.generated.js'
import { MODELING_OP_POLICY } from '../../../shared/protocol/op-policy.generated.js'
const scene =
  `effect_list effect_add effect_set effect_move effect_enable effect_remove effect_bake cylinder_create prism_create loft_create stack_create boolean_cut hole_cut slots_cut bevel_bake shade_auto shade_flat normals_recalc mirror_create array_create join_world_space mesh_repair mesh_decimate sculpt_remesh sculpt_multires sculpt_displace`.split(
    ' ',
  )
const compute =
  `surface_spec_normalize surface_mesh_data shape_plan shape_draft shape_draft_check shape_help`.split(
    ' ',
  )
const op = (name: string) => 'modeling_' + name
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
})
