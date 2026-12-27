import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTripoFiles } from '../../../../runtime/tripo/files.js'
import { createTripoTransport } from '../../../../runtime/tripo/transport.js'
import { TripoModuleError } from '../../../../runtime/tripo/errors.js'
import type { TripoRetryConfig } from '../../../../runtime/tripo/transport.js'
import type { TripoFileInput } from '../../../../runtime/tripo/types.js'

const MB = 1024 * 1024
const IMAGE_LIMIT = 20 * MB
const MODEL_LIMIT = 150 * MB
const MULTIPART_THRESHOLD = 60 * MB
const KEY = 'ov-test-files-key-123456'

const HEADERS: Record<string, Buffer | string> = {
  jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  webp: Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]),
  bmp: Buffer.from('BM'),
  tiff: Buffer.from([0x49, 0x49, 0x2a, 0x00]),
  glb: Buffer.from('glTF'),
  gltf: '{"asset":{"version":"2.0"}}',
  fbx: 'Kaydara FBX Binary  ',
  obj: 'v 0 0 0\n' + ' '.repeat(56),
  stl: 'solid cube\n',
  '3mf': Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  usdz: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
}

type FetchMock = ReturnType<typeof vi.fn>

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function textResponse(
  body: string,
  status: number,
  headers: Record<string, string> = {},
): Response {
  return new Response(body, { status, headers })
}

let workspace: string

function writeSparseFile(relativePath: string, header: Buffer | string, size?: number): string {
  const full = path.join(workspace, relativePath)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, header)
  const target = size ?? Buffer.byteLength(header)
  if (target > Buffer.byteLength(header)) fs.truncateSync(full, target)
  return full
}

function writeFormatFile(
  relativePath: string,
  format: keyof typeof HEADERS,
  size?: number,
): string {
  return writeSparseFile(relativePath, HEADERS[format], size)
}

function makeUploadFetch(): FetchMock {
  let presignSeq = 0
  let multipartSeq = 0
  return vi.fn(async (url: string, init?: Record<string, unknown>) => {
    if (url === 'https://openapi.tripo3d.ai/v3/files') {
      multipartSeq += 1
      return jsonResponse({
        code: 0,
        status: 'success',
        data: { file_token: `file_multipart_${multipartSeq}` },
      })
    }
    if (url === 'https://openapi.tripo3d.ai/v3/files/presign') {
      presignSeq += 1
      const body = JSON.parse(String(init?.body ?? '')) as Record<string, unknown>
      return jsonResponse({
        code: 0,
        status: 'success',
        data: {
          presigned_url: `https://storage.example/put/${presignSeq}?X-Amz-Signature=secret-${presignSeq}`,
          file_token: `file_presign_${presignSeq}`,
          expires_in: 1800,
          echo_format: body.format,
        },
      })
    }
    if (url.startsWith('https://storage.example/put/')) {
      return textResponse('', 200)
    }
    throw new Error(`unexpected fetch URL: ${url}`)
  })
}

function makeFiles(
  fetchMock: FetchMock,
  options: { retry?: TripoRetryConfig; sleep?: (ms: number) => Promise<void> } = {},
) {
  const sleep = vi.fn(options.sleep ?? (async () => {}))
  const transport = createTripoTransport({
    region: 'ov',
    apiKey: KEY,
    fetch: fetchMock as unknown as typeof fetch,
    sleep,
    random: () => 0.5,
    retry: options.retry,
  })
  return { files: createTripoFiles(transport), sleep }
}

async function rejectError(promise: Promise<unknown>): Promise<TripoModuleError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(TripoModuleError)
    return error as TripoModuleError
  }
  throw new Error('expected a rejected TripoModuleError')
}

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-files-'))
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(workspace, { recursive: true, force: true })
})

