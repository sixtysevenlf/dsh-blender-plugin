import { describe, expect, it } from 'vitest'
import {
  parameterSchemaSpecToJsonSchema,
  validateJsonSchemaValue,
  valueSchemaSpecToJsonSchema,
} from '@deepseek-ai/dsh-tools'
import {
  TOOL_ACTION_SETS,
  TOOL_NAMES,
  TOOL_OP_PLAN_OPS,
  TOOL_OP_SUBACTIONS,
  TOOL_OUTPUT_SCHEMAS,
  TOOL_PARAM_SCHEMAS,
  TOOL_SCHEMA_VERSION,
  type ToolName,
} from '../../../../shared/protocol/tool-surface.generated.js'
import { PLAN_CATALOG } from '../../../../runtime/catalog/data.generated.js'
import { TOOL_DETAIL } from '../../../../runtime/catalog/tools.js'
import { catalogPayload } from '../../../../runtime/core/output/render.js'
import { actualAttachmentRef, sourceTools } from './attachment-fixtures.js'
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
function schemaFor(name: ToolName) {
  return valueSchemaSpecToJsonSchema(TOOL_OUTPUT_SCHEMAS[name])
}

describe('generated tool surface', () => {
  it('exports the six tool names declared in tools.json', () => {
    expect([...TOOL_NAMES]).toEqual(sourceTools().tools.map((tool) => tool.name))
    expect(TOOL_SCHEMA_VERSION).toMatch(/^v\d+$/)
  })
  it('exports exactly the declared action sets', () => {
    for (const tool of sourceTools().tools)
      expect(TOOL_ACTION_SETS[tool.name as ToolName]).toEqual(tool.actions)
  })
  it('declares action only for tools that have actions', () => {
    for (const name of ['blender_inspect', 'blender_py', 'blender_see'] as const)
      expect((TOOL_PARAM_SCHEMAS[name] as Record<string, unknown>).action, name).toBeUndefined()
    for (const name of ['blender_op', 'blender_run', 'blender_session'] as const) {
      const params = TOOL_PARAM_SCHEMAS[name] as { action?: { enum?: readonly string[] } }
      expect(params.action?.enum, name).toEqual([...TOOL_ACTION_SETS[name]])
    }
  })
  it('projects runtime public names, meta ops and subactions into the 254-value enum', () => {
    const runtimeNames = PLAN_CATALOG.flatMap((family) =>
      family.ops.map((op) => family.prefix + op),
    )
    expect(PLAN_CATALOG).toHaveLength(36)
    expect(runtimeNames).toHaveLength(239)
    expect(new Set(runtimeNames).size).toBe(238)
    const opTool = sourceTools().tools.find((tool) => tool.name === 'blender_op')!
    const subactions = Object.values(opTool.opSubactions ?? {}).flat()
    const expected = [
      ...new Set([...runtimeNames, 'catalog', 'catalog_help', 'help_all', ...subactions]),
    ]
    expect(expected).toHaveLength(254)
    const param = TOOL_PARAM_SCHEMAS.blender_op as { op?: { enum?: readonly string[] } }
    const enumOps = [...(param.op?.enum ?? [])]
    expect(new Set(enumOps)).toEqual(new Set(expected))
    expect(enumOps).toHaveLength(254)
    expect([...TOOL_OP_PLAN_OPS].sort()).toEqual(
      [...new Set([...runtimeNames, 'catalog', 'catalog_help', 'help_all'])].sort(),
    )
    for (const name of [
      'audit_help',
      'sculpt_help',
      'asm_scan',
      'material_scan',
      'uv_stats',
      'sweep_build',
      'montage',
      'catalog',
      'catalog_help',
      'help_all',
    ])
      expect(enumOps).toContain(name)
    for (const bad of ['asm_fix_clash', 'scene', 'stats', 'build'])
      expect(enumOps).not.toContain(bad)
  })
  it('exports action-scoped subactions exactly from tools.json', () => {
    const opTool = sourceTools().tools.find((tool) => tool.name === 'blender_op')!
    expect(TOOL_OP_SUBACTIONS.loop).toHaveLength(7)
    expect(TOOL_OP_SUBACTIONS.opt).toHaveLength(3)
    expect(TOOL_OP_SUBACTIONS.preset).toHaveLength(8)
    expect(TOOL_OP_SUBACTIONS).toEqual(opTool.opSubactions)
    for (const meta of ['catalog', 'catalog_help', 'help_all']) {
      for (const group of Object.values(TOOL_OP_SUBACTIONS))
        expect(group as readonly string[]).not.toContain(meta)
    }
  })
  it('keeps tool guidance on resolvable public help ops', () => {
    const enumOps = new Set(
      (TOOL_PARAM_SCHEMAS.blender_op as { op: { enum: readonly string[] } }).op.enum,
    )
    expect(enumOps.has('audit_help')).toBe(true)
    expect(enumOps.has('sculpt_help')).toBe(true)
    expect(TOOL_DETAIL.op).toContain('op="audit_help"')
    expect(String(catalogPayload({}).text)).toContain('op="sculpt_help"')
  })
  it('accepts a text-only success for every action shape including real AttachmentRef objects', async () => {
    const ref = await actualAttachmentRef()
    const refWithName = { ...ref, name: 'probe.png' }
    for (const name of TOOL_NAMES) {
      const schema = schemaFor(name)
      expect(validateJsonSchemaValue(schema, { text: 'ok' }), name).toEqual([])
      expect(
        validateJsonSchemaValue(schema, { text: 'ok', image: ref }),
        name + ' single no-name',
      ).toEqual([])
      expect(
        validateJsonSchemaValue(schema, { text: 'ok', image: refWithName }),
        name + ' single name',
      ).toEqual([])
      expect(
        validateJsonSchemaValue(schema, { text: 'ok', images: [ref, refWithName] }),
        name + ' many',
      ).toEqual([])
    }
  })
  it('rejects missing required fields, extra properties and string ids for every tool', async () => {
    const ref = await actualAttachmentRef()
    const fields = ['attachmentId', 'mediaType', 'bytes', 'width', 'height'] as const
    for (const name of TOOL_NAMES) {
      const schema = schemaFor(name)
      expect(
        validateJsonSchemaValue(schema, { text: 'ok', image: 'att-123' }).length,
        name + ' bare image',
      ).toBeGreaterThan(0)
      expect(
        validateJsonSchemaValue(schema, { text: 'ok', images: ['att-123'] }).length,
        name + ' bare images',
      ).toBeGreaterThan(0)
      expect(
        validateJsonSchemaValue(schema, { text: 'ok', image: { ...ref, extra: true } }).length,
        name + ' extra',
      ).toBeGreaterThan(0)
      for (const field of fields) {
        const broken: Record<string, unknown> = { ...ref }
        delete broken[field]
        expect(
          validateJsonSchemaValue(schema, { text: 'ok', image: broken }).length,
          name + ' missing ' + field,
        ).toBeGreaterThan(0)
      }
    }
  })
  it('accepts a PlanReceipt only on blender_op success and keeps failures registered', async () => {
    const receipt = {
      text: 'ok',
      images: [await actualAttachmentRef()],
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
    expect(validateJsonSchemaValue(schemaFor('blender_op'), receipt)).toEqual([])
    for (const other of TOOL_NAMES.filter((n) => n !== 'blender_op'))
      expect(validateJsonSchemaValue(schemaFor(other), receipt).length).toBeGreaterThan(0)
    const schema = schemaFor('blender_session')
    expect(
      validateJsonSchemaValue(schema, failureEnvelope('definitely_not_a_code')).length,
    ).toBeGreaterThan(0)
    expect(validateJsonSchemaValue(schema, failureEnvelope('backend_unreachable'))).toEqual([])
  })
  it('compiles every parameter spec with the DSH compiler and accepts documented inputs', () => {
    for (const name of TOOL_NAMES)
      expect(parameterSchemaSpecToJsonSchema(TOOL_PARAM_SCHEMAS[name]).type, name).toBe('object')
    const run = parameterSchemaSpecToJsonSchema(TOOL_PARAM_SCHEMAS.blender_run)
    const check = (value: Record<string, unknown>) => validateJsonSchemaValue(run, value).length
    expect(check({ action: 'submit', kind: 'render', camera: true })).toBe(0)
    expect(check({ action: 'submit', kind: 'render', camera: 'Camera' })).toBe(0)
    expect(check({ action: 'tune', op: 'status', args: {} })).toBe(0)
    expect(check({ action: 'tune', op: 'status', args: '{}' })).toBe(0)
    expect(check({ action: 'tune', args: [] })).toBeGreaterThan(0)
    for (const [field, value] of Object.entries({
      shots: [{ name: 'iso' }],
      expect: { minNewObjects: 1 },
      hard_exit: false,
      gpu: 'auto',
      run_id: 'r1',
      include_noise: true,
    })) {
      expect(
        check({ action: 'submit', kind: 'headless', script: 'print(1)', [field]: value }),
        field,
      ).toBe(0)
      if (!['shots', 'expect'].includes(field))
        expect(
          check({ action: 'submit', kind: 'headless', script: 'print(1)', [field]: null }),
          field + ' type',
        ).toBeGreaterThan(0)
    }
    const op = parameterSchemaSpecToJsonSchema(TOOL_PARAM_SCHEMAS.blender_op)
    expect(
      validateJsonSchemaValue(op, {
        action: 'preset',
        op: 'save',
        data: { 'inputs.Roughness': 0.4 },
      }),
    ).toEqual([])
    expect(
      validateJsonSchemaValue(op, {
        action: 'preset',
        op: 'save',
        data: '{"inputs.Roughness":0.4}',
      }),
    ).toEqual([])
  })
})
