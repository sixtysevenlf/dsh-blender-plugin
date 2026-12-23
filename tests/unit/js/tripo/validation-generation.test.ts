import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TRIPO_ERROR_RETRYABLE, TripoModuleError } from '../../../../runtime/tripo/errors.js'
import { validateTripoRequest } from '../../../../runtime/tripo/capabilities.js'
import type {
  TripoCallContext,
  TripoInput,
  TripoJson,
  TripoRequest,
} from '../../../../runtime/tripo/types.js'

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const oracle = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'tests/fixtures/tripo/official-oracle.json'), 'utf8'),
) as {
  capabilities: Record<string, any>
  models: Array<{ id: string; selectable: boolean }>
}

const UUID = '550e8400-e29b-41d4-a716-446655440000'
const TOKEN_A: TripoInput = { kind: 'file_token', value: 'file_image01' }
const TOKEN_B: TripoInput = { kind: 'file_token', value: 'file_image02' }
const TOKEN_C: TripoInput = { kind: 'file_token', value: 'file_image03' }
const TOKEN_D: TripoInput = { kind: 'file_token', value: 'file_image04' }

const THREED_CAPS = ['text_to_model', 'image_to_model', 'multiview_to_model'] as const
const IMAGE_CAPS = ['text_to_image', 'image_to_image'] as const
const GENERATION_CAPS = [
  'text_to_model',
  'image_to_model',
  'multiview_to_model',
  'image_to_splat',
  'text_to_image',
  'image_to_image',
  'image_to_multiview',
  'edit_multiview',
] as const

let workspace: string
let context: TripoCallContext
let fetchSpy: ReturnType<typeof vi.spyOn>

function baseInputs(cap: string): TripoRequest['inputs'] {
  switch (cap) {
    case 'text_to_model':
    case 'text_to_image':
      return { prompt: { kind: 'text', value: 'a red fox' } }
    case 'image_to_model':
    case 'image_to_splat':
    case 'image_to_multiview':
      return { input: TOKEN_A }
    case 'multiview_to_model':
      return { inputs: [TOKEN_A, TOKEN_B] }
    case 'image_to_image':
      return { input: TOKEN_A }
    case 'edit_multiview':
      return { input: { kind: 'task_id', value: UUID } }
    default:
      throw new Error('unknown capability ' + cap)
  }
}

function baseRequest(
  cap: string,
  model?: string,
  params?: Record<string, TripoJson>,
  inputs?: TripoRequest['inputs'],
): TripoRequest {
  const resolvedParams =
    params ??
    (cap === 'image_to_image'
      ? { prompt: 'make it blue' }
      : cap === 'edit_multiview'
        ? { prompts: [{ view: 'front', prompt: 'red shirt' }] }
        : {})
  return {
    capability: cap as TripoRequest['capability'],
    ...(model !== undefined ? { model } : {}),
    inputs: inputs ?? baseInputs(cap),
    params: resolvedParams,
  }
}

function imageRequest(
  cap: (typeof IMAGE_CAPS)[number],
  model: string | undefined,
  params: Record<string, TripoJson>,
  inputs?: TripoRequest['inputs'],
): TripoRequest {
  if (cap === 'image_to_image') {
    return baseRequest(cap, model, { prompt: 'x', ...params }, inputs)
  }
  return baseRequest(cap, model, params, inputs)
}

function captureError(fn: () => unknown): TripoModuleError {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(TripoModuleError)
    return error as TripoModuleError
  }
  throw new Error('expected TripoModuleError')
}

function expectInvalid(request: TripoRequest, field: string, ruleId?: string): TripoModuleError {
  const error = captureError(() => validateTripoRequest(request, context))
  expect(error.code).toBe('tripo_invalid_request')
  expect(error.retryable).toBe(TRIPO_ERROR_RETRYABLE.tripo_invalid_request)
  expect(error.details).toMatchObject({ field })
  if (ruleId !== undefined) expect(error.details).toMatchObject({ ruleId })
  return error
}

function expectModelError(request: TripoRequest): TripoModuleError {
  const error = captureError(() => validateTripoRequest(request, context))
  expect(error.code).toBe('tripo_model_unsupported')
  expect(error.details).toMatchObject({ field: 'model' })
  return error
}

function assertOutcomeMatchesOracle(
  cap: string,
  validated: ReturnType<typeof validateTripoRequest>,
) {
  const spec = oracle.capabilities[cap]
  expect(validated.outcome.kind).toBe(spec.outcome.kind)
  expect(validated.outcome.fileRoles).toEqual(
    (spec.outcome.files as Array<{ role: string }>).map((entry) => entry.role),
  )
  expect(validated.outcome.dataFields).toEqual(
    (spec.outcome.data as Array<{ field: string }>).map((entry) => entry.field),
  )
}

