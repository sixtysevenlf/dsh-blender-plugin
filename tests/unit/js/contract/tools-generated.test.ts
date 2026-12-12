import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  parameterSchemaSpecToJsonSchema,
  validateJsonSchemaValue,
  valueSchemaSpecToJsonSchema,
} from '@deepseek-ai/dsh-tools'
import {
  TOOL_ACTION_SETS,
  TOOL_NAMES,
  TOOL_OUTPUT_SCHEMAS,
  TOOL_PARAM_SCHEMAS,
  TOOL_SCHEMA_VERSION,
  type ToolName,
} from '../../../../shared/protocol/tool-surface.generated.js'

const ROOT = path.resolve(__dirname, '../../../..')

function sourceTools(): {
  tools: Array<{
    name: string
    actions: string[]
    opSubactions?: Record<string, string[]>
  }>
} {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts/source/tools.json'), 'utf8')) as {
    tools: Array<{ name: string; actions: string[]; opSubactions?: Record<string, string[]> }>
  }
}

function catalogOps(): string[] {
  const catalog = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'contracts/source/catalog.json'), 'utf8'),
  ) as { families: Array<{ opOrder?: string[] }> }
  return catalog.families.flatMap((family) => family.opOrder ?? [])
}

function failureEnvelope(code: string): Record<string, unknown> {
  return {
    text: 'failed',
    envelope: {
      ok: false,
      code,
      error: code,
      hint: 'fix it',
      stage: 'transport',
      http: 503,
      retryable: true,
      message: 'failed',
      next_action: 'retry',
    },
  }
}

describe('generated tool surface', () => {
  it('exports the six tool names declared in tools.json', () => {
    const names = sourceTools().tools.map((tool) => tool.name)
    expect([...TOOL_NAMES]).toEqual(names)
    expect(TOOL_SCHEMA_VERSION).toMatch(/^v\d+$/)
  })

  it('exports exactly the declared action sets', () => {
    const tools = sourceTools().tools
    for (const tool of tools) {
      expect(TOOL_ACTION_SETS[tool.name as ToolName]).toEqual(tool.actions)
    }
  })

  it('declares action only for tools that have actions', () => {
    for (const name of ['blender_inspect', 'blender_py', 'blender_see'] as const) {
      const params = TOOL_PARAM_SCHEMAS[name] as Record<string, unknown>
      expect(params.action, name).toBeUndefined()
    }
    for (const name of ['blender_op', 'blender_run', 'blender_session'] as const) {
      const params = TOOL_PARAM_SCHEMAS[name] as { action?: { enum?: readonly string[] } }
      expect(params.action?.enum, name).toEqual([...TOOL_ACTION_SETS[name]])
    }
  })

  it('unions the 239 catalog ops with the declared loop/opt/preset subactions', () => {
    const ops = catalogOps()
    expect(ops).toHaveLength(239)
    const opTool = sourceTools().tools.find((tool) => tool.name === 'blender_op')!
    const subactions = Object.values(opTool.opSubactions ?? {}).flat()
    expect(subactions.length).toBeGreaterThan(0)
    const expected = [...new Set([...ops, ...subactions])]
    const param = TOOL_PARAM_SCHEMAS.blender_op as {
      op?: { enum?: readonly string[] }
    }
    const enumOps = [...(param.op?.enum ?? [])]
    expect(enumOps).toEqual(expected)
    expect(enumOps.length).toBe(expected.length)
    // Every catalog op is present; the only extra names are the declared subactions.
    const catalogSet = new Set(ops)
    const extra = enumOps.filter((op) => !catalogSet.has(op))
    expect(new Set(extra)).toEqual(new Set(subactions.filter((op) => !catalogSet.has(op))))
    expect(enumOps).not.toContain('asm_scan')
    expect(enumOps).not.toContain('definitely_not_an_op')
  })

  it('accepts a PlanReceipt only on blender_op success', () => {
    const receipt = {
      text: 'ok',
      envelope: {
        contract: 'receipt.v2',
        op: 'object.create',
        verdict: 'pass',
        summary: 'created',
        top_defects: [],
        next: [],
        images: [],
        provenance: { ms: 1 },
      },
    }
    const opSchema = valueSchemaSpecToJsonSchema(TOOL_OUTPUT_SCHEMAS.blender_op)
    const sessionSchema = valueSchemaSpecToJsonSchema(TOOL_OUTPUT_SCHEMAS.blender_session)
    expect(validateJsonSchemaValue(opSchema, receipt)).toEqual([])
    expect(validateJsonSchemaValue(sessionSchema, receipt).length).toBeGreaterThan(0)
  })

  it('rejects an unregistered failure code and accepts a registered one', () => {
    const schema = valueSchemaSpecToJsonSchema(TOOL_OUTPUT_SCHEMAS.blender_session)
    expect(
      validateJsonSchemaValue(schema, failureEnvelope('definitely_not_a_code')).length,
    ).toBeGreaterThan(0)
    expect(validateJsonSchemaValue(schema, failureEnvelope('backend_unreachable'))).toEqual([])
  })

  it('compiles every parameter spec with the DSH compiler', () => {
    for (const name of TOOL_NAMES) {
      const schema = parameterSchemaSpecToJsonSchema(TOOL_PARAM_SCHEMAS[name])
      expect(schema.type, name).toBe('object')
    }
  })
})
