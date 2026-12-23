import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TRIPO_ERROR_CODES,
  TRIPO_ERROR_RETRYABLE,
  TripoModuleError,
  isRetryableTripoCode,
  redactTripoText,
  toTripoErrorData,
} from '../../../../runtime/tripo/errors.js'
import {
  buildCatalogView,
  prepareRequest,
  probeLocalFile,
  validateTripoRequest,
} from '../../../../runtime/tripo/capabilities.js'
import { TRIPO_MANIFEST } from '../../../../runtime/tripo/capabilities.generated.js'
import type { TripoCallContext, TripoRequest } from '../../../../runtime/tripo/types.js'

const EXPECTED_RETRYABLE = {
  tripo_auth_invalid: false,
  tripo_not_connected: false,
  tripo_invalid_configuration: false,
  tripo_region_unavailable: false,
  tripo_credential_store_unavailable: false,
  tripo_connection_readonly: false,
  tripo_invalid_request: false,
  tripo_model_unsupported: false,
  tripo_capability_unsupported: false,
  tripo_insufficient_balance: false,
  tripo_submission_uncertain: false,
  tripo_task_not_found: false,
  tripo_output_expired: false,
  tripo_session_uncertain: false,
  tripo_rate_limited: true,
  tripo_upstream_unavailable: true,
  tripo_task_status_unknown: true,
  tripo_task_poll_timeout: true,
  tripo_download_failed: true,
  tripo_session_busy: true,
} as const

let workspace: string
let context: TripoCallContext
let fetchSpy: ReturnType<typeof vi.spyOn>

function makeFile(name: string, bytes: Buffer): string {
  const full = path.join(workspace, name)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, bytes)
  return full
}

function pngBytes(size = 4096): Buffer {
  const buffer = Buffer.alloc(size)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0)
  return buffer
}

function glbBytes(size = 64): Buffer {
  const buffer = Buffer.alloc(size)
  buffer.write('glTF', 0, 'ascii')
  buffer.writeUInt32LE(2, 4)
  buffer.writeUInt32LE(size, 8)
  return buffer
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

function expectError(fn: () => unknown, code: string, field: string): TripoModuleError {
  const error = captureError(fn)
  expect(error.code).toBe(code)
  expect(error.retryable).toBe(EXPECTED_RETRYABLE[code as keyof typeof EXPECTED_RETRYABLE])
  expect(error.details).toMatchObject({ field })
  return error
}

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-validation-'))
  fs.mkdirSync(path.join(workspace, 'models'))
  makeFile('image.png', pngBytes())
  makeFile('image.jpg', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(128)]))
  makeFile('model.glb', glbBytes())
  makeFile('model.gltf', Buffer.from('{"asset":{"version":"2.0"}}'))
  makeFile('model.obj', Buffer.from('v 0 0 0\nf 1 1 1\n'))
  makeFile('spoof.glb', pngBytes(128))
  makeFile('spoof.png', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(128)]))
  context = { workspaceDir: workspace }
  fetchSpy = vi.spyOn(globalThis, 'fetch')
})

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled()
  fetchSpy.mockRestore()
  fs.rmSync(workspace, { recursive: true, force: true })
})

