import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { TRIPO_MANIFEST } from '../../../../runtime/tripo/capabilities.generated.js'

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const oracle = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'tests/fixtures/tripo/official-oracle.json'), 'utf8'),
) as {
  models: Array<Record<string, any>>
  capabilities: Record<string, Record<string, any>>
  taskTypes: Record<string, string>
}
const fixtures = path.join(ROOT, 'tests/fixtures/tripo/responses')
const ids = [
  'mesh_segment',
  'mesh_complete',
  'mesh_decimate',
  'mesh_smartsegment',
  'mesh_uv',
  'print_autofix',
] as const

function capability(id: string) {
  const found = TRIPO_MANIFEST.capabilities.find((entry) => entry.id === id)
  if (!found) throw new Error('missing capability ' + id)
  return found as Record<string, any>
}

function model(id: string) {
  const found = TRIPO_MANIFEST.models.find((entry) => entry.id === id)
  if (!found) throw new Error('missing model ' + id)
  return found as Record<string, any>
}

function atPath(root: unknown, dotted: string): unknown {
  let current: any = root
  for (const part of dotted.split('.')) current = current?.[part]
  return current
}

function urlExtension(url: string): string {
  try {
    return path.extname(new URL(url).pathname).toLowerCase()
  } catch {
    return ''
  }
}

