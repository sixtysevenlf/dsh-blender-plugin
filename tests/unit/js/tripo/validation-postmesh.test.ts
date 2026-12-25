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
const TOKEN_MODEL: TripoInput = { kind: 'file_token', value: 'file_model01' }
const TOKEN_IMAGE: TripoInput = { kind: 'file_token', value: 'file_image01' }
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

const POSTMESH_CAPS = [
  'texture_model',
  'convert_model',
  'import_model',
  'rig_check',
  'rig_model',
  'retarget_animation',
  'mesh_segment',
  'mesh_complete',
  'mesh_decimate',
  'mesh_smartsegment',
  'mesh_uv',
  'print_autofix',
] as const

let workspace: string
let context: TripoCallContext
let fetchSpy: ReturnType<typeof vi.spyOn>

function makeFile(name: string, bytes: Buffer): string {
  const full = path.join(workspace, name)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, bytes)
  return full
}

function glbBytes(size = 64): Buffer {
  const buffer = Buffer.alloc(size)
  buffer.write('glTF', 0, 'ascii')
  buffer.writeUInt32LE(2, 4)
  buffer.writeUInt32LE(size, 8)
  return buffer
}

function pngBytes(size = 64): Buffer {
  const buffer = Buffer.alloc(size)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0)
  return buffer
}

function baseInputs(cap: string): TripoRequest['inputs'] {
  switch (cap) {
    case 'retarget_animation':
    case 'mesh_complete':
      return { input: { kind: 'task_id', value: UUID } }
    case 'mesh_smartsegment':
      return { input: TOKEN_IMAGE }
    default:
      return { input: TOKEN_MODEL }
  }
}

function baseRequest(
  cap: string,
  model?: string,
  params?: Record<string, TripoJson>,
  inputs?: TripoRequest['inputs'],
): TripoRequest {
  let resolvedParams = params
  if (resolvedParams === undefined) {
    if (cap === 'convert_model') resolvedParams = { format: 'FBX' }
    else if (cap === 'retarget_animation') resolvedParams = { animation: 'preset:walk' }
    else if (cap === 'mesh_smartsegment') resolvedParams = { seg_type: 'image' }
    else if (cap === 'print_autofix') resolvedParams = { max_size_3d_printer: 100 }
    else resolvedParams = {}
  }
  return {
    capability: cap as TripoRequest['capability'],
    ...(model !== undefined ? { model } : {}),
    inputs: inputs ?? baseInputs(cap),
    params: resolvedParams,
  }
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

function expectInvalid(request: TripoRequest, field: string, ruleId?: string): void {
  const error = captureError(() => validateTripoRequest(request, context))
  expect(error.code).toBe('tripo_invalid_request')
  expect(error.retryable).toBe(TRIPO_ERROR_RETRYABLE.tripo_invalid_request)
  expect(error.details).toMatchObject({ field })
  if (ruleId !== undefined) expect(error.details).toMatchObject({ ruleId })
}

function expectModelError(request: TripoRequest): void {
  const error = captureError(() => validateTripoRequest(request, context))
  expect(error.code).toBe('tripo_model_unsupported')
  expect(error.details).toMatchObject({ field: 'model' })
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

function assertAgainstOracle(
  cap: string,
  request: TripoRequest,
  validated: ReturnType<typeof validateTripoRequest>,
) {
  const spec = oracle.capabilities[cap]
  assertOutcomeMatchesOracle(cap, validated)
  for (const key of Object.keys(validated.params)) {
    expect(spec.validation.fields as Record<string, unknown>, `${cap}.${key}`).toHaveProperty(key)
  }
  for (const key of Object.keys(request.inputs ?? {})) {
    expect(spec.inputPolicy as Record<string, unknown>, `${cap}.inputs.${key}`).toHaveProperty(key)
  }
}

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-validation-postmesh-'))
  makeFile('valid.glb', glbBytes())
  makeFile('image.png', pngBytes())
  makeFile('spoof.glb', pngBytes())
  makeFile('UPPER.GLB', glbBytes())
  makeFile('model.gltf', Buffer.from('{"asset":{"version":"2.0"}}'))
  const bigPath = makeFile('big.glb', glbBytes())
  fs.truncateSync(bigPath, 157286401)
  context = { workspaceDir: workspace }
  fetchSpy = vi.spyOn(globalThis, 'fetch')
})

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled()
  fetchSpy.mockRestore()
  fs.rmSync(workspace, { recursive: true, force: true })
})

