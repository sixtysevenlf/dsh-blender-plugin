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

const ids = ['text_to_model', 'image_to_model', 'multiview_to_model', 'image_to_splat'] as const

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

function urlExtension(url: string): string {
  try {
    return path.extname(new URL(url).pathname).toLowerCase()
  } catch {
    return ''
  }
}

describe('Tripo 3D generation manifest', () => {
  it('matches the handwritten oracle for all four 3D generation capabilities', () => {
    for (const id of ids) {
      expect(capability(id)).toEqual(oracle.capabilities[id])
      expect(oracle.taskTypes[id]).toBe(id)
    }
    expect(TRIPO_MANIFEST.models).toEqual(oracle.models)
  })

  it('publishes only active selectable models from the 3D family list', () => {
    const active = ['v3.5-20261108', 'v3.1-20260211', 'v3.0-20250812', 'P2-20260801', 'P1-20260311']
    for (const id of active) expect(model(id).selectable).toBe(true)
    expect(model('v2.5-20250123').selectable).toBe(false)
    for (const id of ids.slice(0, 3)) {
      expect([...capability(id).models]).toEqual(active)
      expect(capability(id).modelRequired).toBe(true)
      expect(capability(id).models).not.toContain('v2.5-20250123')
      for (const modelId of capability(id).models) expect(model(modelId).selectable).toBe(true)
    }
  })

  it('declares H/P model capabilities and rejects H3.5 quad/smart_low_poly', () => {
    expect(model('v3.5-20261108').params).toMatchObject({
      quad: false,
      smartLowPoly: false,
      upscale: true,
      faceLimit: { standard: 2000000, detailed: 5000000 },
    })
    expect(model('v3.1-20260211').params).toMatchObject({ quad: true, smartLowPoly: true })
    expect(model('v3.0-20250812').params).toMatchObject({ quad: true, smartLowPoly: true })
    expect(model('P2-20260801').params).toMatchObject({
      quad: true,
      smartLowPoly: false,
      generateParts: false,
      faceLimit: { minTriangle: 48, triangle: 50000, minQuad: 48, quad: 25000 },
    })
    expect(model('P1-20260311').params).toMatchObject({
      quad: false,
      faceLimit: { min: 50, max: 20000 },
    })
    expect(model('v2.5-20250123').params).toMatchObject({
      retired: true,
      retiredAt: '2026-12-01',
      code: 2015,
    })
    for (const id of ['text_to_model', 'image_to_model', 'multiview_to_model']) {
      const rules = capability(id).validation.rules as Array<Record<string, any>>
      expect(rules.some((rule) => rule.id === 'h35_no_quad')).toBe(true)
      expect(rules.some((rule) => rule.id === 'smart_low_poly_model_support')).toBe(true)
      expect(rules.some((rule) => rule.id === 'upscale_h35_only')).toBe(true)
      expect(rules.some((rule) => rule.id === 'generate_parts_requires_texture_false')).toBe(true)
    }
    const text = capability('text_to_model')
    expect(text.validation.fields.negative_prompt.models).toEqual(['P2-20260801', 'P1-20260311'])
    expect(text.validation.fields.image_seed.models).toEqual(['P2-20260801', 'P1-20260311'])
    expect(text.validation.fields.geometry_quality.models).toEqual([
      'v3.5-20261108',
      'v3.1-20260211',
      'v3.0-20250812',
    ])
    expect(text.inputPolicy.prompt).toMatchObject({
      accepts: ['text'],
      required: true,
      maxLength: 1024,
    })
    expect(text.billing.kind).toBe('billable')
    expect(text.sourceUrls).toEqual([
      'https://developers.tripo3d.ai/en/docs/generation-text-to-model/standard',
      'https://developers.tripo3d.ai/en/docs/generation-text-to-model/p',
    ])
  })

  it('declares image/multiview input policies including upstream task restrictions', () => {
    expect(capability('image_to_model').inputPolicy.input).toMatchObject({
      accepts: ['file', 'file_token', 'url', 'task_id'],
      required: true,
      taskIdUpstreamTypes: ['text_to_image', 'image_to_image'],
      onExpired: 'reupload-file_token',
    })
    expect(capability('image_to_model').validation.fields).toMatchObject({
      enable_image_autofix: { type: 'boolean', default: false },
      texture_alignment: { type: 'enum', default: 'original_image' },
      orientation: { type: 'enum', default: 'default' },
    })
    expect(capability('multiview_to_model').inputPolicy.inputs).toMatchObject({
      accepts: ['file', 'file_token', 'url', 'task_id'],
      array: true,
      viewOrder: ['front', 'left', 'back', 'right'],
      minItems: 2,
      maxItems: 4,
      frontRequired: true,
      taskIdUpstreamTypes: ['image_to_multiview', 'edit_multiview'],
      taskIdSingleOnly: true,
      taskIdCannotMix: true,
      onExpired: 'restricted',
    })
    const rules = capability('multiview_to_model').validation.rules as Array<Record<string, any>>
    expect(rules.some((rule) => rule.id === 'p1_face_limit')).toBe(true)
    expect(rules.some((rule) => rule.id === 'p2_face_limit_quad')).toBe(true)
  })

  it('declares splat as a file-only capability without a model field', () => {
    const splat = capability('image_to_splat')
    expect(splat.modelAllowed).toBe(false)
    expect(splat.modelRequired).toBe(false)
    expect(splat.models).toEqual([])
    expect(splat?.inputPolicy?.input?.taskIdUpstreamTypes).toEqual([
      'text_to_image',
      'image_to_image',
      'image_to_multiview',
      'edit_multiview',
    ])
    expect(splat.outcome.files).toEqual([
      {
        role: 'model',
        selector: 'output.model_url',
        required: true,
        extensions: ['.splat'],
        basename: 'model',
      },
    ])
    expect(splat.billing.notes).toContain('30 credits')
  })

  it('maps every fixture output field to manifest artifact selectors, roles and extensions', () => {
    for (const id of ids) {
      const fixture = JSON.parse(fs.readFileSync(path.join(fixtures, id + '.json'), 'utf8'))
      const data = fixture.data
      expect(data.type).toBe(id)
      expect(oracle.taskTypes[data.type]).toBe(id)
      const cap = capability(id)
      const files = cap.outcome.files as Array<Record<string, any>>
      const selectors = new Map(
        files.map((entry) => [String(entry.selector).replace(/^output\./, ''), entry]),
      )
      const outputKeys = Object.keys(data.output || {})
      for (const key of outputKeys) {
        expect(selectors.has(key), `${id} fixture field ${key}`).toBe(true)
      }
      for (const [field, entry] of selectors) {
        const value = data.output?.[field]
        if (entry.required) expect(typeof value, `${id}.${field} required`).toBe('string')
        if (value === undefined) continue
        expect(typeof value).toBe('string')
        expect(entry.extensions).toContain(urlExtension(value))
      }
      expect(cap.outcome.kind).toBe('files')
      expect(cap.outcome.files.some((entry: any) => entry.role === 'model')).toBe(true)
    }
    expect(capability('text_to_model').outcome.files.map((entry: any) => entry.role)).toEqual([
      'model',
      'rendered_image',
      'generated_image',
    ])
    expect(capability('image_to_model').outcome.files.map((entry: any) => entry.role)).toEqual([
      'model',
      'rendered_image',
    ])
    expect(capability('multiview_to_model').outcome.files.map((entry: any) => entry.role)).toEqual([
      'model',
      'rendered_image',
    ])
  })
})