describe('Tripo stable error catalogue', () => {
  it('matches the stable error catalogue exactly for codes and retryability', () => {
    expect([...TRIPO_ERROR_CODES].sort()).toEqual(Object.keys(EXPECTED_RETRYABLE).sort())
    for (const [code, retryable] of Object.entries(EXPECTED_RETRYABLE)) {
      expect(TRIPO_ERROR_RETRYABLE[code as keyof typeof TRIPO_ERROR_RETRYABLE]).toBe(retryable)
      expect(isRetryableTripoCode(code)).toBe(retryable)
    }
  })

  it('keeps structured error fields and redacts secrets/messages/headers', () => {
    const secretKey = 'tsk_live_supersecret12345'
    const error = new TripoModuleError({
      code: 'tripo_upstream_unavailable',
      message: `upstream failed Authorization: Bearer abc.def key=${secretKey} token=secret-value`,
      requestId: 'req_123',
      upstreamCode: 2015,
      details: {
        field: 'model',
        bearer: 'Bearer xyz',
        authorization: 'Bearer zzz',
        apiKey: secretKey,
      },
      secrets: ['secret-value'],
    })
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('TripoModuleError')
    expect(error.code).toBe('tripo_upstream_unavailable')
    expect(error.retryable).toBe(true)
    expect(error.requestId).toBe('req_123')
    expect(error.upstreamCode).toBe(2015)
    expect(error.message).not.toContain(secretKey)
    expect(error.message).not.toContain('abc.def')
    expect(error.message).not.toContain('secret-value')
    expect(JSON.stringify(error.details)).not.toContain(secretKey)
    expect(JSON.stringify(error.details)).not.toContain('Bearer xyz')
    expect(JSON.stringify(error.details)).not.toContain('authorization')
    expect(JSON.stringify(error.details)).not.toContain('apiKey')
    expect(error.details).toMatchObject({ field: 'model' })
    expect(redactTripoText('https://x/download?X-Amz-Signature=deadbeef')).not.toContain('deadbeef')
    const data = toTripoErrorData(error)
    expect(data).toMatchObject({
      code: 'tripo_upstream_unavailable',
      retryable: true,
      requestId: 'req_123',
      upstreamCode: 2015,
    })
    const plain = new TripoModuleError({ code: 'tripo_invalid_request', details: { field: 'x' } })
    expect(plain.retryable).toBe(false)
    expect(plain.message).toBe('tripo_invalid_request')
  })
})

