import { describe, expect, it } from 'vitest'
import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_SCHEMAS,
  MODELING_ACTION_VALIDATION,
} from '../../../shared/protocol/tool-surface.generated.js'
import {
  MODELING_OP_POLICY,
  PLAN_SESSION_FREE_OPS,
} from '../../../shared/protocol/op-policy.generated.js'

const op = 'modeling_box_create'
const valid = { length_mm: 2300, width_mm: 1050, height_mm: 360, persistence: 'bake' }

describe('1.26 protected primitive creation', () => {
  it('requires explicit dimensions and bake intent; never accepts ownership or a forged write scope', () => {
    const desc = MODELING_ACTION_DESCRIPTORS.find((item) => String(item.op) === op)
    const identity = {
      owner: 'P',
      tier: 'blender-session',
      roles: ['main', 'sub'],
      effect: 'write',
    }
    expect(desc).toMatchObject(identity)
    expect(Reflect.get(MODELING_OP_POLICY, op)).toMatchObject(identity)
    expect(PLAN_SESSION_FREE_OPS).not.toContain(op)
    const schema: JsonSchemaNode = JSON.parse(
      JSON.stringify(Reflect.get(MODELING_ACTION_SCHEMAS, op)),
    )
    expect(validateJsonSchemaValue(schema, valid)).toEqual([])
    expect(
      validateJsonSchemaValue(schema, { ...valid, x_mm: -250, y_mm: 10, z_mm: 0, name: 'Body' }),
    ).toEqual([])
    const validation = Reflect.get(MODELING_ACTION_VALIDATION, op)
    expect(validation).toMatchObject({
      properties: {
        length_mm: { exclusiveMinimum: 0 },
        width_mm: { exclusiveMinimum: 0 },
        height_mm: { exclusiveMinimum: 0 },
        persistence: { const: 'bake' },
        x_mm: { default: 0 },
        y_mm: { default: 0 },
        z_mm: { default: 0 },
      },
    })
    for (const key of Object.keys(valid)) {
      const incomplete = { ...valid }
      Reflect.deleteProperty(incomplete, key)
      expect(validateJsonSchemaValue(schema, incomplete)).not.toEqual([])
    }
    for (const extra of [
      { owner: 'main' },
      { scope: 'exclusive' },
      { target: {} },
      { persistence: 'keep_live' },
      { x_mm: '1' },
      { caller: 'self' },
    ]) {
      expect(validateJsonSchemaValue(schema, { ...valid, ...extra })).not.toEqual([])
    }
  })
})
