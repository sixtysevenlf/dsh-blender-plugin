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
const ids = ['text_to_image', 'image_to_image', 'image_to_multiview', 'edit_multiview'] as const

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

describe('Tripo 2D image manifest', () => {
  it('matches the handwritten oracle for all four image capabilities', () => {
    for (const id of ids) {
      expect(capability(id)).toEqual(oracle.capabilities[id])
      expect(oracle.taskTypes[id]).toBe(id)
    }
    expect(TRIPO_MANIFEST.models).toEqual(oracle.models)
  })

  it('keeps retiring chat_image models unselectable and excludes seedream_v4 from image-to-image', () => {
    for (const id of ['chat_image_1', 'chat_image_1.5']) {
      expect(model(id).selectable).toBe(false)
      expect(model(id).params).toMatchObject({ retiring: true })
      for (const cap of ids) expect(capability(cap).models).not.toContain(id)
    }
    expect(capability('text_to_image').models).toContain('seedream_v4')
    expect(capability('text_to_image').defaultModel).toBe('seedream_v4')
    expect(capability('image_to_image').models).not.toContain('seedream_v4')
    expect(capability('image_to_image').defaultModel).toBe('seedream_v5')
    for (const id of capability('text_to_image').models) {
      expect(model(id).selectable).toBe(true)
    }
    for (const id of capability('image_to_image').models) {
      expect(model(id).selectable).toBe(true)
    }
    for (const id of ['image_to_multiview', 'edit_multiview']) {
      expect(capability(id).modelAllowed).toBe(false)
      expect(capability(id).models).toEqual([])
    }
  })

  it('declares model-specific quality, size and input limits with sources', () => {
    expect(model('banana').params.size).toMatchObject({ custom: false, default: '2048x2048' })
    expect(model('banana').params.size.fixedSizes).toContain('832x1248')
    expect(model('banana2').params.size).toMatchObject({
      keywords: ['0.5K', '1K', '2K', '4K'],
      custom: false,
    })
    expect(model('banana_pro').params.size.custom).toEqual({
      maxEdge: 3840,
      multipleOf: 16,
      maxLongShortRatio: 3,
      pixelMin: 655360,
      pixelMax: 8294400,
    })
    expect(model('seedream_v4').params).toMatchObject({
      supports: ['text_to_image'],
      size: { keywords: ['2K', '4K'], default: '2048x2048' },
    })
    expect(model('chat_image_2').params.quality).toEqual(['low', 'medium', 'high'])
    expect(model('chat_image_2.5_flare').params).toMatchObject({
      quality: ['low', 'medium', 'high', 'xhigh', 'max'],
      background: ['auto', 'opaque', 'transparent'],
    })
    for (const id of ids) {
      const cap = capability(id)
      for (const url of cap.billing.sourceUrls as string[]) expect(url).toContain('pricing')
    }
    const textRules = capability('text_to_image').validation.rules as Array<Record<string, any>>
    expect(textRules.some((rule) => rule.id === 'quality_requires_chat_image')).toBe(true)
    expect(textRules.some((rule) => rule.id === 'transparent_requires_png')).toBe(true)
    expect(
      textRules.some(
        (rule) => rule.type === 'imageSize' && rule.when?.modelIn?.includes('seedream_v4'),
      ),
    ).toBe(true)
    expect(
      textRules.some(
        (rule) => rule.type === 'imageSize' && rule.when?.modelIn?.includes('banana2'),
      ),
    ).toBe(true)
  })

  it('declares image-to-image mutually exclusive input/inputs and per-model max inputs', () => {
    const cap = capability('image_to_image')
    expect(cap.inputPolicy.input).toMatchObject({
      accepts: ['file', 'file_token', 'url', 'task_id'],
      required: false,
      taskIdUpstreamTypes: [
        'text_to_image',
        'image_to_image',
        'image_to_multiview',
        'edit_multiview',
      ],
    })
    expect(cap.inputPolicy.inputs).toMatchObject({
      accepts: ['file', 'file_token', 'url'],
      array: true,
      minItems: 1,
      taskIdAllowed: false,
      maxItemsByModel: {
        seedream_v5: 4,
        banana: 10,
        banana_pro: 10,
        banana2: 10,
        chat_image_2: 16,
        'chat_image_2.5_flare': 16,
        'chat_image_2.5_sunburst': 16,
      },
    })
    const rules = cap.validation.rules as Array<Record<string, any>>
    expect(rules.some((rule) => rule.id === 'image_source_exactly_one')).toBe(true)
    expect(rules.some((rule) => rule.id === 'image_source_required')).toBe(true)
    expect(rules.some((rule) => rule.id === 'prompt_required_without_template')).toBe(true)
  })

  it('maps image-to-multiview nested views and edit-multiview upstream restrictions', () => {
    const multiview = capability('image_to_multiview')
    expect(multiview.outcome.files).toEqual([
      {
        role: 'front_view',
        selector: 'output.generate_multiview_image.front_view_url',
        required: true,
        extensions: ['.png'],
        basename: 'front_view',
      },
      {
        role: 'left_view',
        selector: 'output.generate_multiview_image.left_view_url',
        required: true,
        extensions: ['.png'],
        basename: 'left_view',
      },
      {
        role: 'back_view',
        selector: 'output.generate_multiview_image.back_view_url',
        required: true,
        extensions: ['.png'],
        basename: 'back_view',
      },
      {
        role: 'right_view',
        selector: 'output.generate_multiview_image.right_view_url',
        required: true,
        extensions: ['.png'],
        basename: 'right_view',
      },
    ])
    expect(new Set(multiview.outcome.files.map((entry: any) => entry.role)).size).toBe(4)
    const edit = capability('edit_multiview')
    expect(edit.inputPolicy.input).toEqual({
      accepts: ['task_id'],
      required: true,
      taskIdUpstreamTypes: ['image_to_multiview'],
      onExpired: 'restricted',
      recoveryHint:
        'Run Image to Multiview again with the original image and use the new task_id after it succeeds.',
    })
    expect(edit.validation.fields.prompts).toMatchObject({
      type: 'object[]',
      required: true,
      minItems: 1,
      maxItems: 4,
      uniqueBy: 'view',
    })
    expect(edit.validation.fields.prompts.items.properties).toEqual({
      prompt: { type: 'string', required: true, minLength: 1, maxLength: 1024 },
      view: { type: 'enum', required: true, values: ['front', 'left', 'back', 'right'] },
    })
    expect(edit.outcome.files).toEqual(multiview.outcome.files)
    expect(multiview.billing.notes).toContain('$0.10')
    expect(edit.billing.notes).toContain('$0.05 per edited image')
  })

  it('resolves every fixture output key through the manifest outcome selectors', () => {
    for (const id of ids) {
      const fixture = JSON.parse(fs.readFileSync(path.join(fixtures, id + '.json'), 'utf8'))
      const data = fixture.data
      expect(data.type).toBe(id)
      const cap = capability(id)
      const files = cap.outcome.files as Array<Record<string, any>>
      for (const entry of files) {
        const value = atPath(data, entry.selector)
        if (entry.required) expect(typeof value, `${id}.${entry.selector}`).toBe('string')
        if (value !== undefined) {
          expect(typeof value).toBe('string')
          expect(entry.extensions).toContain(urlExtension(String(value)))
        }
      }
      const selectors = files.map((entry) => String(entry.selector).replace(/^output\./, ''))
      for (const key of Object.keys(data.output || {})) {
        const dotted = 'output.' + key
        expect(
          selectors.some(
            (selector) =>
              selector === key || selector.startsWith(key + '.') || dotted.startsWith(selector),
          ),
          `${id} fixture field ${key}`,
        ).toBe(true)
      }
    }
  })
})
