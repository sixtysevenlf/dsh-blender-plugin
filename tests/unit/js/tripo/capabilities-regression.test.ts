import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getInputFieldSpecs,
  getModelSpec,
  getOperationSpec,
  isPublicHttpUrl,
  listCapabilities,
  listModels,
  outputSelectorsFor,
  probeLocalFile,
  requireWorkspace,
  validateTripoRequest,
} from '../../../../runtime/tripo/capabilities.js'
import { TripoModuleError } from '../../../../runtime/tripo/errors.js'
import type { TripoCallContext, TripoRequest } from '../../../../runtime/tripo/types.js'

const UUID = '550e8400-e29b-41d4-a716-446655440000'
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(128),
])

let workspace: string
let context: TripoCallContext

function writeFile(name: string, data: Buffer | string): string {
  const full = path.join(workspace, name)
  fs.writeFileSync(full, data)
  return full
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

function expectInvalid(request: TripoRequest, field: string): TripoModuleError {
  const error = captureError(() => validateTripoRequest(request, context))
  expect(error.code).toBe('tripo_invalid_request')
  expect(error.details).toMatchObject({ field })
  return error
}

function textToModel(prompt = 'cat', overrides: Partial<TripoRequest> = {}): TripoRequest {
  return {
    capability: 'text_to_model',
    model: 'v3.5-20261108',
    inputs: { prompt: { kind: 'text', value: prompt } },
    params: {},
    ...overrides,
  }
}

function textureRequest(prompt: unknown): TripoRequest {
  return {
    capability: 'texture_model',
    model: 'v3.5-20260815',
    inputs: { input: { kind: 'file_token', value: 'file_ref001' } },
    params: { texture_prompt: prompt as never },
  }
}

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-capabilities-regression-'))
  context = { workspaceDir: workspace }
  writeFile('image.png', PNG)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(workspace, { recursive: true, force: true })
})

describe('Tripo capability catalog helpers and public URL boundaries', () => {
  it('serves catalog lookups and rejects unknown capability selectors', () => {
    expect(listCapabilities().length).toBeGreaterThan(0)
    expect(listModels().length).toBeGreaterThan(0)
    expect(getModelSpec('v3.5-20261108')?.id).toBe('v3.5-20261108')
    expect(getModelSpec('__missing_model__')).toBeUndefined()
    expect(getOperationSpec('__missing_operation__')).toBeUndefined()
    expect(getInputFieldSpecs('text_to_model')).toHaveProperty('prompt')

    const fieldError = captureError(() => getInputFieldSpecs('__missing_capability__'))
    expect(fieldError.code).toBe('tripo_capability_unsupported')
    expect(fieldError.details).toMatchObject({ field: 'capability' })

    expect(outputSelectorsFor('text_to_model').kind).toBe('files')
    const selectorError = captureError(() => outputSelectorsFor('__missing_capability__'))
    expect(selectorError.code).toBe('tripo_capability_unsupported')
    expect(selectorError.details).toMatchObject({ field: 'capability' })
  })

  it('parses full IPv6 groups and rejects NAT64 non-public destinations', () => {
    expect(isPublicHttpUrl('https://[2606:4700:4701:1111:2222:3333:4444:5555]/a.png')).toBe(true)
    expect(isPublicHttpUrl('https://[64:ff9b::7f00:1]/a.png')).toBe(false)
    expect(isPublicHttpUrl('https://example.com/a.png')).toBe(true)
  })
})