describe('Tripo post-processing, animation and mesh validation', () => {
  it('accepts every selectable model of the 12 capabilities and matches oracle outcomes', () => {
    for (const cap of POSTMESH_CAPS) {
      const spec = oracle.capabilities[cap]
      if (spec.models.length > 0) {
        for (const model of spec.models as string[]) {
          const request = baseRequest(
            cap,
            model,
            cap === 'mesh_decimate' && model === 'v1.0' ? { face_limit: 1000 } : undefined,
          )
          const validated = validateTripoRequest(request, context)
          expect(validated.model).toBe(model)
          assertAgainstOracle(cap, request, validated)
        }
      } else {
        const request = baseRequest(cap)
        const validated = validateTripoRequest(request, context)
        expect(validated.model).toBeUndefined()
        assertAgainstOracle(cap, request, validated)
      }
    }
    expect(oracle.capabilities.texture_model.defaultModel).toBe('v3.5-20260815')
    expect(oracle.capabilities.rig_model.defaultModel).toBe('v1.0-20240301')
    expect(oracle.capabilities.mesh_decimate.defaultModel).toBe('v2.0')
    expect(oracle.capabilities.mesh_segment.defaultModel).toBe('v2.0-20260430')
    expect(oracle.capabilities.mesh_complete.defaultModel).toBe('v1.0-20250506')
    expect(oracle.capabilities.mesh_uv.defaultModel).toBe('default')
    expect(oracle.capabilities.print_autofix.defaultModel).toBe('default')
    // defaults resolved for optional model capabilities
    expect(validateTripoRequest(baseRequest('texture_model'), context).model).toBe('v3.5-20260815')
    expect(validateTripoRequest(baseRequest('rig_model'), context).model).toBe('v1.0-20240301')
    expect(validateTripoRequest(baseRequest('mesh_decimate'), context).model).toBe('v2.0')
    expect(validateTripoRequest(baseRequest('mesh_segment'), context).model).toBe('v2.0-20260430')
    expect(validateTripoRequest(baseRequest('mesh_complete'), context).model).toBe('v1.0-20250506')
    expect(validateTripoRequest(baseRequest('mesh_uv'), context).model).toBe('default')
    expect(validateTripoRequest(baseRequest('print_autofix'), context).model).toBe('default')
  })

  it('rejects model arguments on model-less capabilities and unsupported models', () => {
    for (const cap of [
      'convert_model',
      'import_model',
      'rig_check',
      'retarget_animation',
      'mesh_smartsegment',
    ]) {
      expectInvalid(baseRequest(cap, 'v3.5-20261108'), 'model')
    }
    expectModelError(baseRequest('texture_model', 'v2.5-20250123'))
    expectModelError(baseRequest('rig_model', 'v2.0-20240101'))
    // mesh_segment retired v1.0-20250506 (still active for mesh_complete)
    expectModelError(baseRequest('mesh_segment', 'v1.0-20250506'))
    expectModelError(baseRequest('mesh_complete', 'v2.0-20260430'))
    expectModelError(baseRequest('mesh_decimate', 'v3.1-20260211'))
    expectModelError(baseRequest('mesh_uv', 'default2'))
    expectModelError(baseRequest('print_autofix', 'v2.0'))
    // model=v1.0-20250506 is active for completion
    expect(validateTripoRequest(baseRequest('mesh_complete', 'v1.0-20250506'), context).model).toBe(
      'v1.0-20250506',
    )
  })

  it('covers texture_model prompt mutual exclusion and S-v1 quality rules', () => {
    const cap = 'texture_model'
    const covered = new Set<string>()
    // legal prompt variants
    const textPrompt = validateTripoRequest(
      baseRequest(cap, 'v3.5-20260815', {
        texture_prompt: { text: 'leather', style_image: { url: 'https://example.com/a.png' } },
      }),
      context,
    )
    expect(textPrompt.params.texture_prompt).toMatchObject({ text: 'leather' })
    const texturePrompts: Array<Record<string, TripoJson>> = [
      { image: { file_token: 'file_ref001' } },
      { images: [{ front: 'https://example.com/f.png' }, { left: 'file_left1' }] },
    ]
    for (const texturePrompt of texturePrompts) {
      expect(
        validateTripoRequest(
          baseRequest(cap, 'v3.5-20260815', { texture_prompt: texturePrompt }),
          context,
        ).params.texture_prompt,
      ).toMatchObject(texturePrompt)
    }
    expectInvalid(
      baseRequest(cap, 'v3.5-20260815', {
        texture_prompt: {
          text: 'leather',
          image: { file_token: 'file_ref001' },
        },
      }),
      'texture_prompt',
      'texture_prompt_mutually_exclusive',
    )
    covered.add('texture_prompt_mutually_exclusive')
    expectInvalid(
      baseRequest(cap, 'v3.5-20260815', {
        texture_prompt: {
          image: { file_token: 'file_ref001' },
          style_image: { file_token: 'file_ref002' },
        },
      }),
      'texture_prompt',
      'texture_prompt_mutually_exclusive',
    )
    expectInvalid(
      baseRequest(cap, 'v3.5-20260815', { texture_prompt: {} }),
      'texture_prompt',
      'texture_prompt_mutually_exclusive',
    )
    // S-v1 quality rule: standard allowed, others rejected
    for (const quality of ['fast', 'detailed', 'extreme']) {
      expectInvalid(
        baseRequest(cap, 'S-v1.0-20261209', { texture_quality: quality }),
        'texture_quality',
        'texture_quality_s_v1',
      )
    }
    covered.add('texture_quality_s_v1')
    for (const model of ['v3.5-20260815', 'v3.0-20250812']) {
      expect(
        validateTripoRequest(baseRequest(cap, model, { texture_quality: 'fast' }), context).params
          .texture_quality,
      ).toBe('fast')
    }
    expect(
      validateTripoRequest(
        baseRequest(cap, 'S-v1.0-20261209', { texture_quality: 'standard' }),
        context,
      ).params.texture_quality,
    ).toBe('standard')
    // option enums / booleans / seed integer
    expectInvalid(baseRequest(cap, 'v3.5-20260815', { pbr: 'yes' as unknown as boolean }), 'pbr')
    expectInvalid(baseRequest(cap, 'v3.5-20260815', { texture_seed: 1.2 }), 'texture_seed')
    expectInvalid(
      baseRequest(cap, 'v3.5-20260815', { texture_alignment: 'bad' }),
      'texture_alignment',
    )
    expectInvalid(baseRequest(cap, 'v3.5-20260815', { compress: 'zip' }), 'compress')
    expectInvalid(baseRequest(cap, 'v3.5-20260815', { part_names: [''] }), 'part_names')
    expectInvalid(
      baseRequest(cap, 'v3.5-20260815', {}, { input: { kind: 'task_id', value: 'not-uuid' } }),
      'input',
    )
    const rules = (oracle.capabilities[cap].validation.rules as Array<{ id: string }>).map(
      (rule) => rule.id,
    )
    expect([...covered].sort()).toEqual([...rules].sort())
  })

  it('covers convert_model options and all mutual-exclusion / range rules', () => {
    const cap = 'convert_model'
    const covered = new Set<string>()
    // legal formats and scale modes
    for (const format of ['GLTF', 'FBX', 'USDZ', 'OBJ', 'STL', '3MF']) {
      expect(
        validateTripoRequest(baseRequest(cap, undefined, { format }), context).params.format,
      ).toBe(format)
    }
    const legalConversions: Array<Record<string, TripoJson>> = [
      { format: 'FBX', quad: true, force_symmetry: true, face_limit: 10_000 },
      { format: 'GLTF', export_vertex_colors: true, texture_size: 2048, bake: false },
      { format: 'OBJ', export_vertex_colors: true, scale_mode: 'factor', scale_value: 2 },
      { format: 'FBX', texture_packaging: 'zip' },
      { format: 'FBX', texture_packaging: 'embedded' },
      { format: 'FBX', scale_mode: 'factor', scale_value: 0.5, fbx_preset: 'mixamo' },
      // fbx_preset omitted defaults to blender and must be accepted
      { format: 'FBX', scale_mode: 'height', scale_value: 1 },
      { format: 'FBX', scale_mode: 'longest_side', scale_value: 1, fbx_preset: 'bake_scale' },
      { format: 'STL', scale_mode: 'height', scale_value: 0.001 },
      { format: 'STL', scale_mode: 'height', scale_value: 10 },
      { format: 'FBX', scale_mode: 'height', scale_value: 1, fbx_preset: 'blender' },
      { format: 'FBX', scale_mode: 'longest_side', scale_value: 1000, fbx_preset: 'blender' },
      { format: 'GLTF', scale_mode: 'height', scale_value: 0.001 },
      { format: 'USDZ', scale_mode: 'longest_side', scale_value: 1000 },
      { format: 'FBX', scale_factor: 2, with_animation: false, animate_in_place: true },
    ]
    for (const params of legalConversions) {
      const request = baseRequest(cap, undefined, params)
      const validated = validateTripoRequest(request, context)
      expect(validated.params).toEqual(params)
      assertAgainstOracle(cap, request, validated)
    }
    // rules
    expectInvalid(
      baseRequest(cap, undefined, { format: 'FBX', scale_mode: 'height' }),
      'scale_value',
      'scale_mode_value_pair',
    )
    covered.add('scale_mode_value_pair')
    expectInvalid(
      baseRequest(cap, undefined, { format: 'FBX', scale_value: 1 }),
      'scale_value',
      'scale_mode_value_pair',
    )
    expectInvalid(
      baseRequest(cap, undefined, {
        format: 'FBX',
        scale_mode: 'factor',
        scale_value: 2,
        scale_factor: 3,
      }),
      'scale_factor',
      'scale_mode_vs_scale_factor',
    )
    covered.add('scale_mode_vs_scale_factor')
    expectInvalid(
      baseRequest(cap, undefined, { format: 'OBJ', scale_mode: 'height', scale_value: 1 }),
      'scale_mode',
      'scale_mode_obj_factor_only',
    )
    covered.add('scale_mode_obj_factor_only')
    expectInvalid(
      baseRequest(cap, undefined, {
        format: 'FBX',
        scale_mode: 'height',
        scale_value: 1,
        fbx_preset: 'mixamo',
      }),
      'fbx_preset',
      'scale_fbx_preset',
    )
    covered.add('scale_fbx_preset')
    expectInvalid(
      baseRequest(cap, undefined, { format: 'FBX', force_symmetry: true }),
      'force_symmetry',
      'force_symmetry_requires_quad',
    )
    covered.add('force_symmetry_requires_quad')
    expectInvalid(
      baseRequest(cap, undefined, { format: 'FBX', export_vertex_colors: true }),
      'export_vertex_colors',
      'vertex_colors_formats',
    )
    covered.add('vertex_colors_formats')
    expectInvalid(
      baseRequest(cap, undefined, { format: 'GLTF', texture_packaging: 'zip' }),
      'texture_packaging',
      'texture_packaging_fbx_only',
    )
    covered.add('texture_packaging_fbx_only')
    expectInvalid(
      baseRequest(cap, undefined, { format: 'STL', scale_mode: 'height', scale_value: 10.001 }),
      'scale_value',
      'scale_target_range',
    )
    expectInvalid(
      baseRequest(cap, undefined, { format: '3MF', scale_mode: 'height', scale_value: 0.0009 }),
      'scale_value',
      'scale_target_range',
    )
    covered.add('scale_target_range')
    expectInvalid(
      baseRequest(cap, undefined, {
        format: 'FBX',
        scale_mode: 'height',
        scale_value: 1000.1,
        fbx_preset: 'blender',
      }),
      'scale_value',
      'scale_target_range_other',
    )
    expectInvalid(
      baseRequest(cap, undefined, {
        format: 'GLTF',
        scale_mode: 'longest_side',
        scale_value: 1000.1,
      }),
      'scale_value',
      'scale_target_range_other',
    )
    covered.add('scale_target_range_other')
    // parameters field is rejected as an unknown/top-level-forbidden parameter
    expectInvalid(
      baseRequest(cap, undefined, {
        format: 'FBX',
        parameters: { quad: true } as unknown as TripoJson,
      }),
      'parameters',
    )
    covered.add('parameters_rejected')
    // other parameter constraints
    expectInvalid(baseRequest(cap, undefined, {}), 'format')
    expectInvalid(baseRequest(cap, undefined, { format: 'glb' }), 'format')
    expectInvalid(
      baseRequest(cap, undefined, { format: 'FBX', quad: 'yes' as unknown as boolean }),
      'quad',
    )
    expectInvalid(baseRequest(cap, undefined, { format: 'FBX', scale_value: 0 }), 'scale_value')
    expectInvalid(
      baseRequest(cap, undefined, { format: 'FBX', fbx_preset: 'unknown' }),
      'fbx_preset',
    )
    const rules = (oracle.capabilities[cap].validation.rules as Array<{ id: string }>).map(
      (rule) => rule.id,
    )
    expect([...covered].sort()).toEqual([...rules].sort())
  })

  it('validates import_model and rig_check inputs, formats and local file size/kind', () => {
    // import_model: file_token/url/local file accepted, task_id rejected
    for (const inputs of [
      { input: { kind: 'file_token', value: 'file_import1' } },
      { input: { kind: 'url', value: 'https://example.com/a.glb' } },
      { input: { kind: 'file', path: 'valid.glb' } },
    ] as Array<TripoRequest['inputs']>) {
      const request = baseRequest('import_model', undefined, {}, inputs)
      const validated = validateTripoRequest(request, context)
      assertAgainstOracle('import_model', request, validated)
    }
    expectInvalid(
      baseRequest('import_model', undefined, {}, { input: { kind: 'task_id', value: UUID } }),
      'input',
    )
    expectInvalid(
      baseRequest(
        'import_model',
        undefined,
        {},
        { input: { kind: 'url', value: 'https://example.com/a.png' } },
      ),
      'input',
    )
    expect(oracle.capabilities.import_model.inputPolicy.input.taskIdAllowed).toBe(false)
    expect(oracle.capabilities.import_model.inputPolicy.input.onExpired).toBe('not-applicable')
    // rig_check formats exclude gltf; local files are checked before HTTP
    for (const inputs of [
      { input: { kind: 'task_id', value: UUID } },
      { input: { kind: 'url', value: 'https://example.com/a.fbx' } },
      { input: { kind: 'file', path: 'valid.glb' } },
    ] as Array<TripoRequest['inputs']>) {
      validateTripoRequest(baseRequest('rig_check', undefined, {}, inputs), context)
    }
    expectInvalid(
      baseRequest('rig_check', undefined, {}, { input: { kind: 'file', path: 'model.gltf' } }),
      'input',
    )
    expectInvalid(
      baseRequest('rig_check', undefined, {}, { input: { kind: 'file', path: 'spoof.glb' } }),
      'input',
    )
    expectInvalid(
      baseRequest('rig_check', undefined, {}, { input: { kind: 'file', path: '../escape.glb' } }),
      'input',
    )
    expectInvalid(
      baseRequest('rig_check', undefined, {}, { input: { kind: 'file', path: 'big.glb' } }),
      'input',
    )
    expectInvalid(
      baseRequest(
        'rig_check',
        undefined,
        {},
        { input: { kind: 'url', value: 'https://example.com/a.gltf' } },
      ),
      'input',
    )
    // rig_check is a free data-only task
    const rigCheck = validateTripoRequest(baseRequest('rig_check'), context)
    expect(rigCheck.outcome.kind).toBe('data')
    expect(oracle.capabilities.rig_check.billing.kind).toBe('free')
  })

  it('covers rig_model version/spec/model rules', () => {
    const cap = 'rig_model'
    const covered = new Set<string>()
    const legalParams: Record<string, Array<Record<string, TripoJson>>> = {
      'v1.0-20240301': [
        { rig_type: 'biped', spec: 'tripo', out_format: 'glb' },
        {},
        { out_format: 'fbx' },
      ],
      'v2.5-20260210': [
        { rig_type: 'biped', spec: 'tripo', out_format: 'glb' },
        { rig_type: 'quadruped' },
        { out_format: 'fbx' },
      ],
      'v3.0-20260909': [
        { rig_type: 'biped', spec: 'tripo', out_format: 'glb' },
        { rig_type: 'quadruped' },
        { rig_type: 'others' },
        { rig_type: 'biped', spec: 'vrm' },
        { out_format: 'fbx' },
      ],
    }
    for (const model of ['v1.0-20240301', 'v2.5-20260210', 'v3.0-20260909']) {
      for (const params of legalParams[model]!) {
        const request = baseRequest(cap, model, params)
        const validated = validateTripoRequest(request, context)
        expect(validated.model).toBe(model)
        assertAgainstOracle(cap, request, validated)
      }
    }
    // v1 biped only
    expectInvalid(
      baseRequest(cap, 'v1.0-20240301', { rig_type: 'quadruped' }),
      'rig_type',
      'rig_v1_biped_only',
    )
    covered.add('rig_v1_biped_only')
    // others requires v3
    for (const model of ['v1.0-20240301', 'v2.5-20260210']) {
      expectInvalid(
        baseRequest(cap, model, { rig_type: 'others' }),
        'rig_type',
        'rig_others_requires_v3',
      )
    }
    expectInvalid(
      baseRequest(cap, undefined, { rig_type: 'others' }),
      'rig_type',
      'rig_others_requires_v3',
    )
    covered.add('rig_others_requires_v3')
    expect(
      validateTripoRequest(baseRequest(cap, 'v3.0-20260909', { rig_type: 'others' }), context)
        .params.rig_type,
    ).toBe('others')
    // new specs only v3
    for (const spec of ['actorcore', 'unity', 'unreal', 'vrm']) {
      expectInvalid(
        baseRequest(cap, 'v2.5-20260210', { rig_type: 'biped', spec }),
        'spec',
        'rig_spec_v3_only',
      )
      expect(
        validateTripoRequest(
          baseRequest(cap, 'v3.0-20260909', { rig_type: 'biped', spec }),
          context,
        ).params.spec,
      ).toBe(spec)
    }
    expectInvalid(baseRequest(cap, undefined, { spec: 'vrm' }), 'spec', 'rig_spec_v3_only')
    covered.add('rig_spec_v3_only')
    expectInvalid(baseRequest(cap, undefined, { rig_type: 'unknown' }), 'rig_type')
    expectInvalid(baseRequest(cap, undefined, { spec: 'unknown' }), 'spec')
    expectInvalid(baseRequest(cap, undefined, { out_format: 'obj' }), 'out_format')
    const rules = (oracle.capabilities[cap].validation.rules as Array<{ id: string }>).map(
      (rule) => rule.id,
    )
    expect([...covered].sort()).toEqual([...rules].sort())
  })

  it('covers retarget_animation task_id-only input and animation rules', () => {
    const cap = 'retarget_animation'
    const covered = new Set<string>()
    for (const input of [
      TOKEN_MODEL,
      { kind: 'file', path: 'valid.glb' } as TripoInput,
      { kind: 'url', value: 'https://example.com/a.glb' } as TripoInput,
    ]) {
      expectInvalid(baseRequest(cap, undefined, undefined, { input }), 'input')
    }
    expectInvalid(
      baseRequest(cap, undefined, undefined, {
        input: { kind: 'task_id', value: 'not-uuid' },
      }),
      'input',
    )
    expectInvalid(baseRequest(cap, undefined, undefined, {}), 'input')
    // valid animation single and batch
    const single = validateTripoRequest(
      baseRequest(cap, undefined, {
        animation: 'preset:walk',
        out_format: 'fbx',
        export_with_geometry: false,
        animate_in_place: true,
        bake_animation: true,
      }),
      context,
    )
    expect(single.params).toEqual({
      animation: 'preset:walk',
      out_format: 'fbx',
      export_with_geometry: false,
      animate_in_place: true,
      bake_animation: true,
    })
    const batch = Array.from({ length: 5 }, (_, index) => `preset:anim${index}`)
    const batchValidated = validateTripoRequest(
      baseRequest(cap, undefined, { animations: batch, out_format: 'glb' }),
      context,
    )
    expect(batchValidated.params.animations).toEqual(batch)
    expectInvalid(baseRequest(cap, undefined, {}), 'animation', 'animation_required')
    covered.add('animation_required')
    expectInvalid(
      baseRequest(cap, undefined, { animation: 'preset:walk', animations: ['preset:idle'] }),
      'animations',
      'animation_mutually_exclusive',
    )
    covered.add('animation_mutually_exclusive')
    expectInvalid(baseRequest(cap, undefined, { animation: '' }), 'animation')
    expectInvalid(baseRequest(cap, undefined, { animations: [] }), 'animations')
    expectInvalid(
      baseRequest(cap, undefined, { animations: [...batch, 'preset:anim5'] }),
      'animations',
    )
    expectInvalid(
      baseRequest(cap, undefined, { animation: 'preset:walk', out_format: 'obj' }),
      'out_format',
    )
    expectInvalid(
      baseRequest(cap, undefined, {
        animation: 'preset:walk',
        export_with_geometry: 'yes' as unknown as boolean,
      }),
      'export_with_geometry',
    )
    const meta = oracle.capabilities[cap].inputPolicy.input
    expect(meta.accepts).toEqual(['task_id'])
    expect(meta.onExpired).toBe('restricted')
    expect(meta.taskIdUpstreamTypes).toContain('rig_model')
    expect(meta.taskIdUpstreamTypes).toContain('import_model')
    expect(meta.recoveryHint).toContain('POST /models/import')
    const rules = (oracle.capabilities[cap].validation.rules as Array<{ id: string }>).map(
      (rule) => rule.id,
    )
    expect([...covered].sort()).toEqual([...rules].sort())
  })

  it('covers mesh_segment ref_image, prompt and color rules', () => {
    const cap = 'mesh_segment'
    const covered = new Set<string>()
    const legalInputs: Array<TripoRequest['inputs']> = [
      { input: TOKEN_MODEL },
      { input: { kind: 'url', value: 'https://example.com/a.glb' } },
      { input: { kind: 'task_id', value: UUID } },
      {
        input: TOKEN_MODEL,
        ref_image: { kind: 'file_token', value: 'file_mask001' },
      },
      {
        input: TOKEN_MODEL,
        ref_image: { kind: 'url', value: 'https://example.com/mask.png' },
      },
      {
        input: TOKEN_MODEL,
        ref_image: { kind: 'session_id', value: UUID },
      },
    ]
    for (const inputs of legalInputs) {
      const request = baseRequest(cap, undefined, {}, inputs)
      const validated = validateTripoRequest(request, context)
      assertAgainstOracle(cap, request, validated)
    }
    expectInvalid(
      baseRequest(
        cap,
        undefined,
        {},
        {
          input: TOKEN_MODEL,
          ref_image: { kind: 'file', path: 'image.png' },
        },
      ),
      'ref_image',
    )
    expectInvalid(
      baseRequest(
        cap,
        undefined,
        {},
        {
          input: TOKEN_MODEL,
          ref_image: { kind: 'session_id', value: 'bad-session' },
        },
      ),
      'ref_image',
    )
    expectInvalid(
      baseRequest(
        cap,
        undefined,
        {},
        {
          input: TOKEN_MODEL,
          ref_image: { kind: 'task_id', value: UUID },
        },
      ),
      'ref_image',
    )
    // color rules
    expectInvalid(
      baseRequest(cap, undefined, { segmentation_mode: 'color' }),
      'prompt',
      'color_requires_prompt',
    )
    covered.add('color_requires_prompt')
    expectInvalid(
      baseRequest(cap, undefined, { segmentation_mode: 'color', prompt: '' }),
      'prompt',
      'color_prompt_nonempty',
    )
    covered.add('color_prompt_nonempty')
    expectInvalid(
      baseRequest(cap, undefined, { segmentation_mode: 'color', prompt: '   ' }),
      'prompt',
      'color_prompt_nonempty',
    )
    expectInvalid(
      baseRequest(
        cap,
        undefined,
        { segmentation_mode: 'color', prompt: 'head' },
        { input: TOKEN_MODEL, ref_image: { kind: 'file_token', value: 'file_mask001' } },
      ),
      'ref_image',
      'color_cannot_combine_ref_image',
    )
    expectInvalid(
      baseRequest(
        cap,
        undefined,
        { segmentation_mode: 'color', prompt: 'head' },
        { input: TOKEN_MODEL, ref_image: { kind: 'session_id', value: UUID } },
      ),
      'ref_image',
      'color_cannot_combine_ref_image',
    )
    covered.add('color_cannot_combine_ref_image')
    const colorOk = validateTripoRequest(
      baseRequest(cap, undefined, { segmentation_mode: 'color', prompt: 'head, body' }),
      context,
    )
    expect(colorOk.params).toEqual({ segmentation_mode: 'color', prompt: 'head, body' })
    // part mode allows no prompt and ref_image; granularity/connectivity/type checks
    expect(
      validateTripoRequest(baseRequest(cap, undefined, { segmentation_mode: 'part' }), context)
        .params.segmentation_mode,
    ).toBe('part')
    expect(
      validateTripoRequest(
        baseRequest(cap, undefined, {
          segmentation_granularity: 'detailed',
          split_by_connectivity: false,
        }),
        context,
      ).params,
    ).toEqual({ segmentation_granularity: 'detailed', split_by_connectivity: false })
    expectInvalid(
      baseRequest(cap, undefined, { segmentation_mode: 'by_color' }),
      'segmentation_mode',
    )
    expectInvalid(
      baseRequest(cap, undefined, { segmentation_granularity: 'fine' }),
      'segmentation_granularity',
    )
    expectInvalid(
      baseRequest(cap, undefined, { split_by_connectivity: 1 as unknown as boolean }),
      'split_by_connectivity',
    )
    expectInvalid(baseRequest(cap, undefined, { prompt: 'x'.repeat(1025) }), 'prompt')
    const rules = (oracle.capabilities[cap].validation.rules as Array<{ id: string }>).map(
      (rule) => rule.id,
    )
    expect([...covered].sort()).toEqual([...rules].sort())
  })

  it('covers mesh_complete restricted task_id input and options', () => {
    const cap = 'mesh_complete'
    // valid task_id plus options
    const request = baseRequest(
      cap,
      'v1.0-20250506',
      { part_names: ['tripo_part_0'], completion_mode: 'quick_cap' },
      { input: { kind: 'task_id', value: UUID } },
    )
    const validated = validateTripoRequest(request, context)
    expect(validated.params).toEqual({
      part_names: ['tripo_part_0'],
      completion_mode: 'quick_cap',
    })
    assertAgainstOracle(cap, request, validated)
    for (const input of [
      TOKEN_MODEL,
      { kind: 'file', path: 'valid.glb' } as TripoInput,
      { kind: 'url', value: 'https://example.com/a.glb' } as TripoInput,
    ]) {
      expectInvalid(baseRequest(cap, undefined, undefined, { input }), 'input')
    }
    expectInvalid(
      baseRequest(cap, undefined, undefined, { input: { kind: 'task_id', value: 'bad' } }),
      'input',
    )
    expectInvalid(baseRequest(cap, undefined, undefined, {}), 'input')
    expectInvalid(baseRequest(cap, undefined, { part_names: [''] }), 'part_names')
    expectInvalid(
      baseRequest(cap, undefined, { part_names: 'part' as unknown as TripoJson }),
      'part_names',
    )
    expectInvalid(baseRequest(cap, undefined, { completion_mode: 'auto' }), 'completion_mode')
    const meta = oracle.capabilities[cap].inputPolicy.input
    expect(meta.accepts).toEqual(['task_id'])
    expect(meta.taskIdUpstreamTypes).toEqual(['mesh_segment'])
    expect(meta.onExpired).toBe('restricted')
    expect(meta.recoveryHint).toContain('POST /mesh/segment')
  })

  it('covers mesh_decimate models, face-limit rules and v1 restrictions', () => {
    const cap = 'mesh_decimate'
    const covered = new Set<string>()
    // legal values per model
    const legal: Array<{ model: string; params: Record<string, TripoJson> }> = [
      { model: 'v4.0', params: { face_limit: 500 } },
      { model: 'v4.0', params: { face_limit: 20_000 } },
      { model: 'v4.0', params: { quad: true, face_limit: 25_000, smart_uv: true } },
      { model: 'v3.0', params: { face_limit: 20_000 } },
      { model: 'v3.0', params: { quad: true, face_limit: 10_000, smart_uv: true } },
      { model: 'v2.0', params: { face_limit: 500 } },
      { model: 'v2.0', params: { quad: true, face_limit: 10_000, bake: true, part_names: ['p'] } },
      { model: 'v1.0', params: { face_limit: 1 } },
      { model: 'v1.0', params: { face_limit: 2_000_000, quad: false } },
      { model: 'v1.0', params: { quad: true, face_limit: 150_000 } },
    ]
    for (const entry of legal) {
      const request = baseRequest(cap, entry.model, entry.params)
      const validated = validateTripoRequest(request, context)
      expect(validated.model).toBe(entry.model)
      assertAgainstOracle(cap, request, validated)
    }
    // v1 required face_limit
    expectInvalid(baseRequest(cap, 'v1.0', {}), 'face_limit', 'v1_face_limit_required')
    covered.add('v1_face_limit_required')
    // smart_uv only v3/v4
    expectInvalid(
      baseRequest(cap, 'v2.0', { face_limit: 5000, smart_uv: true }),
      'smart_uv',
      'smart_uv_v3_v4_only',
    )
    expectInvalid(
      baseRequest(cap, 'v1.0', { face_limit: 5000, smart_uv: true }),
      'smart_uv',
      'smart_uv_v3_v4_only',
    )
    covered.add('smart_uv_v3_v4_only')
    expect(
      validateTripoRequest(baseRequest(cap, 'v2.0', { face_limit: 5000, smart_uv: false }), context)
        .params.smart_uv,
    ).toBe(false)
    // v1 rejects bake/part_names presence
    expectInvalid(baseRequest(cap, 'v1.0', { face_limit: 5000, bake: true }), 'bake', 'v1_no_bake')
    expectInvalid(baseRequest(cap, 'v1.0', { face_limit: 5000, bake: false }), 'bake', 'v1_no_bake')
    covered.add('v1_no_bake')
    expectInvalid(
      baseRequest(cap, 'v1.0', { face_limit: 5000, part_names: ['p'] }),
      'part_names',
      'v1_no_part_names',
    )
    expectInvalid(
      baseRequest(cap, 'v1.0', { face_limit: 5000, part_names: [] }),
      'part_names',
      'v1_no_part_names',
    )
    covered.add('v1_no_part_names')
    // face limit bounds per model
    const rangeCases: Array<[string, Record<string, TripoJson>, string]> = [
      ['v4.0', { face_limit: 499 }, 'v4_face_limit_tri'],
      ['v4.0', { face_limit: 20_001 }, 'v4_face_limit_tri'],
      ['v4.0', { quad: true, face_limit: 499 }, 'v4_face_limit_quad'],
      ['v4.0', { quad: true, face_limit: 25_001 }, 'v4_face_limit_quad'],
      ['v3.0', { face_limit: 499 }, 'v3_face_limit_tri'],
      ['v3.0', { face_limit: 20_001 }, 'v3_face_limit_tri'],
      ['v3.0', { quad: true, face_limit: 499 }, 'v3_face_limit_quad'],
      ['v3.0', { quad: true, face_limit: 10_001 }, 'v3_face_limit_quad'],
      ['v2.0', { face_limit: 499 }, 'v2_face_limit_tri'],
      ['v2.0', { face_limit: 20_001 }, 'v2_face_limit_tri'],
      ['v2.0', { quad: true, face_limit: 499 }, 'v2_face_limit_quad'],
      ['v2.0', { quad: true, face_limit: 10_001 }, 'v2_face_limit_quad'],
      ['v1.0', { face_limit: 2_000_001 }, 'v1_face_limit_tri'],
      ['v1.0', { quad: true, face_limit: 150_001 }, 'v1_face_limit_quad'],
    ]
    for (const [model, params, ruleId] of rangeCases) {
      expectInvalid(baseRequest(cap, model, params), 'face_limit', ruleId)
      covered.add(ruleId)
    }
    expectInvalid(baseRequest(cap, 'v2.0', { face_limit: 1.5 }), 'face_limit')
    expectInvalid(baseRequest(cap, 'v2.0', { quad: 'yes' as unknown as boolean }), 'quad')
    const rules = (oracle.capabilities[cap].validation.rules as Array<{ id: string }>).map(
      (rule) => rule.id,
    )
    expect([...covered].sort()).toEqual([...rules].sort())
  })

  it('covers mesh_smartsegment seg_type, transform and GLB/input constraints', () => {
    const cap = 'mesh_smartsegment'
    const covered = new Set<string>()
    // image pipeline: token/url/local png and task_id; no transform needed
    const imageInputs: Array<TripoRequest['inputs']> = [
      { input: TOKEN_IMAGE },
      { input: { kind: 'url', value: 'https://example.com/a.png' } },
      { input: { kind: 'file', path: 'image.png' } },
      { input: { kind: 'task_id', value: UUID } },
    ]
    for (const inputs of imageInputs) {
      const request = baseRequest(cap, undefined, { seg_type: 'image' }, inputs)
      const validated = validateTripoRequest(request, context)
      assertAgainstOracle(cap, request, validated)
    }
    const imageOptions = validateTripoRequest(
      baseRequest(cap, undefined, {
        seg_type: 'image',
        granularity: 'fine',
        hint: 'character parts',
      }),
      context,
    )
    expect(imageOptions.params).toEqual({
      seg_type: 'image',
      granularity: 'fine',
      hint: 'character parts',
    })
    // model pipeline requires transform and GLB input
    for (const input of [
      TOKEN_MODEL,
      { kind: 'url', value: 'https://example.com/a.glb' } as TripoInput,
      { kind: 'file', path: 'valid.glb' } as TripoInput,
      { kind: 'task_id', value: UUID } as TripoInput,
    ]) {
      const request = baseRequest(
        cap,
        undefined,
        { seg_type: 'model', transform: IDENTITY },
        { input },
      )
      const validated = validateTripoRequest(request, context)
      expect(validated.params.transform).toEqual(IDENTITY)
      assertAgainstOracle(cap, request, validated)
    }
    expectInvalid(
      baseRequest(cap, undefined, { seg_type: 'model' }),
      'transform',
      'transform_required_for_model',
    )
    covered.add('transform_required_for_model')
    expectInvalid(
      baseRequest(cap, undefined, { seg_type: 'model', transform: IDENTITY.slice(0, 15) }),
      'transform',
    )
    expectInvalid(
      baseRequest(cap, undefined, { seg_type: 'model', transform: [...IDENTITY, 1] }),
      'transform',
    )
    expectInvalid(
      baseRequest(cap, undefined, {
        seg_type: 'model',
        transform: [...IDENTITY.slice(0, 15), 'x' as unknown as number],
      }),
      'transform',
    )
    // seg_type=model rejects non-GLB URL / local image
    expectInvalid(
      baseRequest(
        cap,
        undefined,
        { seg_type: 'model', transform: IDENTITY },
        { input: { kind: 'url', value: 'https://example.com/a.png' } },
      ),
      'input',
    )
    expectInvalid(
      baseRequest(
        cap,
        undefined,
        { seg_type: 'model', transform: IDENTITY },
        { input: { kind: 'file', path: 'image.png' } },
      ),
      'input',
    )
    // seg_type=image rejects GLB URL / local glb
    expectInvalid(
      baseRequest(
        cap,
        undefined,
        { seg_type: 'image' },
        { input: { kind: 'url', value: 'https://example.com/a.glb' } },
      ),
      'input',
    )
    expectInvalid(
      baseRequest(
        cap,
        undefined,
        { seg_type: 'image' },
        { input: { kind: 'file', path: 'valid.glb' } },
      ),
      'input',
    )
    // required/type/enum
    expectInvalid(baseRequest(cap, undefined, {}), 'seg_type')
    expectInvalid(baseRequest(cap, undefined, { seg_type: 'video' }), 'seg_type')
    expectInvalid(
      baseRequest(cap, undefined, { seg_type: 'image', granularity: 'ultra' }),
      'granularity',
    )
    expectInvalid(
      baseRequest(cap, undefined, { seg_type: 'image', hint: 42 as unknown as TripoJson }),
      'hint',
    )
    expectInvalid(
      baseRequest(cap, undefined, { seg_type: 'image', transform: [1, 2, 3] }),
      'transform',
    )
    const meta = oracle.capabilities[cap].inputPolicy.input
    expect(meta.formatsBySegType).toEqual({ image: ['png', 'jpeg', 'webp'], model: ['glb'] })
    expect(meta.taskIdAnySuccessful).toBe(true)
    expect(meta.onExpired).toBe('reupload-file_token')
    const rules = (oracle.capabilities[cap].validation.rules as Array<{ id: string }>).map(
      (rule) => rule.id,
    )
    expect([...covered].sort()).toEqual([...rules].sort())
  })

  it('covers mesh_uv and print_autofix options, URL/local file and upstream metadata', () => {
    // mesh_uv
    const uv = 'mesh_uv'
    for (const model of ['default', undefined]) {
      const request = baseRequest(uv, model, {
        bake: false,
        export_orientation: '-y',
        compress: 'geometry',
      })
      const validated = validateTripoRequest(request, context)
      expect(validated.model).toBe('default')
      expect(validated.params).toEqual({
        bake: false,
        export_orientation: '-y',
        compress: 'geometry',
      })
      assertAgainstOracle(uv, request, validated)
    }
    expectInvalid(baseRequest(uv, undefined, { bake: 'yes' as unknown as boolean }), 'bake')
    expectInvalid(baseRequest(uv, undefined, { export_orientation: 'z' }), 'export_orientation')
    expectInvalid(baseRequest(uv, undefined, { compress: 'zip' }), 'compress')
    expectInvalid(
      baseRequest(
        uv,
        undefined,
        {},
        { input: { kind: 'url', value: 'https://example.com/a.png' } },
      ),
      'input',
    )
    expectInvalid(baseRequest(uv, undefined, {}, {}), 'input')
    expect(oracle.capabilities[uv].inputPolicy.input.maxEquivalentTriangles).toBe(80000)
    expect(oracle.capabilities[uv].billing.notes).toContain('20 credits')

    // print_autofix
    const print = 'print_autofix'
    for (const model of ['default', undefined]) {
      const request = baseRequest(print, model, {
        max_size_3d_printer: 100,
        autofix_3d_printer: true,
      })
      const validated = validateTripoRequest(request, context)
      expect(validated.model).toBe('default')
      expect(validated.params).toEqual({
        max_size_3d_printer: 100,
        autofix_3d_printer: true,
      })
      assertAgainstOracle(print, request, validated)
    }
    // max_size required and > 0, number only (not boolean)
    expectInvalid(baseRequest(print, undefined, {}), 'max_size_3d_printer')
    for (const bad of [0, -1, '100', true, null] as unknown[]) {
      expectInvalid(
        baseRequest(print, undefined, {
          max_size_3d_printer: bad as unknown as TripoJson,
        }),
        'max_size_3d_printer',
      )
    }
    expectInvalid(
      baseRequest(print, undefined, {
        max_size_3d_printer: 100,
        autofix_3d_printer: 'yes' as unknown as boolean,
      }),
      'autofix_3d_printer',
    )
    // input sources and URL extension constraints
    for (const input of [
      TOKEN_MODEL,
      { kind: 'url', value: 'https://example.com/a.glb' } as TripoInput,
      { kind: 'url', value: 'https://example.com/a.ply' } as TripoInput,
      { kind: 'file', path: 'valid.glb' } as TripoInput,
      { kind: 'task_id', value: UUID } as TripoInput,
    ]) {
      const request = baseRequest(print, undefined, undefined, { input })
      validateTripoRequest(request, context)
    }
    expectInvalid(
      baseRequest(print, undefined, undefined, {
        input: { kind: 'url', value: 'https://example.com/a.gltf' },
      }),
      'input',
    )
    expectInvalid(
      baseRequest(print, undefined, undefined, {
        input: { kind: 'url', value: 'https://example.com/a.GLB' },
      }),
      'input',
    )
    expectInvalid(
      baseRequest(print, undefined, undefined, {
        input: { kind: 'file', path: 'UPPER.GLB' },
      }),
      'input',
    )
    expectInvalid(
      baseRequest(print, undefined, undefined, {
        input: { kind: 'file', path: 'model.gltf' },
      }),
      'input',
    )
    expectInvalid(
      baseRequest(print, undefined, undefined, {
        input: { kind: 'url', value: 'https://example.com/a.png' },
      }),
      'input',
    )
    const meta = oracle.capabilities[print].inputPolicy.input
    expect(meta.allowedExtensions).toEqual([
      '.glb',
      '.fbx',
      '.stl',
      '.ply',
      '.obj',
      '.usd',
      '.usdz',
    ])
    expect(meta.lowercaseExtensionOnly).toBe(true)
    expect(meta.rejectExtensions).toEqual(['.gltf'])
    expect(meta.taskIdUpstreamTypes).toContain('text_to_model')
    expect(meta.taskIdUpstreamTypes).toContain('mesh_uv')
    expect(meta.taskIdUpstreamTypes).not.toContain('rig_check')
    expect(meta.taskIdUpstreamTypes).not.toContain('image_to_splat')
    expect(meta.taskIdUpstreamTypes).not.toContain('image_to_multiview')
    expect(oracle.capabilities[print].validation.fields.max_size_3d_printer).toMatchObject({
      required: true,
      exclusiveMin: 0,
    })
    expect(oracle.capabilities[print].validation.fields.autofix_3d_printer).toMatchObject({
      type: 'boolean',
      default: false,
    })
    expect(oracle.capabilities[print].billing.kind).toBe('conditional')
  })
})