function assertParamsAgainstOracle(cap: string, params: Record<string, TripoJson>) {
  const fields = oracle.capabilities[cap].validation.fields as Record<string, any>
  for (const [key, value] of Object.entries(params)) {
    expect(fields, `${cap}.${key} in oracle`).toHaveProperty(key)
    const field = fields[key]
    if (field.values) expect(field.values).toContain(value)
    if (field.type === 'boolean') expect(typeof value).toBe('boolean')
    if (field.type === 'integer' || field.type === 'number') expect(typeof value).toBe('number')
    if (field.type === 'string' || field.type === 'enum') expect(typeof value).toBe('string')
  }
}

function assertInputsAgainstOracle(cap: string, inputs: Record<string, TripoInput | TripoInput[]>) {
  const policy = oracle.capabilities[cap].inputPolicy as Record<string, any>
  for (const key of Object.keys(inputs)) expect(policy).toHaveProperty(key)
}

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-validation-generation-'))
  context = { workspaceDir: workspace }
  fetchSpy = vi.spyOn(globalThis, 'fetch')
})

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled()
  fetchSpy.mockRestore()
  fs.rmSync(workspace, { recursive: true, force: true })
})

describe('Tripo generation validation (table-driven)', () => {
  it('accepts every selectable model of the 8 generation capabilities and matches oracle', () => {
    for (const cap of GENERATION_CAPS) {
      const spec = oracle.capabilities[cap]
      if (spec.models.length > 0) {
        for (const model of spec.models as string[]) {
          const request = baseRequest(cap, model)
          const validated = validateTripoRequest(request, context)
          expect(validated.capability).toBe(cap)
          expect(validated.model).toBe(model)
          assertOutcomeMatchesOracle(cap, validated)
          assertParamsAgainstOracle(cap, validated.params)
          assertInputsAgainstOracle(
            cap,
            request.inputs as Record<string, TripoInput | TripoInput[]>,
          )
        }
      } else {
        const validated = validateTripoRequest(baseRequest(cap), context)
        expect(validated.model).toBeUndefined()
        assertOutcomeMatchesOracle(cap, validated)
      }
    }
    // Model defaults are the documented ones, not invented.
    expect(validateTripoRequest(baseRequest('text_to_image'), context).model).toBe(
      oracle.capabilities.text_to_image.defaultModel,
    )
    expect(validateTripoRequest(baseRequest('image_to_image'), context).model).toBe(
      oracle.capabilities.image_to_image.defaultModel,
    )
    expect(oracle.capabilities.text_to_image.defaultModel).toBe('seedream_v4')
    expect(oracle.capabilities.image_to_image.defaultModel).toBe('seedream_v5')
  })

  it('rejects missing required models and unsupported/retired/non-listed models', () => {
    for (const cap of THREED_CAPS) {
      const inputs = baseInputs(cap)
      expectInvalid({ capability: cap, inputs, params: {} }, 'model')
    }
    // retired H model and retired image model are never selectable
    for (const cap of ['text_to_model', 'image_to_model', 'multiview_to_model'] as const) {
      expectModelError(baseRequest(cap, 'v2.5-20250123'))
    }
    expectModelError(baseRequest('text_to_image', 'chat_image_1'))
    expectModelError(baseRequest('text_to_image', 'chat_image_1.5'))
    // seedream_v4 is text-to-image only
    expectModelError(baseRequest('image_to_image', 'seedream_v4'))
    // capabilities that document no model reject any model instead of ignoring it
    for (const cap of ['image_to_splat', 'image_to_multiview', 'edit_multiview']) {
      expectInvalid(baseRequest(cap, 'v3.5-20261108'), 'model')
    }
    // image_to_multiview accepts task_id/file_token/url; edit_multiview only task_id
    expectInvalid(baseRequest('image_to_multiview', undefined, {}, {}), 'input')
    expectInvalid(
      baseRequest(
        'image_to_multiview',
        undefined,
        {},
        {
          input: { kind: 'text', value: 'x' },
        },
      ),
      'input',
    )
    expectInvalid(
      baseRequest(
        'image_to_multiview',
        undefined,
        {},
        { input: { kind: 'task_id', value: 'not-a-uuid' } },
      ),
      'input',
    )
    expectInvalid(baseRequest('edit_multiview', undefined, {}, { input: TOKEN_A }), 'input')
    expectInvalid(
      baseRequest(
        'edit_multiview',
        undefined,
        {},
        { input: { kind: 'url', value: 'https://example.com/a.png' } },
      ),
      'input',
    )
    expectInvalid(
      baseRequest('edit_multiview', undefined, {}, { input: { kind: 'task_id', value: 'bad' } }),
      'input',
    )
    expect(oracle.capabilities.edit_multiview.inputPolicy.input.taskIdUpstreamTypes).toEqual([
      'image_to_multiview',
    ])
    expect(oracle.capabilities.edit_multiview.inputPolicy.input.onExpired).toBe('restricted')
  })

  it('covers every conditional rule of the 3D generation capabilities', () => {
    const scenarios: Array<{
      rule: string
      model: string
      params: Record<string, TripoJson>
      field: string
    }> = [
      { rule: 'h35_no_quad', model: 'v3.5-20261108', params: { quad: true }, field: 'quad' },
      { rule: 'quad_model_support', model: 'P1-20260311', params: { quad: true }, field: 'quad' },
      {
        rule: 'smart_low_poly_model_support',
        model: 'P2-20260801',
        params: { smart_low_poly: true },
        field: 'smart_low_poly',
      },
      {
        rule: 'generate_parts_model_support',
        model: 'P2-20260801',
        params: { generate_parts: true, texture: false, pbr: false },
        field: 'generate_parts',
      },
      {
        rule: 'generate_parts_requires_texture_false',
        model: 'v3.5-20261108',
        params: { generate_parts: true, pbr: false },
        field: 'texture',
      },
      {
        rule: 'generate_parts_requires_pbr_false',
        model: 'v3.5-20261108',
        params: { generate_parts: true, texture: false },
        field: 'pbr',
      },
      {
        rule: 'upscale_h35_only',
        model: 'v3.1-20260211',
        params: { upscale: true },
        field: 'upscale',
      },
      {
        rule: 'texture_quality_s_v1',
        model: 'v3.5-20261108',
        params: { texture_version: 'S-v1.0-20261209', texture_quality: 'fast' },
        field: 'texture_quality',
      },
      {
        rule: 'h35_face_limit_standard',
        model: 'v3.5-20261108',
        params: { face_limit: 2_000_001 },
        field: 'face_limit',
      },
      {
        rule: 'h35_face_limit_detailed',
        model: 'v3.5-20261108',
        params: { geometry_quality: 'detailed', face_limit: 5_000_001 },
        field: 'face_limit',
      },
      {
        rule: 'h31_face_limit_standard',
        model: 'v3.1-20260211',
        params: { face_limit: 1_500_001 },
        field: 'face_limit',
      },
      {
        rule: 'h31_face_limit_detailed',
        model: 'v3.1-20260211',
        params: { geometry_quality: 'detailed', face_limit: 2_000_001 },
        field: 'face_limit',
      },
      {
        rule: 'h30_face_limit_standard',
        model: 'v3.0-20250812',
        params: { face_limit: 1_000_001 },
        field: 'face_limit',
      },
      {
        rule: 'h30_face_limit_detailed',
        model: 'v3.0-20250812',
        params: { geometry_quality: 'detailed', face_limit: 2_000_001 },
        field: 'face_limit',
      },
      {
        rule: 'h_quad_face_limit',
        model: 'v3.1-20260211',
        params: { quad: true, face_limit: 150_001 },
        field: 'face_limit',
      },
      {
        rule: 'h_smart_low_poly_face_limit_quad',
        model: 'v3.1-20260211',
        params: { smart_low_poly: true, quad: true, face_limit: 10_001 },
        field: 'face_limit',
      },
      {
        rule: 'h_smart_low_poly_face_limit_tri',
        model: 'v3.1-20260211',
        params: { smart_low_poly: true, face_limit: 20_001 },
        field: 'face_limit',
      },
      {
        rule: 'p1_face_limit',
        model: 'P1-20260311',
        params: { face_limit: 20_001 },
        field: 'face_limit',
      },
      {
        rule: 'p2_face_limit_quad',
        model: 'P2-20260801',
        params: { quad: true, face_limit: 25_001 },
        field: 'face_limit',
      },
      {
        rule: 'p2_face_limit_tri',
        model: 'P2-20260801',
        params: { face_limit: 50_001 },
        field: 'face_limit',
      },
    ]
    const covered: Record<string, Set<string>> = {}
    for (const cap of THREED_CAPS) {
      covered[cap] = new Set()
      for (const scenario of scenarios) {
        expectInvalid(
          baseRequest(cap, scenario.model, scenario.params),
          scenario.field,
          scenario.rule,
        )
        covered[cap].add(scenario.rule)
      }
      const oracleRules = (oracle.capabilities[cap].validation.rules as Array<{ id: string }>).map(
        (rule) => rule.id,
      )
      expect([...covered[cap]!].sort()).toEqual([...oracleRules].sort())
    }
  })

  it('accepts legal P1/P2/H model combinations and rejects illegal quad/PBR/texture combos', () => {
    const validCases: Array<{ model: string; params: Record<string, TripoJson> }> = [
      {
        model: 'v3.5-20261108',
        params: {
          geometry_quality: 'detailed',
          face_limit: 5_000_000,
          generate_parts: true,
          texture: false,
          pbr: false,
          upscale: true,
        },
      },
      {
        model: 'v3.5-20261108',
        params: { face_limit: 2_000_000, texture: true, pbr: true, export_orientation: '+y' },
      },
      {
        model: 'v3.1-20260211',
        params: {
          geometry_quality: 'detailed',
          face_limit: 150_000,
          quad: true,
          texture: true,
          pbr: true,
        },
      },
      {
        model: 'v3.1-20260211',
        params: {
          smart_low_poly: true,
          quad: true,
          face_limit: 10_000,
          texture: false,
          pbr: false,
          generate_parts: true,
        },
      },
      {
        model: 'v3.1-20260211',
        params: { smart_low_poly: true, face_limit: 500 },
      },
      {
        model: 'v3.0-20250812',
        params: { geometry_quality: 'detailed', quad: true, face_limit: 150_000 },
      },
      {
        model: 'P2-20260801',
        params: {
          quad: true,
          face_limit: 25_000,
          texture: true,
          pbr: true,
        },
      },
      {
        model: 'P2-20260801',
        params: { face_limit: 48, texture: false, pbr: false, model_seed: 1, texture_seed: 2 },
      },
      {
        model: 'P2-20260801',
        params: { face_limit: 50_000, texture: true, pbr: true, export_uv: false },
      },
      {
        model: 'P2-20260801',
        params: { face_limit: 48, quad: true, texture: true, pbr: true },
      },
      {
        model: 'P1-20260311',
        params: {
          face_limit: 20_000,
          texture: true,
          pbr: true,
        },
      },
      {
        model: 'P1-20260311',
        params: { face_limit: 50, texture: false, pbr: false },
      },
      {
        model: 'P1-20260311',
        params: { face_limit: 1_000, texture: true, pbr: false },
      },
    ]
    for (const cap of THREED_CAPS) {
      for (const entry of validCases) {
        const validated = validateTripoRequest(baseRequest(cap, entry.model, entry.params), context)
        expect(validated.model).toBe(entry.model)
        expect(validated.params).toEqual(entry.params)
        assertParamsAgainstOracle(cap, validated.params)
      }
    }
    // P-series-only text-to-model parameters
    const p2Text = validateTripoRequest(
      baseRequest('text_to_model', 'P2-20260801', {
        face_limit: 25_000,
        quad: true,
        negative_prompt: 'x'.repeat(255),
        image_seed: 9,
      }),
      context,
    )
    expect(p2Text.params).toEqual({
      face_limit: 25_000,
      quad: true,
      negative_prompt: 'x'.repeat(255),
      image_seed: 9,
    })
    // Illegal P2/P1 combinations
    expectInvalid(
      baseRequest('text_to_model', 'P2-20260801', { face_limit: 47, quad: true }),
      'face_limit',
      'p2_face_limit_quad',
    )
    expectInvalid(
      baseRequest('text_to_model', 'P1-20260311', { face_limit: 49 }),
      'face_limit',
      'p1_face_limit',
    )
    expectInvalid(
      baseRequest('text_to_model', 'P1-20260311', { quad: true, face_limit: 1000 }),
      'quad',
      'quad_model_support',
    )
    expectInvalid(
      baseRequest('text_to_model', 'P1-20260311', {
        generate_parts: true,
        texture: false,
        pbr: false,
      }),
      'generate_parts',
      'generate_parts_model_support',
    )
    expectInvalid(
      baseRequest('text_to_model', 'v3.1-20260211', {
        generate_parts: true,
        texture: true,
        pbr: false,
      }),
      'texture',
      'generate_parts_requires_texture_false',
    )
    expectInvalid(
      baseRequest('text_to_model', 'v3.1-20260211', { upscale: true }),
      'upscale',
      'upscale_h35_only',
    )
    expectInvalid(
      baseRequest('text_to_model', 'v3.5-20261108', {
        texture_version: 'S-v1.0-20261209',
        texture_quality: 'standard',
        face_limit: 2_000_001,
      }),
      'face_limit',
      'h35_face_limit_standard',
    )
    // S-v1 standard is legal, S-v1 fast is rejected by the rule table above
    expect(
      validateTripoRequest(
        baseRequest('text_to_model', 'v3.5-20261108', {
          texture_version: 'S-v1.0-20261209',
          texture_quality: 'standard',
        }),
        context,
      ).params,
    ).toEqual({ texture_version: 'S-v1.0-20261209', texture_quality: 'standard' })
  })

  it('enforces generic 3D parameter boundaries, model field compatibility and inputs', () => {
    // prompt bounds and text-only input
    expectInvalid(
      {
        capability: 'text_to_model',
        model: 'v3.5-20261108',
        inputs: { prompt: { kind: 'text', value: 'x'.repeat(1025) } },
        params: {},
      },
      'prompt',
    )
    expectInvalid(
      {
        capability: 'text_to_model',
        model: 'v3.5-20261108',
        inputs: { prompt: { kind: 'text', value: '   ' } },
        params: {},
      },
      'prompt',
    )
    expectInvalid(
      {
        capability: 'text_to_model',
        model: 'v3.5-20261108',
        inputs: { prompt: TOKEN_A },
        params: {},
      },
      'prompt',
    )
    // integer / enum / string length boundaries
    expectInvalid(baseRequest('text_to_model', 'v3.5-20261108', { face_limit: 1.5 }), 'face_limit')
    expectInvalid(baseRequest('text_to_model', 'v3.5-20261108', { face_limit: 0 }), 'face_limit')
    expectInvalid(
      baseRequest('text_to_model', 'v3.5-20261108', { model_seed: '7' as unknown as number }),
      'model_seed',
    )
    expectInvalid(
      baseRequest('text_to_model', 'v3.5-20261108', { texture_quality: 'ultra' }),
      'texture_quality',
    )
    expectInvalid(
      baseRequest('text_to_model', 'v3.5-20261108', { export_orientation: 'diagonal' }),
      'export_orientation',
    )
    expectInvalid(
      baseRequest('text_to_model', 'P2-20260801', { negative_prompt: 'x'.repeat(256) }),
      'negative_prompt',
    )
    // field.models restrictions (H vs P)
    expectInvalid(
      baseRequest('text_to_model', 'v3.5-20261108', { negative_prompt: 'blurry' }),
      'negative_prompt',
    )
    expectInvalid(baseRequest('text_to_model', 'v3.5-20261108', { image_seed: 1 }), 'image_seed')
    expectInvalid(
      baseRequest('text_to_model', 'P2-20260801', { geometry_quality: 'standard' }),
      'geometry_quality',
    )
    // image inputs: format and public URL constraints
    expectInvalid(
      baseRequest(
        'image_to_model',
        'v3.5-20261108',
        {},
        {
          input: { kind: 'url', value: 'http://127.0.0.1/local.png' },
        },
      ),
      'input',
    )
    expectInvalid(
      baseRequest(
        'image_to_model',
        'v3.5-20261108',
        {},
        {
          input: { kind: 'file_token', value: 'bad-token' },
        },
      ),
      'input',
    )
    const imageUrl = validateTripoRequest(
      baseRequest(
        'image_to_model',
        'v3.5-20261108',
        {},
        {
          input: { kind: 'url', value: 'https://example.com/a.png' },
        },
      ),
      context,
    )
    expect(imageUrl.inputs.input).toMatchObject({ kind: 'url', value: 'https://example.com/a.png' })
    const taskIdInput = validateTripoRequest(
      baseRequest(
        'image_to_model',
        'v3.5-20261108',
        {},
        {
          input: { kind: 'task_id', value: UUID },
        },
      ),
      context,
    )
    expect(taskIdInput.inputs.input).toMatchObject({ kind: 'task_id', value: UUID })
    // multiview array rules from manifest
    const minItems = oracle.capabilities.multiview_to_model.inputPolicy.inputs.minItems as number
    const maxItems = oracle.capabilities.multiview_to_model.inputPolicy.inputs.maxItems as number
    expect(minItems).toBe(2)
    expect(maxItems).toBe(4)
    expectInvalid(
      baseRequest('multiview_to_model', 'v3.5-20261108', {}, { inputs: [TOKEN_A] }),
      'inputs',
    )
    expectInvalid(
      baseRequest(
        'multiview_to_model',
        'v3.5-20261108',
        {},
        {
          inputs: [
            TOKEN_A,
            TOKEN_B,
            TOKEN_C,
            TOKEN_D,
            { kind: 'file_token', value: 'file_image05' },
          ],
        },
      ),
      'inputs',
    )
    const maxMultiview = validateTripoRequest(
      baseRequest(
        'multiview_to_model',
        'v3.5-20261108',
        {},
        {
          inputs: [TOKEN_A, TOKEN_B, TOKEN_C, TOKEN_D],
        },
      ),
      context,
    )
    expect((maxMultiview.inputs.inputs as TripoInput[]).length).toBe(4)
    // task_id single-element only, cannot mix with images
    const singleTaskId = validateTripoRequest(
      baseRequest(
        'multiview_to_model',
        'v3.5-20261108',
        {},
        {
          inputs: [{ kind: 'task_id', value: UUID }],
        },
      ),
      context,
    )
    expect(singleTaskId.inputs.inputs).toMatchObject([{ kind: 'task_id', value: UUID }])
    expectInvalid(
      baseRequest(
        'multiview_to_model',
        'v3.5-20261108',
        {},
        {
          inputs: [{ kind: 'task_id', value: UUID }, TOKEN_A],
        },
      ),
      'inputs',
    )
    expectInvalid(
      baseRequest(
        'multiview_to_model',
        'v3.5-20261108',
        {},
        {
          inputs: [
            { kind: 'task_id', value: UUID },
            { kind: 'task_id', value: '550e8400-e29b-41d4-a716-446655440001' },
          ],
        },
      ),
      'inputs',
    )
    expectInvalid(
      baseRequest(
        'multiview_to_model',
        'v3.5-20261108',
        {},
        { inputs: TOKEN_A as unknown as TripoInput[] },
      ),
      'inputs',
    )
    // splat options and input
    const splat = validateTripoRequest(
      baseRequest('image_to_splat', undefined, { model_seed: 42 }),
      context,
    )
    expect(splat.model).toBeUndefined()
    expect(splat.params).toEqual({ model_seed: 42 })
    expect(splat.outcome.fileRoles).toEqual(['model'])
    expectInvalid(baseRequest('image_to_splat', undefined, { model_seed: 4.2 }), 'model_seed')
    expectInvalid(baseRequest('image_to_splat', undefined, { model_seed: 1 }, {}), 'input')
    expectInvalid(
      baseRequest('image_to_splat', undefined, { model_seed: 1, unknown: true }),
      'unknown',
    )
  })

  it('covers every conditional rule of the 2D image capabilities and model-size matrices', () => {
    const covered: Record<string, Set<string>> = {
      text_to_image: new Set(),
      image_to_image: new Set(),
    }
    const mark = (cap: string, rule: string) => covered[cap]!.add(rule)

    const sharedRejects: Array<{
      rule: string
      model: string
      params: Record<string, TripoJson>
      field: string
    }> = [
      {
        rule: 'quality_requires_chat_image',
        model: 'seedream_v5',
        params: { quality: 'high' },
        field: 'quality',
      },
      {
        rule: 'chat_image_2_quality_values',
        model: 'chat_image_2',
        params: { quality: 'xhigh' },
        field: 'quality',
      },
      {
        rule: 'transparent_requires_png',
        model: 'banana',
        params: { background: 'transparent', output_format: 'jpeg' },
        field: 'output_format',
      },
    ]
    for (const cap of IMAGE_CAPS) {
      for (const scenario of sharedRejects) {
        expectInvalid(
          imageRequest(cap, scenario.model, { ...scenario.params }),
          scenario.field,
          scenario.rule,
        )
        mark(cap, scenario.rule)
      }
      // size rules per model (each size rule belongs to one model)
      const sizeInvalid: Array<[string, string]> = [
        ['seedream_v4', '3K'],
        ['seedream_v5', '4K'],
        ['banana', '2K'],
        ['banana_pro', '8K'],
        ['banana2', '2048x2048'],
        ['chat_image_2', '1080x1920'],
        ['chat_image_2.5_flare', '1080x1920'],
        ['chat_image_2.5_sunburst', '1080x1920'],
      ]
      for (const [model, size] of sizeInvalid) {
        if (!(oracle.capabilities[cap].models as string[]).includes(model)) continue
        expectInvalid(imageRequest(cap, model, { size }), 'size')
        mark(cap, 'size_' + model)
      }
    }
    // image_to_image-specific rules
    expectInvalid(
      baseRequest(
        'image_to_image',
        'banana',
        { prompt: 'x' },
        {
          input: TOKEN_A,
          inputs: [TOKEN_A],
        },
      ),
      'inputs',
      'image_source_exactly_one',
    )
    mark('image_to_image', 'image_source_exactly_one')
    expectInvalid(
      baseRequest('image_to_image', 'banana', { prompt: 'x' }, {}),
      'input',
      'image_source_required',
    )
    mark('image_to_image', 'image_source_required')
    expectInvalid(
      baseRequest('image_to_image', 'banana', {}, { input: TOKEN_A }),
      'prompt',
      'prompt_required_without_template',
    )
    mark('image_to_image', 'prompt_required_without_template')
    // template makes prompt optional
    const template = validateTripoRequest(
      baseRequest('image_to_image', 'banana', { template: 'figure' }, { input: TOKEN_A }),
      context,
    )
    expect(template.params).toEqual({ template: 'figure' })
    // every oracle rule id was triggered at least once
    for (const cap of IMAGE_CAPS) {
      const oracleRules = (oracle.capabilities[cap].validation.rules as Array<{ id: string }>).map(
        (rule) => rule.id,
      )
      expect([...covered[cap]!].sort()).toEqual([...oracleRules].sort())
    }
  })

  it('validates 2D size values per model (keywords, fixed sizes, presets, custom bounds)', () => {
    const sizeCases: Array<{ model: string; valid: string[]; invalid: string[] }> = [
      {
        model: 'seedream_v4',
        valid: ['2K', '4K', '2048x2048', '4096x4096'],
        invalid: ['3K', '1024x1024', '8000x8000', 'not-a-size'],
      },
      {
        model: 'seedream_v5',
        valid: ['2K', '3K', '2048x2048'],
        invalid: ['4K', '1024x1024', '4096x4096'],
      },
      {
        model: 'banana',
        valid: ['1024x1024', '832x1248', '1536x672', '2048x2048'],
        invalid: ['2K', '1536x1024', '800x1248'],
      },
      {
        model: 'banana_pro',
        valid: ['1K', '2K', '4K', '2048x2048', '1536x864'],
        invalid: ['8K', '1080x1920', '3840x3840', '2048x2048x2'],
      },
      {
        model: 'banana2',
        valid: ['0.5K', '1K', '2K', '4K'],
        invalid: ['2048x2048', '8K', '2k'],
      },
      {
        model: 'chat_image_2',
        valid: ['auto', '2048x2048', '1536x864', '1088x1920'],
        invalid: ['1080x1920', '3840x3840', '1000x1000', '1024x1024x'],
      },
      {
        model: 'chat_image_2.5_flare',
        valid: ['auto', '2048x1152', '1536x864'],
        invalid: ['1080x1920', '1000x1000'],
      },
      {
        model: 'chat_image_2.5_sunburst',
        valid: ['auto', '2160x3840', '1536x864'],
        invalid: ['1080x1920', '1000x1000'],
      },
    ]
    for (const cap of IMAGE_CAPS) {
      for (const entry of sizeCases) {
        if (!(oracle.capabilities[cap].models as string[]).includes(entry.model)) continue
        for (const size of entry.valid) {
          const validated = validateTripoRequest(imageRequest(cap, entry.model, { size }), context)
          expect(validated.params.size, `${cap} ${entry.model} ${size}`).toBe(size)
        }
        for (const size of entry.invalid) {
          expectInvalid(imageRequest(cap, entry.model, { size }), 'size')
        }
      }
    }
  })

  it('enforces 2D multi-image limits, quality/template/background rules and output format', () => {
    const maxMap = oracle.capabilities.image_to_image.inputPolicy.inputs.maxItemsByModel as Record<
      string,
      number
    >
    for (const [model, max] of Object.entries(maxMap)) {
      const items = Array.from({ length: max }, (_, index) => ({
        kind: 'file_token' as const,
        value: 'file_img' + String(index).padStart(3, '0'),
      }))
      const validated = validateTripoRequest(
        imageRequest('image_to_image', model, {}, { inputs: items }),
        context,
      )
      expect((validated.inputs.inputs as TripoInput[]).length).toBe(max)
      expectInvalid(
        imageRequest(
          'image_to_image',
          model,
          {},
          {
            inputs: [...items, { kind: 'file_token', value: 'file_over1' }],
          },
        ),
        'inputs',
      )
    }
    // image_to_image inputs array rejects task_id and prompt still required semantics
    expectInvalid(
      imageRequest(
        'image_to_image',
        'seedream_v5',
        {},
        {
          inputs: [{ kind: 'task_id', value: UUID }],
        },
      ),
      'inputs[0]',
    )
    const singleTaskId = validateTripoRequest(
      imageRequest(
        'image_to_image',
        'seedream_v5',
        {},
        {
          input: { kind: 'task_id', value: UUID },
        },
      ),
      context,
    )
    expect(singleTaskId.inputs.input).toMatchObject({ kind: 'task_id', value: UUID })
    // quality values: chat_image_2 limited to low/medium/high; 2.5 allows xhigh/max
    for (const quality of ['low', 'medium', 'high']) {
      expect(
        validateTripoRequest(imageRequest('text_to_image', 'chat_image_2', { quality }), context)
          .params.quality,
      ).toBe(quality)
    }
    expectInvalid(
      imageRequest('text_to_image', 'chat_image_2', { quality: 'max' }),
      'quality',
      'chat_image_2_quality_values',
    )
    for (const quality of ['xhigh', 'max']) {
      expect(
        validateTripoRequest(
          imageRequest('text_to_image', 'chat_image_2.5_flare', { quality }),
          context,
        ).params.quality,
      ).toBe(quality)
    }
    // background transparent + png is legal, jpeg rejected
    const transparent = validateTripoRequest(
      imageRequest('text_to_image', 'chat_image_2.5_flare', {
        background: 'transparent',
        output_format: 'png',
      }),
      context,
    )
    expect(transparent.params).toEqual({
      background: 'transparent',
      output_format: 'png',
    })
    expectInvalid(
      imageRequest('text_to_image', 'chat_image_2.5_flare', {
        background: 'transparent',
        output_format: 'jpeg',
      }),
      'output_format',
      'transparent_requires_png',
    )
    // template values and aspect_ratio enum
    for (const template of [
      'asset_extraction',
      'character_completion',
      't_pose',
      'variants',
      'figure',
    ]) {
      expect(
        validateTripoRequest(imageRequest('text_to_image', 'seedream_v4', { template }), context)
          .params.template,
      ).toBe(template)
    }
    expectInvalid(imageRequest('text_to_image', 'seedream_v4', { template: 'unknown' }), 'template')
    expectInvalid(imageRequest('text_to_image', 'banana2', { aspect_ratio: '1:2' }), 'aspect_ratio')
    expectInvalid(
      imageRequest('text_to_image', 'seedream_v4', {
        background: 'transparent',
        output_format: 'webp',
      }),
      'output_format',
    )
    // image_to_image template values
    for (const template of ['t_pose', 'character_completion', '3d_enhance', 'variants', 'figure']) {
      expect(
        validateTripoRequest(baseRequest('image_to_image', 'seedream_v5', { template }), context)
          .params.template,
      ).toBe(template)
    }
    expectInvalid(
      baseRequest('image_to_image', 'seedream_v5', { template: 'asset_extraction' }),
      'template',
    )
  })

  it('validates edit_multiview prompts and image_to_multiview accepted sources', () => {
    // image_to_multiview legal inputs
    for (const input of [
      TOKEN_A,
      { kind: 'url', value: 'https://example.com/a.png' } as TripoInput,
      { kind: 'task_id', value: UUID } as TripoInput,
    ]) {
      const validated = validateTripoRequest(
        baseRequest('image_to_multiview', undefined, {}, { input }),
        context,
      )
      expect(validated.inputs.input).toMatchObject({ kind: input.kind })
    }
    // edit_multiview prompts boundaries
    const validFour = validateTripoRequest(
      baseRequest('edit_multiview', undefined, {
        prompts: [
          { view: 'front', prompt: 'a' },
          { view: 'left', prompt: 'b' },
          { view: 'back', prompt: 'c' },
          { view: 'right', prompt: 'd' },
        ],
      }),
      context,
    )
    expect((validFour.params.prompts as TripoJson[]).length).toBe(4)
    expectInvalid(baseRequest('edit_multiview', undefined, { prompts: [] }), 'prompts')
    expectInvalid(
      baseRequest('edit_multiview', undefined, {
        prompts: [
          { view: 'front', prompt: 'a' },
          { view: 'left', prompt: 'b' },
          { view: 'back', prompt: 'c' },
          { view: 'right', prompt: 'd' },
          { view: 'front', prompt: 'e' },
        ],
      }),
      'prompts',
    )
    expectInvalid(
      baseRequest('edit_multiview', undefined, {
        prompts: [
          { view: 'front', prompt: 'a' },
          { view: 'front', prompt: 'b' },
        ],
      }),
      'prompts',
    )
    expectInvalid(
      baseRequest('edit_multiview', undefined, { prompts: [{ view: 'top', prompt: 'a' }] }),
      'prompts[0].view',
    )
    expectInvalid(
      baseRequest('edit_multiview', undefined, { prompts: [{ view: 'front', prompt: '' }] }),
      'prompts[0].prompt',
    )
    expectInvalid(
      baseRequest('edit_multiview', undefined, {
        prompts: [{ view: 'front', prompt: 'x'.repeat(1025) }],
      }),
      'prompts[0].prompt',
    )
    expectInvalid(
      baseRequest('edit_multiview', undefined, {
        prompts: [{ view: 'front', prompt: 'a', extra: 'x' } as unknown as TripoJson],
      }),
      'prompts[0].extra',
    )
    // unsupported prompt field in params for a prompt input capability
    expectInvalid(
      {
        capability: 'text_to_image',
        inputs: { prompt: { kind: 'text', value: 'x' } },
        params: { prompt: 'duplicate' },
      },
      'prompt',
    )
  })
})