describe('Tripo declarative validation core', () => {
  it('rejects unknown capability/model/retired models/missing required fields without HTTP', () => {
    expectError(
      () => validateTripoRequest({ capability: 'not_real' } as unknown as TripoRequest, context),
      'tripo_capability_unsupported',
      'capability',
    )
    expectError(
      () => validateTripoRequest({ capability: 'text_to_model' }, context),
      'tripo_invalid_request',
      'model',
    )
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_model',
            model: 'made-up',
            inputs: { prompt: { kind: 'text', value: 'cat' } },
          },
          context,
        ),
      'tripo_model_unsupported',
      'model',
    )
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_model',
            model: 'v2.5-20250123',
            inputs: { prompt: { kind: 'text', value: 'cat' } },
          },
          context,
        ),
      'tripo_model_unsupported',
      'model',
    )
    expectError(
      () => validateTripoRequest({ capability: 'text_to_model', model: 'v3.5-20261108' }, context),
      'tripo_invalid_request',
      'prompt',
    )
    // A model valid elsewhere is not accepted by a capability with an explicit list.
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'mesh_uv',
            model: 'v3.5-20261108',
            inputs: { input: { kind: 'file_token', value: 'file_abc123' } },
          },
          context,
        ),
      'tripo_model_unsupported',
      'model',
    )
    // Capabilities that disallow model reject it instead of ignoring it.
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'convert_model',
            model: 'v3.5-20260815',
            inputs: { input: { kind: 'file_token', value: 'file_abc123' } },
            params: { format: 'GLB' },
          },
          context,
        ),
      'tripo_invalid_request',
      'model',
    )
  })

  it('validates required/type/enum/range/conditional rules from the generated manifest', () => {
    const valid = validateTripoRequest(
      {
        capability: 'text_to_model',
        model: 'v3.5-20261108',
        inputs: { prompt: { kind: 'text', value: 'a red fox' } },
        params: {
          geometry_quality: 'standard',
          face_limit: 1_200_000,
          texture: false,
          pbr: false,
          generate_parts: true,
          export_orientation: '+x',
        },
      },
      context,
    )
    expect(valid.capability).toBe('text_to_model')
    expect(valid.model).toBe('v3.5-20261108')
    expect(valid.params).toEqual({
      geometry_quality: 'standard',
      face_limit: 1_200_000,
      texture: false,
      pbr: false,
      generate_parts: true,
      export_orientation: '+x',
    })
    expect(valid.inputs.prompt).toMatchObject({
      field: 'prompt',
      kind: 'text',
      value: 'a red fox',
    })

    // type errors
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_model',
            model: 'v3.5-20261108',
            inputs: { prompt: { kind: 'text', value: 'x' } },
            params: { face_limit: '1000' as unknown as number },
          },
          context,
        ),
      'tripo_invalid_request',
      'face_limit',
    )
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_model',
            model: 'v3.5-20261108',
            inputs: { prompt: { kind: 'text', value: 'x' } },
            params: { quad: 'yes' as unknown as boolean },
          },
          context,
        ),
      'tripo_invalid_request',
      'quad',
    )
    // enum error
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_model',
            model: 'v3.5-20261108',
            inputs: { prompt: { kind: 'text', value: 'x' } },
            params: { geometry_quality: 'ultra' },
          },
          context,
        ),
      'tripo_invalid_request',
      'geometry_quality',
    )
    // base minimum + model-conditional maximum
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_model',
            model: 'v3.5-20261108',
            inputs: { prompt: { kind: 'text', value: 'x' } },
            params: { face_limit: 0 },
          },
          context,
        ),
      'tripo_invalid_request',
      'face_limit',
    )
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_model',
            model: 'v3.5-20261108',
            inputs: { prompt: { kind: 'text', value: 'x' } },
            params: { face_limit: 2_000_001 },
          },
          context,
        ),
      'tripo_invalid_request',
      'face_limit',
    )
    // model option rejection
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_model',
            model: 'v3.5-20261108',
            inputs: { prompt: { kind: 'text', value: 'x' } },
            params: { quad: true },
          },
          context,
        ),
      'tripo_invalid_request',
      'quad',
    )
    // conditional mutual exclusion: generate_parts requires texture=false/pbr=false
    const partsError = expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_model',
            model: 'v3.5-20261108',
            inputs: { prompt: { kind: 'text', value: 'x' } },
            params: { generate_parts: true, texture: true, pbr: false },
          },
          context,
        ),
      'tripo_invalid_request',
      'texture',
    )
    expect(partsError.details).toMatchObject({
      field: 'texture',
      ruleId: 'generate_parts_requires_texture_false',
    })
    // conditional required (input/output source): image source missing, prompt missing
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'image_to_image',
            model: 'banana',
            inputs: {},
            params: {},
          },
          context,
        ),
      'tripo_invalid_request',
      'input',
    )
    // conditional required: edit_multiview requires prompts
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'edit_multiview',
            inputs: { input: { kind: 'task_id', value: '550e8400-e29b-41d4-a716-446655440000' } },
            params: {},
          },
          context,
        ),
      'tripo_invalid_request',
      'prompts',
    )
    // requireBoth + constrain: convert scale_mode/scale_value
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'convert_model',
            inputs: { input: { kind: 'file_token', value: 'file_abc123' } },
            params: { format: 'FBX', scale_mode: 'height' },
          },
          context,
        ),
      'tripo_invalid_request',
      'scale_value',
    )
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'convert_model',
            inputs: { input: { kind: 'file_token', value: 'file_abc123' } },
            params: { format: 'STL', scale_mode: 'height', scale_value: 1000 },
          },
          context,
        ),
      'tripo_invalid_request',
      'scale_value',
    )
    // object validator: texture_prompt exactly one source, style_image only with text
    const validTexture = validateTripoRequest(
      {
        capability: 'texture_model',
        model: 'v3.5-20260815',
        inputs: { input: { kind: 'file_token', value: 'file_abc123' } },
        params: {
          texture_prompt: { text: 'leather', style_image: { url: 'https://example.com/a.png' } },
        },
      },
      context,
    )
    expect(validTexture.params.texture_prompt).toEqual({
      text: 'leather',
      style_image: { url: 'https://example.com/a.png' },
    })
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'texture_model',
            inputs: { input: { kind: 'file_token', value: 'file_abc123' } },
            params: {
              texture_prompt: { text: 'leather', image: { url: 'https://example.com/a.png' } },
            },
          },
          context,
        ),
      'tripo_invalid_request',
      'texture_prompt',
    )
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'texture_model',
            inputs: { input: { kind: 'file_token', value: 'file_abc123' } },
            params: {
              texture_prompt: {
                image: { url: 'https://example.com/a.png' },
                style_image: { url: 'https://example.com/b.png' },
              },
            },
          },
          context,
        ),
      'tripo_invalid_request',
      'texture_prompt',
    )
  })

  it('normalizes snake_case params/inputs and keeps rules across both namespaces', () => {
    const variant = validateTripoRequest(
      {
        capability: 'image_to_image',
        model: 'banana',
        inputs: {
          inputs: [
            { kind: 'file', path: 'image.png' },
            { kind: 'url', value: 'https://example.com/two.png' },
          ],
        },
        params: { prompt: 'make it blue', size: '1024x1024', output_format: 'png' },
      },
      context,
    )
    expect(variant.model).toBe('banana')
    expect(variant.params).toEqual({
      prompt: 'make it blue',
      size: '1024x1024',
      output_format: 'png',
    })
    expect(Array.isArray(variant.inputs.inputs)).toBe(true)
    const arrayItems = variant.inputs.inputs as unknown as Array<Record<string, unknown>>
    expect(arrayItems).toHaveLength(2)
    expect(arrayItems[0]).toMatchObject({
      kind: 'file',
      localFile: { format: 'png', kind: 'image' },
    })
    expect(arrayItems[1]).toMatchObject({ kind: 'url', value: 'https://example.com/two.png' })

    // image source exactly one
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'image_to_image',
            model: 'banana',
            inputs: {
              input: { kind: 'file_token', value: 'file_one' },
              inputs: [{ kind: 'file_token', value: 'file_two' }],
            },
            params: { prompt: 'x' },
          },
          context,
        ),
      'tripo_invalid_request',
      'inputs',
    )
    // prompt required without template
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'image_to_image',
            model: 'banana',
            inputs: { input: { kind: 'file_token', value: 'file_one' } },
            params: {},
          },
          context,
        ),
      'tripo_invalid_request',
      'prompt',
    )
    // template satisfies prompt absence
    const templated = validateTripoRequest(
      {
        capability: 'image_to_image',
        model: 'banana',
        inputs: { input: { kind: 'file_token', value: 'file_one' } },
        params: { template: 'figure' },
      },
      context,
    )
    expect(templated.params.template).toBe('figure')
    // mesh_segment rules use ref_image input presence and prompt nonEmpty
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'mesh_segment',
            inputs: { input: { kind: 'file_token', value: 'file_mesh' } },
            params: { segmentation_mode: 'color' },
          },
          context,
        ),
      'tripo_invalid_request',
      'prompt',
    )
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'mesh_segment',
            inputs: {
              input: { kind: 'file_token', value: 'file_mesh' },
              ref_image: { kind: 'session_id', value: '550e8400-e29b-41d4-a716-446655440000' },
            },
            params: { segmentation_mode: 'color', prompt: 'head' },
          },
          context,
        ),
      'tripo_invalid_request',
      'ref_image',
    )
    // 2D size constraints
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_image',
            model: 'seedream_v5',
            inputs: { prompt: { kind: 'text', value: 'x' } },
            params: { size: '9999x9999' },
          },
          context,
        ),
      'tripo_invalid_request',
      'size',
    )
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_image',
            model: 'banana2',
            inputs: { prompt: { kind: 'text', value: 'x' } },
            params: { size: '2048x2048' },
          },
          context,
        ),
      'tripo_invalid_request',
      'size',
    )
    const bananaSize = validateTripoRequest(
      {
        capability: 'text_to_image',
        model: 'banana2',
        inputs: { prompt: { kind: 'text', value: 'x' } },
        params: { size: '2K' },
      },
      context,
    )
    expect(bananaSize.params.size).toBe('2K')
    // model compatibility across image models
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_image',
            model: 'seedream_v5',
            inputs: { prompt: { kind: 'text', value: 'x' } },
            params: { quality: 'high' },
          },
          context,
        ),
      'tripo_invalid_request',
      'quality',
    )
    expect(
      validateTripoRequest(
        {
          capability: 'text_to_image',
          model: 'chat_image_2',
          inputs: { prompt: { kind: 'text', value: 'x' } },
          params: { quality: 'high' },
        },
        context,
      ).params.quality,
    ).toBe('high')
  })

  it('rejects unknown fields, arrays not allowed, and upstream field namespace leaks', () => {
    const unknownParam = expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_model',
            model: 'v3.5-20261108',
            inputs: { prompt: { kind: 'text', value: 'x' } },
            params: { not_documented: true },
          },
          context,
        ),
      'tripo_invalid_request',
      'not_documented',
    )
    expect(JSON.stringify(unknownParam.details)).not.toContain('"true"')
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_model',
            model: 'v3.5-20261108',
            inputs: { prompt: { kind: 'text', value: 'x' } },
            params: { prompt: 'leak' },
          },
          context,
        ),
      'tripo_invalid_request',
      'prompt',
    )
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_model',
            model: 'v3.5-20261108',
            inputs: {
              prompt: { kind: 'text', value: 'x' },
              unknown_input: { kind: 'text', value: 'y' },
            },
          } as unknown as TripoRequest,
          context,
        ),
      'tripo_invalid_request',
      'unknown_input',
    )
    // array only where manifest allows it
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'text_to_model',
            model: 'v3.5-20261108',
            inputs: {
              prompt: [
                { kind: 'text', value: 'x' },
                { kind: 'text', value: 'y' },
              ],
            },
          },
          context,
        ),
      'tripo_invalid_request',
      'prompt',
    )
    // task_id not allowed for image_to_image image array
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'image_to_image',
            model: 'banana',
            inputs: {
              inputs: [{ kind: 'task_id', value: '550e8400-e29b-41d4-a716-446655440000' }],
            },
            params: { prompt: 'x' },
          },
          context,
        ),
      'tripo_invalid_request',
      'inputs[0]',
    )
    // import_model does not accept task_id at all
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'import_model',
            inputs: { input: { kind: 'task_id', value: '550e8400-e29b-41d4-a716-446655440000' } },
          },
          context,
        ),
      'tripo_invalid_request',
      'input',
    )
    // retarget is restricted to task_id
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'retarget_animation',
            inputs: { input: { kind: 'file_token', value: 'file_abc123' } },
            params: { animation: 'walk' },
          },
          context,
        ),
      'tripo_invalid_request',
      'input',
    )
  })

  it('validates local file kind/format/size/workspace and prepare reads only header/size', () => {
    const validFile = probeLocalFile('image.png', workspace, { field: 'input' })
    expect(validFile).toMatchObject({ format: 'png', kind: 'image', size: 4096 })

    // kind mismatch: model input given image file
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'texture_model',
            inputs: { input: { kind: 'file', path: 'image.png' } },
          },
          context,
        ),
      'tripo_invalid_request',
      'input',
    )
    // content signature mismatch: .glb extension with PNG bytes
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'texture_model',
            inputs: { input: { kind: 'file', path: 'spoof.glb' } },
            params: {},
          },
          context,
        ),
      'tripo_invalid_request',
      'input',
    )
    // unsupported extension for input policy (obj okay for texture, png not)
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'texture_model',
            inputs: { input: { kind: 'file', path: 'spoof.png' } },
          },
          context,
        ),
      'tripo_invalid_request',
      'input',
    )
    // path escape
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'texture_model',
            inputs: { input: { kind: 'file', path: '../outside.glb' } },
          },
          context,
        ),
      'tripo_invalid_request',
      'input',
    )
    // size limit 20MB image (sparse file, no huge write)
    const bigImage = path.join(workspace, 'big.png')
    fs.writeFileSync(bigImage, pngBytes(64))
    fs.truncateSync(bigImage, 20 * 1024 * 1024 + 1)
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'image_to_image',
            model: 'banana',
            inputs: { input: { kind: 'file', path: 'big.png' } },
            params: { prompt: 'x' },
          },
          context,
        ),
      'tripo_invalid_request',
      'input',
    )
    // file kind/format/size via manifest policy for valid local glb
    const validModel = validateTripoRequest(
      {
        capability: 'texture_model',
        inputs: { input: { kind: 'file', path: 'model.glb' } },
      },
      context,
    )
    expect(validModel.inputs.input).toMatchObject({
      kind: 'file',
      localFile: { format: 'glb', kind: 'model', size: 64 },
    })
    // valid gltf/obj
    expect(
      validateTripoRequest(
        {
          capability: 'import_model',
          inputs: { input: { kind: 'file', path: 'model.gltf' } },
        },
        context,
      ).inputs.input,
    ).toMatchObject({ localFile: { format: 'gltf' } })
    expect(
      validateTripoRequest(
        {
          capability: 'import_model',
          inputs: { input: { kind: 'file', path: 'model.obj' } },
        },
        context,
      ).inputs.input,
    ).toMatchObject({ localFile: { format: 'obj' } })

    // prepare only reads the header (<= 64 bytes) and stat size, never the whole file
    const readFileSpy = vi.spyOn(fs, 'readFileSync')
    const readSyncSpy = vi.spyOn(fs, 'readSync')
    const prepared = prepareRequest(
      {
        capability: 'image_to_image',
        model: 'banana',
        inputs: {
          inputs: [
            { kind: 'file', path: 'image.png' },
            { kind: 'file', path: 'image.png' },
          ],
        },
        params: { prompt: 'classify' },
        outputDir: 'out',
      },
      context,
    )
    expect(prepared.capability).toBe('image_to_image')
    expect(prepared.outputDir).toBe(path.join(workspace, 'out'))
    expect(prepared.inputs.map((entry) => entry.kind)).toEqual(['file', 'file'])
    expect(prepared.inputs.map((entry) => entry.field)).toEqual(['inputs[0]', 'inputs[1]'])
    expect(prepared.inputs[0]!.summary).toContain('png')
    expect(prepared.inputs[0]!.summary).toContain('4096 bytes')
    expect(prepared.inputs[0]!.summary).not.toContain('image.png')
    expect(prepared.outputs).toEqual({
      kind: 'files',
      fileRoles: ['generated_image'],
      dataFields: [],
    })
    expect(readFileSpy).not.toHaveBeenCalled()
    for (const call of readSyncSpy.mock.calls) {
      const args = call as unknown as unknown[]
      expect(Number(args[3])).toBeLessThanOrEqual(64)
    }
    readFileSpy.mockRestore()
    readSyncSpy.mockRestore()

    // print_autofix lowercase-only extension rule
    const uppercase = makeFile('UPPER.GLB', glbBytes())
    expect(uppercase).toContain('UPPER.GLB')
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'print_autofix',
            inputs: { input: { kind: 'file', path: 'UPPER.GLB' } },
            params: { max_size_3d_printer: 100 },
          },
          context,
        ),
      'tripo_invalid_request',
      'input',
    )
    // print_autofix rejects .gltf
    expectError(
      () =>
        validateTripoRequest(
          {
            capability: 'print_autofix',
            inputs: { input: { kind: 'file', path: 'model.gltf' } },
            params: { max_size_3d_printer: 100 },
          },
          context,
        ),
      'tripo_invalid_request',
      'input',
    )
  })

  it('projects the manifest into a filtered catalog with the same shape', () => {
    const full = buildCatalogView()
    expect(full.operations).toHaveLength(30)
    expect(full.capabilities).toHaveLength(20)
    expect(full.docsAsOf).toBe('2026-12-23')
    expect(full.sourcePath).toContain('contracts/source/tripo.json')
    expect(full.sourceSha256).toMatch(/^[0-9a-f]{64}$/)
    const filtered = buildCatalogView({ capability: 'mesh_uv' })
    expect(filtered.capabilities.map((entry) => entry.id)).toEqual(['mesh_uv'])
    expect(filtered.models.map((entry) => entry.id)).toEqual(['default'])
    expect(filtered.operations.every((entry) => entry.taskCapability === 'mesh_uv')).toBe(true)
    expect(filtered.operations.length).toBeGreaterThan(0)
    const byGroup = buildCatalogView({ group: 'mesh' })
    expect(byGroup.capabilities).toHaveLength(6)
    expect(
      byGroup.capabilities.every((cap) => TRIPO_MANIFEST.capabilities.some((c) => c.id === cap.id)),
    ).toBe(true)
  })
})