describe('Tripo local format probing boundaries', () => {
  it('accepts webp, usd and binary STL signatures and rejects unknown binaries', () => {
    writeFile(
      'image.webp',
      Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8)]),
    )
    const validStl = Buffer.alloc(134)
    validStl.writeUInt32LE(1, 80)
    writeFile('model.stl', validStl)
    const badStl = Buffer.alloc(84)
    badStl.writeUInt32LE(1, 80)
    writeFile('bad.stl', badStl)
    writeFile('unknown.glb', Buffer.from([0, 1, 2, 3]))

    expect(probeLocalFile('image.webp', workspace)).toMatchObject({ format: 'webp', kind: 'image' })
    expect(probeLocalFile('model.stl', workspace)).toMatchObject({ format: 'stl', kind: 'model' })

    const badStlError = captureError(() => probeLocalFile('bad.stl', workspace))
    expect(badStlError.code).toBe('tripo_invalid_request')
    expect(badStlError.details).toMatchObject({ field: 'file' })
    const unknownError = captureError(() => probeLocalFile('unknown.glb', workspace))
    expect(unknownError.code).toBe('tripo_invalid_request')
  })

  it('rejects missing/empty paths, extension allowlists and kind mismatches', () => {
    expect(captureError(() => probeLocalFile('', workspace)).details).toMatchObject({
      field: 'file',
    })
    expect(captureError(() => probeLocalFile('missing.png', workspace)).details).toMatchObject({
      field: 'file',
    })
    expect(
      captureError(() => probeLocalFile('image.png', workspace, { allowedExtensions: ['.jpg'] }))
        .code,
    ).toBe('tripo_invalid_request')
    expect(
      captureError(() => probeLocalFile('image.png', workspace, { fileKind: 'model' })).code,
    ).toBe('tripo_invalid_request')
  })
})

describe('Tripo request validation uncovered boundaries', () => {
  it('validates workspace context, model/input/param shapes and output directory', () => {
    expect(captureError(() => requireWorkspace(null as never)).details).toMatchObject({
      field: 'context.workspaceDir',
    })
    expect(
      captureError(() => requireWorkspace({ workspaceDir: path.join(workspace, 'missing-dir') }))
        .details,
    ).toMatchObject({ field: 'context.workspaceDir' })
    const file = writeFile('not-a-dir.png', PNG)
    expect(captureError(() => requireWorkspace({ workspaceDir: file })).details).toMatchObject({
      field: 'context.workspaceDir',
    })

    expectInvalid(
      {
        capability: 'text_to_model',
        model: 42 as unknown as string,
        inputs: { prompt: { kind: 'text', value: 'cat' } },
      },
      'model',
    )
    expectInvalid(textToModel('cat', { params: 'bad' as never }), 'params')
    expectInvalid(textToModel('cat', { inputs: 'bad' as never }), 'inputs')
    expectInvalid(textToModel('cat', { outputDir: '' }), 'outputDir')
    expectInvalid(textToModel(''), 'prompt')

    const retarget: TripoRequest = {
      capability: 'retarget_animation',
      inputs: { input: { kind: 'task_id', value: UUID } },
      params: { animations: [123] as never },
    }
    expectInvalid(retarget, 'animations')

    const editMultiview: TripoRequest = {
      capability: 'edit_multiview',
      inputs: { input: { kind: 'task_id', value: UUID } },
      params: { prompts: [{}] as never },
    }
    expectInvalid(editMultiview, 'prompts[0].prompt')
  })

  it('rejects invalid custom image size bounds and invalid texture image references', () => {
    const image = (model: string, size: string): TripoRequest => ({
      capability: 'text_to_image',
      model,
      inputs: { prompt: { kind: 'text', value: 'cat' } },
      params: { size },
    })
    expectInvalid(image('banana_pro', '0x1024'), 'size')
    expectInvalid(image('banana_pro', '4096x1024'), 'size')
    expectInvalid(image('banana_pro', '1600x400'), 'size')
    expectInvalid(image('seedream_v4', '256x16384'), 'size')
    expectInvalid(image('seedream_v4', '16384x256'), 'size')

    const invalidPrompts = [
      { images: [{ front: { foo: 1 } }, { left: 'https://example.com/l.png' }] },
      {
        images: [
          { front: { object: { bucket: 'bucket' } } },
          { left: 'https://example.com/l.png' },
        ],
      },
      {
        images: [
          { front: { object: { bucket: '   ', key: 'front.png' } } },
          { left: 'https://example.com/l.png' },
        ],
      },
      {
        images: [{ left: 'https://example.com/l.png' }, { back: 'https://example.com/b.png' }],
      },
      { images: ['not-a-url', 'file_left1', '', null] },
    ]
    for (const prompt of invalidPrompts) {
      const error = captureError(() => validateTripoRequest(textureRequest(prompt), context))
      expect(error.code).toBe('tripo_invalid_request')
      expect(error.details).toMatchObject({ field: 'texture_prompt' })
    }
  })
})
