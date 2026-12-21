import { describe, expect, it } from 'vitest'
import { parameterSchemaSpecToJsonSchema, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { TOOL_PARAM_SCHEMAS } from '../../../../shared/protocol/tool-surface.generated.js'

const runSchema = parameterSchemaSpecToJsonSchema(TOOL_PARAM_SCHEMAS.blender_run)
const runProperties = (runSchema as { properties?: Record<string, unknown> }).properties ?? {}
function accepted(value: Record<string, unknown>): boolean {
  return validateJsonSchemaValue(runSchema, value).length === 0
}

describe('documented blender_run inputs are accepted by the compiled DSH schema', () => {
  it('accepts camera booleans and camera names, and rejects other types', () => {
    expect(accepted({ action: 'submit', kind: 'render', camera: true })).toBe(true)
    expect(accepted({ action: 'submit', kind: 'render', camera: 'Camera' })).toBe(true)
    expect(accepted({ action: 'submit', kind: 'render', camera: 3 })).toBe(false)
  })

  it('accepts tune args as objects or JSON strings', () => {
    expect(accepted({ action: 'tune', op: 'status', args: {} })).toBe(true)
    expect(accepted({ action: 'tune', op: 'status', args: '{}' })).toBe(true)
    expect(accepted({ action: 'tune', op: 'status', args: { engine: 'cycles' } })).toBe(true)
    expect(accepted({ action: 'tune', op: 'status', args: '{"engine":"cycles"}' })).toBe(true)
    expect(accepted({ action: 'tune', op: 'status', args: [] })).toBe(false)
  })

  it('declares and accepts every documented headless field by value', () => {
    const props = runProperties
    const values: Array<[string, unknown]> = [
      ['shots', [{ name: 'iso' }]],
      ['expect', { minNewObjects: 1 }],
      ['hard_exit', false],
      ['gpu', false],
      ['run_id', 'r1'],
      ['include_noise', true],
    ]
    for (const [field, value] of values) {
      expect(Object.keys(props), field).toContain(field)
      expect(
        accepted({ action: 'submit', kind: 'headless', script: 'print(1)', [field]: value }),
        field,
      ).toBe(true)
    }
  })
})