describe('Tripo files format × mode upload matrix', () => {
  it('routes every format row at representative sizes and normalizes .jpg to jpeg', async () => {
    const cases: Array<{
      file: string
      format: string
      kind: 'image' | 'model'
      size: number
      expectedMode: 'multipart' | 'presign'
    }> = [
      { file: 'photo.jpg', format: 'jpeg', kind: 'image', size: 4096, expectedMode: 'multipart' },
      { file: 'art.png', format: 'png', kind: 'image', size: 4096, expectedMode: 'multipart' },
      { file: 'pic.webp', format: 'webp', kind: 'image', size: 2 * MB, expectedMode: 'presign' },
      { file: 'pic.bmp', format: 'bmp', kind: 'image', size: 2 * MB, expectedMode: 'presign' },
      { file: 'pic.tiff', format: 'tiff', kind: 'image', size: 2 * MB, expectedMode: 'presign' },
      { file: 'small.glb', format: 'glb', kind: 'model', size: 4096, expectedMode: 'multipart' },
      { file: 'small.gltf', format: 'gltf', kind: 'model', size: 4096, expectedMode: 'multipart' },
      { file: 'small.fbx', format: 'fbx', kind: 'model', size: 4096, expectedMode: 'multipart' },
      { file: 'small.obj', format: 'obj', kind: 'model', size: 4096, expectedMode: 'multipart' },
      { file: 'small.stl', format: 'stl', kind: 'model', size: 4096, expectedMode: 'multipart' },
      { file: 'small.3mf', format: '3mf', kind: 'model', size: 4096, expectedMode: 'presign' },
      { file: 'small.usdz', format: 'usdz', kind: 'model', size: 4096, expectedMode: 'presign' },
    ]
    for (const entry of cases) {
      writeFormatFile(entry.file, entry.format, entry.size)
      const fetchMock = makeUploadFetch()
      const { files } = makeFiles(fetchMock)
      const view = await files.upload({ path: entry.file, workspaceDir: workspace })
      expect(view, entry.file).toEqual({
        fileToken: entry.expectedMode === 'multipart' ? 'file_multipart_1' : 'file_presign_1',
        kind: entry.kind,
        format: entry.format,
        size: entry.size,
        mode: entry.expectedMode,
      })
      if (entry.expectedMode === 'multipart') {
        expect(fetchMock, entry.file).toHaveBeenCalledTimes(1)
        const call = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
        expect(call[0]).toBe('https://openapi.tripo3d.ai/v3/files')
        expect(call[1].method).toBe('POST')
        expect((call[1].headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`)
        const form = call[1].body as FormData
        const uploaded = form.get('file') as File
        expect(uploaded).toBeTruthy()
        expect(uploaded.size).toBe(entry.size)
      } else {
        expect(fetchMock, entry.file).toHaveBeenCalledTimes(2)
        const presignCall = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
        expect(presignCall[0]).toBe('https://openapi.tripo3d.ai/v3/files/presign')
        expect(presignCall[1].method).toBe('POST')
        expect(JSON.parse(String(presignCall[1].body))).toEqual({ format: entry.format })
        expect((presignCall[1].headers as Record<string, string>).Authorization).toBe(
          `Bearer ${KEY}`,
        )
        const putCall = fetchMock.mock.calls[1] as [string, Record<string, unknown>]
        expect(putCall[0]).toBe('https://storage.example/put/1?X-Amz-Signature=secret-1')
        expect(putCall[1].method).toBe('PUT')
        const putHeaders = putCall[1].headers as Record<string, string>
        expect(putHeaders.Authorization).toBeUndefined()
        expect(JSON.stringify(putHeaders)).not.toContain('Bearer')
        expect(putHeaders['Content-Type']).toBe('application/octet-stream')
        expect((putCall[1].body as Blob).size).toBe(entry.size)
      }
    }
  })

  it('enforces exact 20 MB, 60 MB and 150 MB auto boundaries', async () => {
    writeFormatFile('at-image-limit.png', 'png', IMAGE_LIMIT)
    writeFormatFile('at-threshold.glb', 'glb', MULTIPART_THRESHOLD)
    writeFormatFile('over-threshold.glb', 'glb', MULTIPART_THRESHOLD + 1)
    writeFormatFile('at-model-limit.glb', 'glb', MODEL_LIMIT)

    const cases: Array<[string, string, 'multipart' | 'presign']> = [
      ['at-image-limit.png', 'png', 'multipart'],
      ['at-threshold.glb', 'glb', 'multipart'],
      ['over-threshold.glb', 'glb', 'presign'],
      ['at-model-limit.glb', 'glb', 'presign'],
    ]
    for (const [file, format, expectedMode] of cases) {
      const fetchMock = makeUploadFetch()
      const { files } = makeFiles(fetchMock)
      const view = await files.upload({ path: file, workspaceDir: workspace })
      expect(view.mode, file).toBe(expectedMode)
      expect(view.format, file).toBe(format)
      expect(fetchMock, file).toHaveBeenCalledTimes(expectedMode === 'multipart' ? 1 : 2)
    }
  })

  it('accepts explicit presign with canonical format body and explicit format alias', async () => {
    writeFormatFile('explicit.JPG', 'jpeg', 4096)
    const fetchMock = makeUploadFetch()
    const { files } = makeFiles(fetchMock)
    const view = await files.upload(
      { path: 'explicit.JPG', workspaceDir: workspace, format: '.JPG' },
      { mode: 'presign' },
    )
    expect(view).toEqual({
      fileToken: 'file_presign_1',
      kind: 'image',
      format: 'jpeg',
      size: 4096,
      mode: 'presign',
    })
    const presignCall = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(JSON.parse(String(presignCall[1].body))).toEqual({ format: 'jpeg' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const putCall = fetchMock.mock.calls[1] as [string, Record<string, unknown>]
    expect(putCall[1].method).toBe('PUT')
    expect((putCall[1].headers as Record<string, string>).Authorization).toBeUndefined()
  })
})

describe('Tripo files local validation failures (zero HTTP)', () => {
  it('rejects oversize, empty, missing, escaped, unknown and mismatched files with named fields', async () => {
    writeFormatFile('too-big.png', 'png', IMAGE_LIMIT + 1)
    writeFormatFile('too-big.glb', 'glb', MODEL_LIMIT + 1)
    writeSparseFile('empty.png', Buffer.alloc(0))
    writeFormatFile('fake.png', 'jpeg', 4096)
    writeFormatFile('fake.glb', 'obj', 4096)
    writeSparseFile('unknown.gif', 'GIF89a')
    writeFormatFile('photo.jpg', 'jpeg', 4096)
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-files-outside-'))
    const outsideFile = path.join(outsideDir, 'outside.png')
    fs.writeFileSync(outsideFile, HEADERS.png)
    try {
      const fetchMock = makeUploadFetch()
      const { files } = makeFiles(fetchMock)
      const badPathCases: Array<[string, TripoFileInput]> = [
        ['oversize image', { path: 'too-big.png', workspaceDir: workspace }],
        ['oversize model', { path: 'too-big.glb', workspaceDir: workspace }],
        ['empty file', { path: 'empty.png', workspaceDir: workspace }],
        ['missing file', { path: 'missing.png', workspaceDir: workspace }],
        ['unknown extension', { path: 'unknown.gif', workspaceDir: workspace }],
        ['image signature mismatch', { path: 'fake.png', workspaceDir: workspace }],
        ['model signature mismatch', { path: 'fake.glb', workspaceDir: workspace }],
        ['absolute outside workspace', { path: outsideFile, workspaceDir: workspace }],
        [
          'relative parent escape',
          { path: `../${path.basename(outsideDir)}/outside.png`, workspaceDir: workspace },
        ],
      ]
      for (const [label, input] of badPathCases) {
        const error = await rejectError(files.upload(input))
        expect(error.code, label).toBe('tripo_invalid_request')
        expect(error.details, label).toMatchObject({ field: 'path' })
      }
      const formatErrors: Array<[string, TripoFileInput]> = [
        ['declared mismatch', { path: 'photo.jpg', workspaceDir: workspace, format: 'png' }],
        ['declared unknown', { path: 'photo.jpg', workspaceDir: workspace, format: 'gif' }],
        ['declared empty', { path: 'photo.jpg', workspaceDir: workspace, format: '  ' }],
      ]
      for (const [label, input] of formatErrors) {
        const error = await rejectError(files.upload(input))
        expect(error.code, label).toBe('tripo_invalid_request')
        expect(error.details, label).toMatchObject({ field: 'format' })
      }
      const workspaceErrors: Array<[string, TripoFileInput]> = [
        ['missing workspaceDir', { path: 'photo.jpg', workspaceDir: '' }],
        [
          'nonexistent workspaceDir',
          { path: 'photo.jpg', workspaceDir: path.join(workspace, 'missing-dir') },
        ],
        [
          'workspaceDir is a file',
          { path: 'photo.jpg', workspaceDir: path.join(workspace, 'photo.jpg') },
        ],
      ]
      for (const [label, input] of workspaceErrors) {
        const error = await rejectError(files.upload(input))
        expect(error.code, label).toBe('tripo_invalid_request')
        expect(error.details, label).toMatchObject({ field: 'workspaceDir' })
      }
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  })

  it('rejects explicit multipart for presign-only formats and invalid modes with zero HTTP', async () => {
    const presignOnly: Array<[string, keyof typeof HEADERS]> = [
      ['photo.webp', 'webp'],
      ['photo.bmp', 'bmp'],
      ['photo.tiff', 'tiff'],
      ['model.3mf', '3mf'],
      ['model.usdz', 'usdz'],
    ]
    const fetchMock = makeUploadFetch()
    const { files } = makeFiles(fetchMock)
    for (const [file, format] of presignOnly) {
      writeFormatFile(file, format, 4096)
      const error = await rejectError(
        files.upload({ path: file, workspaceDir: workspace }, { mode: 'multipart' }),
      )
      expect(error.code, file).toBe('tripo_invalid_request')
      expect(error.details, file).toMatchObject({ field: 'mode' })
    }
    writeFormatFile('photo.png', 'png', 4096)
    const modeError = await rejectError(
      files.upload(
        { path: 'photo.png', workspaceDir: workspace },
        { mode: 'direct' as unknown as 'auto' },
      ),
    )
    expect(modeError.code).toBe('tripo_invalid_request')
    expect(modeError.details).toMatchObject({ field: 'mode' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('Tripo files presign retry budget and redaction', () => {
  it('re-signs after an expired PUT URL and returns only the successful token', async () => {
    writeFormatFile('large.glb', 'glb', MULTIPART_THRESHOLD + 1)
    let presignCalls = 0
    let putCalls = 0
    const fetchMock = vi.fn(async (url: string, init?: Record<string, unknown>) => {
      if (url === 'https://openapi.tripo3d.ai/v3/files/presign') {
        presignCalls += 1
        return jsonResponse({
          code: 0,
          status: 'success',
          data: {
            presigned_url: `https://storage.example/cycle/${presignCalls}?X-Amz-Signature=secret-${presignCalls}`,
            file_token: `file_cycle_${presignCalls}`,
            expires_in: 1800,
          },
        })
      }
      if (url.startsWith('https://storage.example/cycle/')) {
        putCalls += 1
        if (putCalls === 1) return textResponse('expired', 403)
        expect((init?.headers as Record<string, string>).Authorization).toBeUndefined()
        return textResponse('', 200)
      }
      throw new Error(`unexpected fetch URL: ${url}`)
    })
    const { files, sleep } = makeFiles(fetchMock)
    const view = await files.upload({ path: 'large.glb', workspaceDir: workspace })
    expect(view).toEqual({
      fileToken: 'file_cycle_2',
      kind: 'model',
      format: 'glb',
      size: MULTIPART_THRESHOLD + 1,
      mode: 'presign',
    })
    expect(presignCalls).toBe(2)
    expect(putCalls).toBe(2)
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(sleep).toHaveBeenCalledWith(250, undefined)
    expect(JSON.stringify(view)).not.toContain('storage.example')
    expect(JSON.stringify(view)).not.toContain('secret-')
    expect(JSON.stringify(view)).not.toContain('file_cycle_1')
  })

  it('shares the maxAttempts budget across presign and PUT transient failures', async () => {
    writeFormatFile('large.glb', 'glb', MULTIPART_THRESHOLD + 1)
    let presignCalls = 0
    let putCalls = 0
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://openapi.tripo3d.ai/v3/files/presign') {
        presignCalls += 1
        return jsonResponse({
          code: 0,
          status: 'success',
          data: {
            presigned_url: `https://storage.example/transient/${presignCalls}?X-Amz-Signature=secret-${presignCalls}`,
            file_token: `file_transient_${presignCalls}`,
            expires_in: 1800,
          },
        })
      }
      if (url.startsWith('https://storage.example/transient/')) {
        putCalls += 1
        if (putCalls === 1) throw new Error('connection reset')
        if (putCalls === 2) return textResponse('unavailable', 503)
        return textResponse('', 200)
      }
      throw new Error(`unexpected fetch URL: ${url}`)
    })
    const { files, sleep } = makeFiles(fetchMock)
    const view = await files.upload({ path: 'large.glb', workspaceDir: workspace })
    expect(view).toMatchObject({ fileToken: 'file_transient_3', mode: 'presign' })
    expect(presignCalls).toBe(3)
    expect(putCalls).toBe(3)
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([250, 500])
    expect(JSON.stringify(view)).not.toContain('file_transient_1')
    expect(JSON.stringify(view)).not.toContain('file_transient_2')
    expect(JSON.stringify(view)).not.toContain('storage.example')
  })

  it('stops after 3 attempts including the first when PUT keeps failing and never leaks URLs', async () => {
    writeFormatFile('large.glb', 'glb', MULTIPART_THRESHOLD + 1)
    let presignCalls = 0
    let putCalls = 0
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://openapi.tripo3d.ai/v3/files/presign') {
        presignCalls += 1
        return jsonResponse({
          code: 0,
          status: 'success',
          data: {
            presigned_url: `https://storage.example/fail/${presignCalls}?X-Amz-Signature=secret-${presignCalls}`,
            file_token: `file_fail_${presignCalls}`,
            expires_in: 1800,
          },
        })
      }
      if (url.startsWith('https://storage.example/fail/')) {
        putCalls += 1
        return textResponse('expired', 403)
      }
      throw new Error(`unexpected fetch URL: ${url}`)
    })
    const { files, sleep } = makeFiles(fetchMock)
    const error = await rejectError(files.upload({ path: 'large.glb', workspaceDir: workspace }))
    expect(error.code).toBe('tripo_upstream_unavailable')
    expect(error.retryable).toBe(true)
    expect(error.details).toMatchObject({ attempts: 3, httpStatus: 403 })
    expect(presignCalls).toBe(3)
    expect(putCalls).toBe(3)
    expect(sleep).toHaveBeenCalledTimes(2)
    const serialized = JSON.stringify(error)
    expect(serialized).not.toContain('storage.example')
    expect(serialized).not.toContain('secret-')
    expect(serialized).not.toContain('file_fail_')
  })

  it('counts presign failures against the same budget and retries within it', async () => {
    writeFormatFile('large.glb', 'glb', MULTIPART_THRESHOLD + 1)
    let presignCalls = 0
    let putCalls = 0
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://openapi.tripo3d.ai/v3/files/presign') {
        presignCalls += 1
        if (presignCalls === 1) {
          return jsonResponse({ code: 1008, status: 'error', message: 'busy' }, 503)
        }
        return jsonResponse({
          code: 0,
          status: 'success',
          data: {
            presigned_url: `https://storage.example/retry/${presignCalls}?X-Amz-Signature=secret-${presignCalls}`,
            file_token: `file_retry_${presignCalls}`,
            expires_in: 1800,
          },
        })
      }
      if (url.startsWith('https://storage.example/retry/')) {
        putCalls += 1
        return textResponse('', 200)
      }
      throw new Error(`unexpected fetch URL: ${url}`)
    })
    const { files, sleep } = makeFiles(fetchMock)
    const view = await files.upload({ path: 'large.glb', workspaceDir: workspace })
    expect(view.fileToken).toBe('file_retry_2')
    expect(presignCalls).toBe(2)
    expect(putCalls).toBe(1)
    expect(sleep).toHaveBeenCalledTimes(1)
  })

  it('honors Retry-After above cap on presigned PUT without early resend', async () => {
    writeFormatFile('large.glb', 'glb', MULTIPART_THRESHOLD + 1)
    let presignCalls = 0
    let putCalls = 0
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://openapi.tripo3d.ai/v3/files/presign') {
        presignCalls += 1
        return jsonResponse({
          code: 0,
          status: 'success',
          data: {
            presigned_url: `https://storage.example/capped/${presignCalls}?X-Amz-Signature=secret-${presignCalls}`,
            file_token: `file_capped_${presignCalls}`,
            expires_in: 1800,
          },
        })
      }
      if (url.startsWith('https://storage.example/capped/')) {
        putCalls += 1
        return textResponse('busy', 503, { 'Retry-After': '6' })
      }
      throw new Error(`unexpected fetch URL: ${url}`)
    })
    const { files, sleep } = makeFiles(fetchMock)
    const error = await rejectError(files.upload({ path: 'large.glb', workspaceDir: workspace }))
    expect(error.code).toBe('tripo_upstream_unavailable')
    expect(error.retryable).toBe(true)
    expect(error.details).toMatchObject({ retryAfterMs: 6000, attempts: 1 })
    expect(presignCalls).toBe(1)
    expect(putCalls).toBe(1)
    expect(sleep).not.toHaveBeenCalled()
    expect(JSON.stringify(error)).not.toContain('storage.example')
  })

  it('returns only TripoFileTokenView fields and emits no URL or token logs', async () => {
    writeFormatFile('large.glb', 'glb', MULTIPART_THRESHOLD + 1)
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const fetchMock = makeUploadFetch()
    const { files } = makeFiles(fetchMock)
    const view = await files.upload({ path: 'large.glb', workspaceDir: workspace })
    expect(Object.keys(view).sort()).toEqual(['fileToken', 'format', 'kind', 'mode', 'size'])
    expect(view).toEqual({
      fileToken: 'file_presign_1',
      kind: 'model',
      format: 'glb',
      size: MULTIPART_THRESHOLD + 1,
      mode: 'presign',
    })
    const logs = [
      ...logSpy.mock.calls,
      ...infoSpy.mock.calls,
      ...warnSpy.mock.calls,
      ...errorSpy.mock.calls,
      ...debugSpy.mock.calls,
    ].flat()
    expect(logs.join(' ')).not.toContain('storage.example')
    expect(logs.join(' ')).not.toContain('file_presign_1')
    expect(logs.join(' ')).not.toContain(KEY)
    const serialized = JSON.stringify(view)
    expect(serialized).not.toContain('storage.example')
    expect(serialized).not.toContain('X-Amz-Signature')
    expect(serialized).not.toContain('presigned_url')
  })

  it('retries malformed presign responses only within the budget and returns structured failure', async () => {
    writeFormatFile('large.glb', 'glb', MULTIPART_THRESHOLD + 1)
    let presignCalls = 0
    let putCalls = 0
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://openapi.tripo3d.ai/v3/files/presign') {
        presignCalls += 1
        return jsonResponse({
          code: 0,
          status: 'success',
          data: {
            presigned_url: `https://storage.example/never-put/${presignCalls}?sig=secret-${presignCalls}`,
          },
        })
      }
      if (url.startsWith('https://storage.example/never-put/')) {
        putCalls += 1
        return textResponse('', 200)
      }
      throw new Error(`unexpected fetch URL: ${url}`)
    })
    const { files, sleep } = makeFiles(fetchMock)
    const error = await rejectError(files.upload({ path: 'large.glb', workspaceDir: workspace }))
    expect(error.code).toBe('tripo_upstream_unavailable')
    expect(error.retryable).toBe(true)
    expect(error.details).toMatchObject({ attempts: 3 })
    expect(presignCalls).toBe(3)
    expect(putCalls).toBe(0)
    expect(sleep).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(error)).not.toContain('storage.example')
    expect(JSON.stringify(error)).not.toContain('secret-')
  })
})