describe('Tripo mesh manifest', () => {
  it('matches the handwritten oracle and now covers all 20 capabilities', () => {
    for (const id of ids) {
      expect(capability(id)).toEqual(oracle.capabilities[id])
    }
    expect(TRIPO_MANIFEST.models).toEqual(oracle.models)
    expect(TRIPO_MANIFEST.capabilities).toHaveLength(20)
    const taskIds = TRIPO_MANIFEST.operations
      .map((op) => op.taskCapability)
      .filter((id) => typeof id === 'string')
    expect(new Set(TRIPO_MANIFEST.capabilities.map((cap) => cap.id))).toEqual(new Set(taskIds))
    expect(oracle.taskTypes.mesh_segmentation).toBe('mesh_segment')
    expect(oracle.taskTypes.mesh_completion).toBe('mesh_complete')
    expect(oracle.taskTypes.highpoly_to_lowpoly).toBe('mesh_decimate')
    expect(oracle.taskTypes.smartsegment_image).toBe('mesh_smartsegment')
    expect(oracle.taskTypes.smartsegment_model).toBe('mesh_smartsegment')
    expect(oracle.taskTypes.mesh_uv).toBe('mesh_uv')
    expect(oracle.taskTypes.autofix_3d_printer).toBe('print_autofix')
  })

  it('declares segment ref_image sources, color/prompt rules and retired segmentation model', () => {
    const cap = capability('mesh_segment')
    expect(cap.models).toEqual(['v2.0-20260430'])
    expect(cap.defaultModel).toBe('v2.0-20260430')
    expect(cap.models).not.toContain('v1.0-20250506')
    expect(model('v1.0-20250506').params.retiredFor).toContain('mesh_segment')
    expect(cap.inputPolicy.input).toMatchObject({
      accepts: ['file', 'file_token', 'url', 'task_id'],
      taskIdUpstreamTypes: ['text_to_model', 'image_to_model', 'multiview_to_model'],
      onExpired: 'reupload-file_token',
    })
    expect(cap.inputPolicy.ref_image).toEqual({
      accepts: ['file_token', 'url', 'session_id'],
      required: false,
      sessionTaskTypes: ['segment_mask_session'],
      sessionMustEndStatus: 'success',
    })
    const rules = cap.validation.rules as Array<Record<string, any>>
    expect(rules.map((rule) => rule.id)).toEqual([
      'color_requires_prompt',
      'color_prompt_nonempty',
      'color_cannot_combine_ref_image',
    ])
    expect(cap.outcome.files.map((entry: any) => entry.role)).toEqual(['model', 'rendered_image'])
    expect(cap.outcome.files[0]).toMatchObject({ required: true, extensions: ['.glb'] })
    expect(cap.outcome.files[1]).toMatchObject({ required: false })
  })

  it('restricts mesh completion to mesh/segment task_id and declares recovery hint', () => {
    const cap = capability('mesh_complete')
    expect(cap.inputPolicy.input).toMatchObject({
      accepts: ['task_id'],
      required: true,
      taskIdUpstreamTypes: ['mesh_segment'],
      onExpired: 'restricted',
    })
    expect(cap.inputPolicy.input.recoveryHint).toContain('POST /mesh/segment')
    expect(cap.models).toEqual(['v1.0-20250506'])
    expect(cap.validation.fields.completion_mode).toMatchObject({
      values: ['ai_completion', 'quick_cap'],
      default: 'ai_completion',
    })
    expect(cap.outcome.kind).toBe('files')
  })

  it('declares retopology models, face limits, smart_uv and v1 restrictions', () => {
    const cap = capability('mesh_decimate')
    expect(cap.models).toEqual(['v4.0', 'v3.0', 'v2.0', 'v1.0'])
    expect(cap.defaultModel).toBe('v2.0')
    const rules = cap.validation.rules as Array<Record<string, any>>
    for (const id of [
      'v1_face_limit_required',
      'smart_uv_v3_v4_only',
      'v1_no_bake',
      'v1_no_part_names',
      'v4_face_limit_quad',
      'v3_face_limit_quad',
      'v2_face_limit_quad',
      'v1_face_limit_quad',
    ]) {
      expect(
        rules.some((rule) => rule.id === id),
        id,
      ).toBe(true)
    }
    expect(model('v4.0').params.faceLimit).toMatchObject({ triangleMax: 20000, quadMax: 25000 })
    expect(model('v3.0').params).toMatchObject({ smartUv: true, bake: true, partNames: true })
    expect(model('v2.0').params).toMatchObject({ smartUv: false })
    expect(model('v1.0').params).toMatchObject({
      smartUv: false,
      bake: false,
      partNames: false,
    })
    expect(cap.billing.notes).toContain('35 credits triangle or 40 quad')
    expect(cap.outcome.files.map((entry: any) => entry.role)).toEqual(['model', 'rendered_image'])
  })

  it('declares smartsegment seg_type/transform and mask + seg_model outputs', () => {
    const cap = capability('mesh_smartsegment')
    expect(cap.taskTypes).toEqual(['smartsegment_image', 'smartsegment_model'])
    expect(cap.validation.fields.seg_type).toMatchObject({
      type: 'enum',
      required: true,
      values: ['image', 'model'],
    })
    const rules = cap.validation.rules as Array<Record<string, any>>
    expect(rules.some((rule) => rule.id === 'transform_required_for_model')).toBe(true)
    expect(cap.validation.fields.transform).toMatchObject({ minItems: 16, maxItems: 16 })
    expect(cap.inputPolicy.input).toMatchObject({
      formatsBySegType: { image: ['png', 'jpeg', 'webp'], model: ['glb'] },
      taskIdAnySuccessful: true,
      onExpired: 'reupload-file_token',
    })
    expect(cap.outcome.kind).toBe('files-and-data')
    expect(cap.outcome.files).toEqual([
      {
        role: 'mask',
        selector: 'output.mask_url',
        required: true,
        extensions: ['.png'],
        basename: 'mask',
      },
      {
        role: 'seg_model',
        selector: 'output.seg_model_url',
        required: true,
        extensions: ['.glb'],
        basename: 'seg_model',
      },
    ])
    expect(cap.outcome.data.map((entry: any) => entry.field)).toEqual([
      'prompt',
      'seg_task_id',
      'model_task_id',
    ])
  })

  it('declares Smart UV input triangle cap, preview role and pricing hint', () => {
    const cap = capability('mesh_uv')
    expect(cap.models).toEqual(['default'])
    expect(cap.inputPolicy.input).toMatchObject({
      maxEquivalentTriangles: 80000,
      onExpired: 'reupload-file_token',
    })
    expect(cap.outcome.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'model', required: true }),
        expect.objectContaining({
          role: 'uv_render',
          selector: 'output.uv_render_url',
          required: false,
        }),
      ]),
    )
    expect(cap.billing.notes).toContain('20 credits')
  })

  it('declares print check free vs conditional repair and conditional model output', () => {
    const cap = capability('print_autofix')
    expect(cap.models).toEqual(['default'])
    expect(cap.modelAllowed).not.toBe(false)
    expect(cap.validation.fields.max_size_3d_printer).toMatchObject({
      type: 'number',
      required: true,
      exclusiveMin: 0,
    })
    expect(cap.validation.fields.autofix_3d_printer).toMatchObject({
      type: 'boolean',
      default: false,
    })
    expect(cap.inputPolicy.input).toMatchObject({
      allowedExtensions: ['.glb', '.fbx', '.stl', '.ply', '.obj', '.usd', '.usdz'],
      lowercaseExtensionOnly: true,
      rejectExtensions: ['.gltf'],
      onExpired: 'reupload-file_token',
    })
    const modelFile = cap.outcome.files.find((entry: any) => entry.role === 'model')
    expect(modelFile).toMatchObject({
      selector: 'output.model_url',
      required: false,
      extensions: ['.glb', '.fbx', '.stl'],
    })
    expect(cap.outcome.data).toEqual([
      {
        field: 'watertight',
        selector: 'output.printable.watertight',
        required: true,
        type: 'boolean',
      },
      {
        field: 'non_manifold',
        selector: 'output.printable.non_manifold',
        required: true,
        type: 'integer',
      },
      {
        field: 'thinwall_ratio',
        selector: 'output.printable.thinwall_ratio',
        required: true,
        type: 'number',
      },
    ])
    expect(cap.billing.kind).toBe('conditional')
    expect(cap.billing.notes).toContain('free')
    expect(cap.billing.notes).toContain('10 credits')
    expect(cap.billing.notes).toContain('refunded in full')
  })

  it('resolves every mesh fixture through manifest selectors including print data', () => {
    for (const id of ids) {
      const fixture = JSON.parse(fs.readFileSync(path.join(fixtures, id + '.json'), 'utf8'))
      const data = fixture.data
      const cap = capability(id)
      expect(Object.values(oracle.taskTypes)).toContain(id)
      expect(oracle.taskTypes[data.type]).toBe(id)
      for (const entry of cap.outcome.files as Array<Record<string, any>>) {
        const value = atPath(data, entry.selector)
        if (entry.required) expect(typeof value, `${id}.${entry.selector}`).toBe('string')
        if (value === undefined) continue
        expect(typeof value).toBe('string')
        expect(entry.extensions).toContain(urlExtension(String(value)))
      }
      for (const entry of cap.outcome.data as Array<Record<string, any>>) {
        const value = atPath(data, entry.selector)
        if (entry.required) expect(value, `${id}.${entry.selector}`).not.toBeUndefined()
        if (value === undefined) continue
        if (entry.type === 'boolean') expect(typeof value).toBe('boolean')
        if (entry.type === 'number') expect(typeof value).toBe('number')
        if (entry.type === 'integer') expect(Number.isInteger(value)).toBe(true)
        if (entry.type === 'string') expect(typeof value).toBe('string')
      }
      const selectors = [
        ...(cap.outcome.files as Array<Record<string, any>>),
        ...(cap.outcome.data as Array<Record<string, any>>),
      ].map((entry) => String(entry.selector).replace(/^output\./, ''))
      for (const key of Object.keys(data.output || {})) {
        const allowed = selectors.some(
          (selector) => selector === key || selector.startsWith(key + '.'),
        )
        expect(allowed, `${id} fixture output field ${key}`).toBe(true)
      }
    }
    const printFixture = JSON.parse(
      fs.readFileSync(path.join(fixtures, 'print_autofix.json'), 'utf8'),
    )
    delete printFixture.data.output.model_url
    const printCap = capability('print_autofix')
    for (const entry of printCap.outcome.files as Array<Record<string, any>>) {
      if (entry.required) expect(atPath(printFixture.data, entry.selector)).toBeDefined()
    }
    for (const entry of printCap.outcome.data as Array<Record<string, any>>) {
      expect(atPath(printFixture.data, entry.selector), entry.field).not.toBeUndefined()
    }
  })
})
