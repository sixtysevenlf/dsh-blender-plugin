import { describe, expect, it } from 'vitest'
import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_SCHEMAS,
} from '../../../shared/protocol/tool-surface.generated.js'
import {
  MODELING_OP_POLICY,
  PLAN_SESSION_FREE_OPS,
} from '../../../shared/protocol/op-policy.generated.js'

const op = 'modeling_evaluate'
const parameters = {
  target: {
    id: '02e42651-63f5-4d25-a6fd-fa884bdd18dd',
    kind: 'object',
    generation: 0,
    revision: 1,
  },
  task_id: 'shape-01',
  acceptance_version: 1,
}

describe('1.24 protected evaluation', () => {
  it('requires a session and never admits a write or a user-authored verdict', () => {
    const descriptor = MODELING_ACTION_DESCRIPTORS.find((entry) => String(entry.op) === op)
    const meta = { owner: 'P', tier: 'blender-session', effect: 'read', roles: ['main', 'sub'] }
    expect(descriptor).toMatchObject(meta)
    expect(Reflect.get(MODELING_OP_POLICY, op)).toMatchObject(meta)
    expect(PLAN_SESSION_FREE_OPS).not.toContain(op)
    const schema: JsonSchemaNode = JSON.parse(JSON.stringify(MODELING_ACTION_SCHEMAS[op]))
    expect(validateJsonSchemaValue(schema, parameters)).toEqual([])
    for (const field of Object.keys(parameters)) {
      const copy = { ...parameters }
      Reflect.deleteProperty(copy, field)
      expect(validateJsonSchemaValue(schema, copy)).not.toEqual([])
    }
    for (const field of [
      'scope',
      'role',
      'evidence',
      'verdict',
      'rule_version',
      'session_id',
      'provider',
      'override',
    ]) {
      expect(validateJsonSchemaValue(schema, { ...parameters, [field]: 'pass' })).not.toEqual([])
    }
  })
})