describe('Tripo strict public URL and texture_prompt validation', () => {
  function textureRequest(prompt: unknown): TripoRequest {
    return {
      capability: 'texture_model',
      model: 'v3.5-20260815',
      inputs: { input: { kind: 'file_token', value: 'file_ref001' } },
      params: { texture_prompt: prompt as never },
    }
  }

  function urlRequest(value: string): TripoRequest {
    return {
      capability: 'image_to_model',
      model: 'v3.5-20261108',
      inputs: { input: { kind: 'url', value } },
      params: {},
    }
  }

  function expectInvalidPrompt(prompt: unknown): TripoModuleError {
    const error = captureError(() => validateTripoRequest(textureRequest(prompt), context))
    expect(error.code).toBe('tripo_invalid_request')
    expect(error.retryable).toBe(false)
    expect(error.details).toMatchObject({ field: 'texture_prompt' })
    return error
  }

  it('accepts official texture_prompt shapes and keeps sendable shapes unchanged', () => {
    const prompts = [
      { text: 'leather' },
      { text: 'leather', style_image: { url: 'https://example.com/style.png' } },
      { text: 'leather', style_image: { file_token: 'file_style1' } },
      { image: { url: 'https://example.com/a.png' } },
      { image: { file_token: 'file_ref001' } },
      { images: [{ front: 'https://example.com/f.png' }, { left: 'file_left1' }] },
      {
        images: [
          { front: { url: 'https://example.com/f.png' } },
          { back: { file_token: 'file_ref002' } },
        ],
      },
      {
        images: [
          { front: { object: { bucket: 'my-bucket', key: 'front.png' } } },
          { right: { url: 'https://example.com/r.png' } },
        ],
      },
      { images: ['https://example.com/f.png', 'file_left1', null, ''] },
      { images: ['file_front1', '', 'file_back1', null] },
    ]
    for (const prompt of prompts) {
      const validated = validateTripoRequest(textureRequest(prompt), context)
      expect(validated.params.texture_prompt).toEqual(prompt)
    }
    const prepared = prepareRequest(textureRequest(prompts[1]), context)
    expect(prepared.capability).toBe('texture_model')
  })

  it('rejects malformed texture_prompt types, mutual exclusion, unknown fields and non-JSON values', () => {
    const invalid: unknown[] = [
      { text: 123 },
      { image: 42 },
      { text: 'leather', style_image: 42 },
      { text: 'leather', image: { url: 'https://example.com/a.png' } },
      {
        text: 'leather',
        images: [{ front: 'https://example.com/f.png' }, { left: 'https://example.com/l.png' }],
      },
      {
        image: { url: 'https://example.com/a.png' },
        images: [{ front: 'https://example.com/f.png' }, { left: 'https://example.com/l.png' }],
      },
      { style_image: { url: 'https://example.com/style.png' } },
      {
        image: { url: 'https://example.com/a.png' },
        style_image: { url: 'https://example.com/style.png' },
      },
      { text: 'leather', unknown: true },
      { text: 'leather', style_image: { kind: 'url', value: 'https://example.com/a.png' } },
      { image: { kind: 'url', value: 'https://example.com/a.png' } },
      { image: { url: 'http://127.0.0.1/a.png' } },
      { text: 'leather', style_image: { file_token: 'bad-token' } },
      { image: {} },
      { image: { url: 'https://example.com/a.png', file_token: 'file_a1' } },
      { image: { url: 'https://example.com/a.png', extra: 1 } },
      { text: '' },
      { images: [] },
      { images: [{ front: 'https://example.com/f.png' }] },
      { images: [{ left: 'https://example.com/l.png' }] },
      { images: [{ front: 'https://example.com/f.png' }, { front: 'https://example.com/f2.png' }] },
      { images: [{ front: 'https://example.com/f.png' }, { top: 'https://example.com/t.png' }] },
      {
        images: [
          { front: 'https://example.com/f.png', left: 'https://example.com/l.png' },
          { back: 'https://example.com/b.png' },
        ],
      },
      { images: [{ front: 'https://example.com/f.png' }, 'https://example.com/l.png'] },
      { images: ['https://example.com/f.png', 'https://example.com/l.png'] },
      { images: ['https://example.com/f.png', 'https://example.com/l.png', null, null, null] },
      { images: [null, 'https://example.com/l.png', null, null] },
      { images: ['https://example.com/f.png', null, null, null] },
      { images: ['https://example.com/f.png', 123, null, null] },
      {
        images: [
          { front: 'http://[::ffff:127.0.0.1]/f.png' },
          { left: 'https://example.com/l.png' },
        ],
      },
      {
        images: [
          { front: { url: 'http://localhost./f.png' } },
          { left: 'https://example.com/l.png' },
        ],
      },
      { images: [{ front: '', left: 'https://example.com/l.png' }] },
    ]
    for (const prompt of invalid) expectInvalidPrompt(prompt)

    const cyclic: Record<string, unknown> = { text: 'leather' }
    cyclic.self = cyclic
    const nonJson: unknown[] = [
      cyclic,
      { text: () => 'leather' },
      { text: undefined },
      { text: BigInt(1) },
      { text: new Date() },
      { text: Number.NaN },
    ]
    for (const prompt of nonJson) expectInvalidPrompt(prompt)
    expectError(
      () => prepareRequest(textureRequest(cyclic), context),
      'tripo_invalid_request',
      'texture_prompt',
    )
  })

  it('rejects loopback, private, link-local and encoded non-public URLs for inbound url inputs', () => {
    const blocked = [
      'http://localhost/x',
      'http://localhost./x',
      'http://LOCALHOST./x',
      'http://foo.localhost/x',
      'http://127.0.0.1/x',
      'http://127.1/x',
      'http://0177.0.0.1/x',
      'http://2130706433/x',
      'http://[::1]/x',
      'http://[::]/x',
      'http://[::ffff:127.0.0.1]/x',
      'http://[::ffff:7f00:1]/x',
      'http://[::ffff:10.0.0.1]/x',
      'http://10.0.0.1/x',
      'http://172.16.0.1/x',
      'http://192.168.1.1/x',
      'http://169.254.1.1/x',
      'http://0.0.0.0/x',
      'http://[fe80::1]/x',
      'http://[fc00::1]/x',
      'http://[fd12::1]/x',
      'http://[::ffff:192.168.1.1]/x',
    ]
    for (const url of blocked) {
      const error = captureError(() => validateTripoRequest(urlRequest(url), context))
      expect(error.code).toBe('tripo_invalid_request')
      expect(error.details).toMatchObject({ field: 'input' })
      expect(() => prepareRequest(urlRequest(url), context)).toThrowError(
        expect.objectContaining({ code: 'tripo_invalid_request' }) as Error,
      )
    }
    const allowed = [
      'https://example.com/a.png',
      'https://sub.example.com/a.png',
      'https://8.8.8.8/a.png',
      'https://[2606:4700:4700::1111]/a.png',
    ]
    for (const url of allowed) {
      const validated = validateTripoRequest(urlRequest(url), context)
      expect(validated.inputs.input).toMatchObject({ kind: 'url', value: url })
    }
  })
})
