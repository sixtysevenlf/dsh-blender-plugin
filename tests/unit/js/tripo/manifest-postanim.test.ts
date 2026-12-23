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
  'texture_model',
  'convert_model',
  'import_model',
  'rig_check',
  'rig_model',
  'retarget_animation',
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

describe('Tripo model processing and animation manifest', () => {
  it('matches the handwritten oracle for six post-processing/animation capabilities', () => {
    for (const id of ids) {
      expect(capability(id)).toEqual(oracle.capabilities[id])
      expect(oracle.taskTypes[id]).toBe(capability(id).taskType)
    }
    expect(TRIPO_MANIFEST.models).toEqual(oracle.models)
    expect(oracle.taskTypes.rig_check).toBe('animate_prerigcheck')
    expect(oracle.taskTypes.rig_model).toBe('animate_rig')
    expect(oracle.taskTypes.retarget_animation).toBe('animate_retarget')
  })

  it('declares texture models, prompt exclusivity, optional preview and normalize data', () => {
    const cap = capability('texture_model')
    expect(cap.modelRequired).toBe(false)
    expect(cap.defaultModel).toBe('v3.5-20260815')
    expect(cap.models).toEqual(['v3.5-20260815', 'S-v1.0-20261209', 'v3.0-20250812'])
    expect(cap.models).not.toContain('v2.5-20250123')
    expect(cap.validation.fields).not.toHaveProperty('texture_version')
    expect(cap.inputPolicy.input).toMatchObject({
      accepts: ['file', 'file_token', 'url', 'task_id'],
      taskIdUpstreamTypes: ['text_to_model', 'image_to_model', 'multiview_to_model'],
      onExpired: 'reupload-file_token',
    })
    const rules = cap.validation.rules as Array<Record<string, any>>
    expect(rules.some((rule) => rule.validator?.type === 'objectMutuallyExclusiveOneOf')).toBe(true)
    expect(cap.outcome.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'model', required: true }),
        expect.objectContaining({ role: 'rendered_image', required: false }),
      ]),
    )
    expect(cap.outcome.data.map((entry: any) => entry.field)).toEqual([
      'normalize_scale',
      'normalize_translation',
    ])
    expect(model('v3.5-20260815').params.supports).toContain('texture_model')
    expect(model('S-v1.0-20261209').params.textureQuality).toEqual(['standard'])
    expect(model('v3.0-20250812').params.textureModel).toBe(true)
  })

  it('declares convert format/packaging/scale rules and zip-compatible model output', () => {
    const cap = capability('convert_model')
    expect(cap.modelAllowed).toBe(false)
    expect(cap.inputPolicy.input.onExpired).toBe('reupload-file_token')
    expect(cap.validation.fields.format).toMatchObject({
      type: 'enum',
      required: true,
      values: ['GLTF', 'FBX', 'USDZ', 'OBJ', 'STL', '3MF'],
    })
    const rules = cap.validation.rules as Array<Record<string, any>>
    for (const id of [
      'scale_mode_value_pair',
      'scale_mode_vs_scale_factor',
      'scale_mode_obj_factor_only',
      'scale_fbx_preset',
      'force_symmetry_requires_quad',
      'vertex_colors_formats',
      'texture_packaging_fbx_only',
      'parameters_rejected',
    ]) {
      expect(
        rules.some((rule) => rule.id === id),
        id,
      ).toBe(true)
    }
    const modelFile = cap.outcome.files.find((entry: any) => entry.role === 'model')
    expect(modelFile).toMatchObject({
      selector: 'output.model_url',
      required: true,
      preserveAsIs: true,
      allowNoExtension: true,
    })
    expect(modelFile.extensions).toContain('.zip')
    expect(cap.outcome.files.find((entry: any) => entry.role === 'rendered_image')).toMatchObject({
      required: false,
    })
  })

  it('declares import input restrictions without task_id and normalization data', () => {
    const cap = capability('import_model')
    expect(cap.inputPolicy.input).toMatchObject({
      accepts: ['file', 'file_token', 'url'],
      taskIdAllowed: false,
      onExpired: 'not-applicable',
    })
    expect(cap.outcome.kind).toBe('files-and-data')
    expect(cap.outcome.files.map((entry: any) => entry.role)).toEqual(['model', 'rendered_image'])
    expect(cap.outcome.data.map((entry: any) => entry.field)).toEqual([
      'normalize_scale',
      'normalize_translation',
    ])
  })

  it('keeps rig-check as pure inline data and rig specs/model compatibility', () => {
    const check = capability('rig_check')
    expect(check.outcome.kind).toBe('data')
    expect(check.outcome.files).toEqual([])
    expect(check.outcome.data.map((entry: any) => entry.field)).toEqual([
      'riggable',
      'rig_type',
      'normalize_scale',
      'normalize_translation',
    ])
    expect(check.billing.kind).toBe('free')

    const rig = capability('rig_model')
    expect(rig.models).toEqual(['v1.0-20240301', 'v2.5-20260210', 'v3.0-20260909'])
    expect(rig.defaultModel).toBe('v1.0-20240301')
    expect(rig.inputPolicy.input).toMatchObject({
      formats: ['glb', 'fbx', 'obj', 'stl'],
      maxFaces: 100000,
      onExpired: 'reupload-file_token',
    })
    const rules = rig.validation.rules as Array<Record<string, any>>
    expect(rules.some((rule) => rule.id === 'rig_others_requires_v3')).toBe(true)
    expect(rules.some((rule) => rule.id === 'rig_spec_v3_only')).toBe(true)
    expect(rules.some((rule) => rule.id === 'rig_v1_biped_only')).toBe(true)
    expect(rig.billing.notes).toContain('$0.25')
    expect(model('v3.0-20260909').params.rigTypes).toContain('others')
    expect(model('v3.0-20260909').params.specs).toEqual(
      expect.arrayContaining(['actorcore', 'unity', 'unreal', 'vrm']),
    )
  })

  it('restricts retarget inputs to rigged task_id and rejects animation field mixes', () => {
    const cap = capability('retarget_animation')
    expect(cap.inputPolicy.input).toMatchObject({
      accepts: ['task_id'],
      required: true,
      onExpired: 'restricted',
    })
    expect(cap.inputPolicy.input.taskIdUpstreamTypes).toContain('rig_model')
    expect(cap.inputPolicy.input.recoveryHint).toContain('POST /models/import')
    const rules = cap.validation.rules as Array<Record<string, any>>
    expect(rules.some((rule) => rule.id === 'animation_mutually_exclusive')).toBe(true)
    expect(rules.some((rule) => rule.id === 'animation_required')).toBe(true)
    expect(cap.validation.fields.animations).toMatchObject({
      type: 'string[]',
      maxItems: 5,
    })
    expect(cap.validation.fields).toMatchObject({
      out_format: { values: ['glb', 'fbx'], default: 'glb' },
      export_with_geometry: { type: 'boolean', default: true },
      animate_in_place: { type: 'boolean', default: false },
    })
  })

  it('resolves every fixture output through manifest file/data selectors', () => {
    for (const id of ids) {
      const fixture = JSON.parse(fs.readFileSync(path.join(fixtures, id + '.json'), 'utf8'))
      const data = fixture.data
      expect(data.type).toBe(capability(id).taskType)
      const cap = capability(id)
      for (const entry of cap.outcome.files as Array<Record<string, any>>) {
        const value = atPath(data, entry.selector)
        if (entry.required) expect(typeof value, `${id}.${entry.selector}`).toBe('string')
        if (value === undefined) continue
        expect(typeof value).toBe('string')
        const ext = urlExtension(String(value))
        if (ext === '' && entry.allowNoExtension) continue
        expect(entry.extensions).toContain(ext)
      }
      for (const entry of cap.outcome.data as Array<Record<string, any>>) {
        const value = atPath(data, entry.selector)
        if (entry.required) expect(value, `${id}.${entry.selector}`).not.toBeUndefined()
        if (value === undefined) continue
        if (entry.type === 'boolean') expect(typeof value).toBe('boolean')
        if (entry.type === 'number') expect(typeof value).toBe('number')
        if (entry.type === 'string') expect(typeof value).toBe('string')
        if (entry.type === 'number[]') expect(Array.isArray(value)).toBe(true)
      }
      const files = (cap.outcome.files as Array<Record<string, any>>).map((entry) =>
        String(entry.selector).replace(/^output\./, ''),
      )
      const dataSelectors = (cap.outcome.data as Array<Record<string, any>>).map((entry) =>
        String(entry.selector).replace(/^output\./, ''),
      )
      for (const key of Object.keys(data.output || {})) {
        const allowed = [...files, ...dataSelectors].some(
          (selector) => selector === key || selector.startsWith(key + '.'),
        )
        expect(allowed, `${id} fixture output field ${key}`).toBe(true)
      }
    }
    const convert = JSON.parse(fs.readFileSync(path.join(fixtures, 'convert_model.json'), 'utf8'))
    expect(convert.data.output.model_url.endsWith('.zip')).toBe(true)
    const rigCheck = JSON.parse(fs.readFileSync(path.join(fixtures, 'rig_check.json'), 'utf8'))
    expect(rigCheck.data.output).toEqual({ riggable: true, rig_type: 'biped' })
  })
})
