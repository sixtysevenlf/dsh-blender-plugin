import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTripoModule, TripoModuleError } from '../../../../runtime/tripo/index.js'
import type {
  TripoCallContext,
  TripoMaskMessageResult,
  TripoMaskSessionView,
  TripoMaskStreamEvent,
  TripoModule,
  TripoModuleOptions,
  TripoModuleRequestClient,
  TripoModuleTransportFactory,
} from '../../../../runtime/tripo/index.js'
import type {
  TripoCredentialVault,
  TripoStoredCredential,
} from '../../../../runtime/tripo/credential-vault.js'
import type {
  TripoMaskClock,
  TripoMaskStreamHandle,
} from '../../../../runtime/tripo/mask-sessions.js'
import { TripoSseParser, parseTripoSseText } from '../../../../runtime/tripo/mask-sse.js'
import { createTripoTaskStore } from '../../../../runtime/tripo/store.js'
import type { TripoTaskStore } from '../../../../runtime/tripo/store.js'
import type { TripoRequestOptions } from '../../../../runtime/tripo/transport.js'

const KEY = 'tsk_live_mask_test_secret_123456'
const SESSION_ID = '123e4567-e89b-42d3-a456-426614174000'
const OTHER_SESSION_ID = '987e6543-e21b-42d3-a456-426614174000'
const SIGNATURE_SECRET = 'mask-signed-secret-value'
const MASK_URL = `https://cdn.example.com/mask_3b8d.png?X-Amz-Signature=${SIGNATURE_SECRET}`
const MASK_URL_2 = `https://cdn.example.com/mask_9a42.png?X-Amz-Signature=${SIGNATURE_SECRET}-2`

interface RecordedCall {
  credential: { region: 'ov'; apiKey: string }
  options: TripoRequestOptions
}

type JsonHandler = (options: TripoRequestOptions) => unknown | Promise<unknown>
type StreamHandler = (
  options: TripoRequestOptions,
) => Promise<TripoMaskStreamHandle> | TripoMaskStreamHandle

function sha256(content: Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex')
}

function createFakeVault(): TripoCredentialVault {
  let stored: TripoStoredCredential | null = null
  return {
    async available() {
      return true
    },
    async load() {
      return stored ? { ...stored } : null
    },
    async save(credential) {
      stored = {
        version: 1,
        id: credential.id,
        region: credential.region,
        apiKey: credential.apiKey,
        ...(credential.label !== undefined ? { label: credential.label } : {}),
      }
      return { ...stored }
    },
    async delete() {
      if (!stored) return false
      stored = null
      return true
    },
  }
}

class FakeClock implements TripoMaskClock {
  private current = 0
  private nextId = 1
  private readonly timers = new Map<number, { due: number; handler: () => void }>()

  now(): number {
    return this.current
  }

  setTimeout(handler: () => void, timeoutMs: number): unknown {
    const id = this.nextId
    this.nextId += 1
    this.timers.set(id, { due: this.current + timeoutMs, handler })
    return id
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number)
  }

  pendingCount(): number {
    return this.timers.size
  }

  advanceNext(): void {
    let best: [number, { due: number; handler: () => void }] | null = null
    for (const entry of this.timers.entries()) {
      if (!best || entry[1].due < best[1].due) best = entry
    }
    if (!best) throw new Error('no timer to advance')
    this.timers.delete(best[0])
    this.current = best[1].due
    best[1].handler()
  }
}

function baseSessionData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: SESSION_ID,
    status: 'ready',
    turn_count: 0,
    max_turns: 20,
    max_masks: 8,
    final_mask_version: null,
    expires_at: '2026-12-24T01:00:00.000Z',
    created_at: '2026-12-24T00:40:00.000Z',
    masks: [],
    messages: [],
    ...overrides,
  }
}

function envelope(data: Record<string, unknown>): Record<string, unknown> {
  return { code: 0, status: 'success', data }
}

function sessionWithHistoryData(): Record<string, unknown> {
  return baseSessionData({
    status: 'awaiting_confirm',
    turn_count: 2,
    masks: [
      {
        version: 1,
        mask_url: MASK_URL,
        prompt: 'head, body',
        created_at: '2026-12-24T00:41:00.000Z',
      },
      {
        version: 2,
        mask_url: MASK_URL_2,
        prompt: 'head, body, left arm',
        created_at: '2026-12-24T00:42:00.000Z',
      },
    ],
    messages: [
      {
        role: 'user',
        content: 'split parts',
        created_at: '2026-12-24T00:40:30.000Z',
      },
      {
        role: 'assistant',
        content: 'ready',
        created_at: '2026-12-24T00:41:00.000Z',
      },
    ],
  })
}

function responseFor(content: Buffer, status = 200): Response {
  return new Response(new Uint8Array(content), { status })
}

function listFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFilesRecursive(full))
    else out.push(full)
  }
  return out.sort()
}

function listDirectories(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
}

interface Harness {
  module: TripoModule
  root: string
  workspace: string
  home: string
  store: TripoTaskStore
  clock: FakeClock
  calls: RecordedCall[]
  streamCalls: RecordedCall[]
  presignCalls: Array<{ format: string; body: unknown }>
  fetchCalls: string[]
  filesCalls: Array<{ path: string; workspaceDir: string }>
  client: TripoModuleRequestClient & {
    uploadPresigned(opts: { format: string; body: unknown }): Promise<{ fileToken: string }>
  }
  setJsonHandler(handler: JsonHandler): void
  setStreamHandler(handler: StreamHandler): void
  jsonHandler: (options: TripoRequestOptions) => unknown | Promise<unknown>
}

interface HarnessOptions {
  root: string
  workspace: string
  home: string
  jsonHandler?: JsonHandler
  streamHandler?: StreamHandler
  maskSessionTimeoutMs?: number
  maskRequestTimeoutMs?: number
  uploadPresigned?: (format: string) => Promise<{ fileToken: string }>
  maskBytes?: Buffer | ((url: string) => Buffer)
  maskResponse?: (url: string, bytes: Buffer) => Response | Promise<Response>
}

function createHarness(options: HarnessOptions): Harness {
  const calls: RecordedCall[] = []
  const streamCalls: RecordedCall[] = []
  const presignCalls: Array<{ format: string; body: unknown }> = []
  const fetchCalls: string[] = []
  const filesCalls: Array<{ path: string; workspaceDir: string }> = []
  const clock = new FakeClock()
  const store = createTripoTaskStore(options.home)
  let jsonHandler: JsonHandler = options.jsonHandler ?? (() => envelope(baseSessionData()))
  let streamHandler: StreamHandler | undefined = options.streamHandler

  const client = {
    async requestJson<T = unknown>(requestOptions: TripoRequestOptions): Promise<T> {
      calls.push({
        credential: { region: 'ov', apiKey: KEY },
        options: requestOptions,
      })
      if (requestOptions.path === '/files' && requestOptions.method === 'POST') {
        const form = requestOptions.body
        if (!(form instanceof FormData)) {
          throw new Error('multipart /files must use FormData')
        }
        const file = form.get('file')
        if (file && typeof file === 'object' && 'name' in file) {
          filesCalls.push({
            path: String((file as File).name),
            workspaceDir: options.workspace,
          })
        }
        return { file_token: 'file_multipart_png123' } as T
      }
      const result = await jsonHandler(requestOptions)
      return result as T
    },
    requestStream: async (requestOptions: TripoRequestOptions): Promise<TripoMaskStreamHandle> => {
      streamCalls.push({
        credential: { region: 'ov', apiKey: KEY },
        options: requestOptions,
      })
      if (!streamHandler) {
        throw new Error('unexpected requestStream call')
      }
      return streamHandler(requestOptions)
    },
    uploadPresigned: async (uploadOptions: {
      format: string
      body: unknown
    }): Promise<{ fileToken: string }> => {
      presignCalls.push({ format: uploadOptions.format, body: uploadOptions.body })
      if (options.uploadPresigned) return options.uploadPresigned(uploadOptions.format)
      return { fileToken: `file_presign_${uploadOptions.format}123` }
    },
  }
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    fetchCalls.push(url)
    if (!url.startsWith('https://cdn.example.com/mask_')) {
      throw new Error('unexpected mask fetch URL')
    }
    const selected = options.maskBytes
    const bytes =
      typeof selected === 'function'
        ? selected(url)
        : (selected ?? Buffer.from(`mask-bytes-${url.split('?')[0]}`))
    return options.maskResponse ? options.maskResponse(url, bytes) : responseFor(bytes)
  }) as typeof fetch
  const factory = vi.fn(
    (credential: { region: 'ov'; apiKey: string }): TripoModuleRequestClient => {
      expect(credential.apiKey).toBe(KEY)
      return client
    },
  )
  const moduleOptions: TripoModuleOptions = {
    home: options.home,
    env: { TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' },
    vault: createFakeVault(),
    store,
    transportFactory: factory as unknown as TripoModuleTransportFactory,
    clock,
    maskFetch: fetchImpl,
    ...(options.maskSessionTimeoutMs !== undefined
      ? { maskSessionTimeoutMs: options.maskSessionTimeoutMs }
      : {}),
    ...(options.maskRequestTimeoutMs !== undefined
      ? { maskRequestTimeoutMs: options.maskRequestTimeoutMs }
      : {}),
  }
  const module = createTripoModule(moduleOptions)
  return {
    module,
    root: options.root,
    workspace: options.workspace,
    home: options.home,
    store,
    clock,
    calls,
    streamCalls,
    presignCalls,
    fetchCalls,
    filesCalls,
    client,
    setJsonHandler(handler: JsonHandler) {
      jsonHandler = handler
    },
    setStreamHandler(handler: StreamHandler) {
      streamHandler = handler
    },
    get jsonHandler() {
      return jsonHandler
    },
    set jsonHandler(handler: JsonHandler) {
      jsonHandler = handler
    },
  }
}

function makeChunkedStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
}

function streamHandle(chunks: Uint8Array[], close = vi.fn()): TripoMaskStreamHandle {
  return {
    response: {
      ok: true,
      status: 200,
      body: makeChunkedStream(chunks),
    },
    close,
  }
}

function encodeChunks(text: string, pattern: number[]): Uint8Array[] {
  const bytes = new TextEncoder().encode(text)
  const chunks: Uint8Array[] = []
  let offset = 0
  let patternIndex = 0
  while (offset < bytes.length) {
    const size = Math.max(1, pattern[patternIndex % pattern.length])
    chunks.push(bytes.slice(offset, offset + size))
    offset += size
    patternIndex += 1
  }
  return chunks
}

let root: string
let workspace: string
let home: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-mask-'))
  workspace = path.join(root, 'workspace')
  home = path.join(root, 'profile-home')
  fs.mkdirSync(workspace)
  fs.mkdirSync(home)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

function context(signal?: AbortSignal): TripoCallContext {
  return {
    workspaceDir: workspace,
    ...(signal ? { signal } : {}),
  }
}

describe('Tripo SSE incremental parser', () => {
  it('handles arbitrary chunks, CRLF, comments, multiline data, ordering and trailing flush', () => {
    const text =
      ': ping\r\n\r\n' +
      'event: progress\r\ndata: {"progress":10}\r\n\r\n' +
      'event: progress\r\ndata: line1\r\ndata: line2\r\n\r\n' +
      'event: mask\r\ndata: {"type":"mask",\r\ndata: "assistant_reply":"ok","mask_version":1,"mask_url":"https://cdn.example.com/mask.png"}\r\n\r\n' +
      'event: reply\ndata: {"type":"reply","assistant_reply":"tail"}'
    const allChars = encodeChunks(text, [1])
    const events: Array<{ event: string; data: string }> = []
    const parser = new TripoSseParser((event) => events.push(event))
    for (const chunk of allChars) parser.push(chunk)
    parser.end()
    expect(events.map((entry) => entry.event)).toEqual(['progress', 'progress', 'mask', 'reply'])
    expect(events[0].data).toBe('{"progress":10}')
    expect(events[1].data).toBe('line1\nline2')
    expect(events[2].data).toContain('"mask_version":1')
    expect(events[3].data).toBe('{"type":"reply","assistant_reply":"tail"}')
    expect(parseTripoSseText(text)).toEqual(events)
    // UTF-8 split across chunks and CRLF split across chunks on 2-byte boundaries.
    const utf8Events = parseTripoSseText(
      'event: reply\r\ndata: {"type":"reply","assistant_reply":"中文回复"}\r\n\r\n',
    )
    expect(utf8Events).toHaveLength(1)
    expect(JSON.parse(utf8Events[0].data).assistant_reply).toBe('中文回复')
  })
})

describe('Tripo maskSessions.open and local image upload matrix', () => {
  it('opens with URL/file_token, normalizes every session field, and only POSTs sessions', async () => {
    const seenBodies: unknown[] = []
    const h = createHarness({
      root,
      workspace,
      home,
      jsonHandler(options) {
        if (options.path === '/mesh/segment-mask/sessions' && options.method === 'POST') {
          seenBodies.push(options.body)
          return envelope(
            baseSessionData({
              status: 'awaiting_confirm',
              turn_count: 2,
              max_turns: 20,
              max_masks: 8,
              final_mask_version: null,
              masks: [
                {
                  version: 1,
                  mask_url: MASK_URL,
                  prompt: 'head, body',
                  created_at: '2026-12-24T00:41:00.000Z',
                },
              ],
              messages: [
                {
                  role: 'user',
                  content: 'split',
                  created_at: '2026-12-24T00:40:30.000Z',
                },
                {
                  role: 'assistant',
                  content: 'analysis',
                  created_at: '2026-12-24T00:41:00.000Z',
                },
              ],
              extra_unknown: 'ignored',
            }),
          )
        }
        throw new Error(`unexpected path ${options.method} ${options.path}`)
      },
    })
    const view = await h.module.maskSessions.open(
      { image: { kind: 'url', value: 'https://cdn.example.com/input.png' } },
      context(),
    )
    expect(view).toEqual<TripoMaskSessionView>({
      sessionId: SESSION_ID,
      status: 'awaiting_confirm',
      turnCount: 2,
      maxTurns: 20,
      maxMasks: 8,
      finalMaskVersion: null,
      expiresAt: '2026-12-24T01:00:00.000Z',
      createdAt: '2026-12-24T00:40:00.000Z',
      masks: [
        {
          version: 1,
          maskUrl: MASK_URL,
          prompt: 'head, body',
          createdAt: '2026-12-24T00:41:00.000Z',
        },
      ],
      messages: [
        { role: 'user', content: 'split', createdAt: '2026-12-24T00:40:30.000Z' },
        { role: 'assistant', content: 'analysis', createdAt: '2026-12-24T00:41:00.000Z' },
      ],
    })
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0].options).toMatchObject({
      method: 'POST',
      path: '/mesh/segment-mask/sessions',
      safetyClass: 'billable-submit',
      body: { image: 'https://cdn.example.com/input.png', auto_analyze: true },
    })
    expect(seenBodies).toHaveLength(1)
    expect(h.fetchCalls).toEqual([])
    expect((await h.store.list()).records).toEqual([])

    const h2 = createHarness({
      root,
      workspace,
      home,
      jsonHandler: () => envelope(baseSessionData()),
    })
    const viewToken = await h2.module.maskSessions.open(
      { image: { kind: 'file_token', value: 'file_uploaded123' }, autoAnalyze: false },
      context(),
    )
    expect(viewToken.sessionId).toBe(SESSION_ID)
    expect(h2.calls[0].options.body).toEqual({
      image: 'file_uploaded123',
      auto_analyze: false,
    })
  })

  it('uploads local WebP/BMP/TIFF images via presign and small PNG via multipart per the upload format matrix', async () => {
    const signatures: Record<string, Buffer> = {
      'input.webp': Buffer.concat([
        Buffer.from('RIFF'),
        Buffer.from([0, 0, 0, 0]),
        Buffer.from('WEBP'),
        Buffer.alloc(2 * 1024 * 1024, 1),
      ]),
      'input.bmp': Buffer.concat([Buffer.from('BM'), Buffer.alloc(2 * 1024 * 1024, 2)]),
      'input.tiff': Buffer.concat([
        Buffer.from([0x49, 0x49, 0x2a, 0x00]),
        Buffer.alloc(2 * 1024 * 1024, 3),
      ]),
      'input.png': Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.alloc(128, 4),
      ]),
    }
    for (const [name, content] of Object.entries(signatures)) {
      fs.writeFileSync(path.join(workspace, name), content)
    }
    const sessionBodies: unknown[] = []
    const h = createHarness({
      root,
      workspace,
      home,
      jsonHandler(options) {
        if (options.path === '/mesh/segment-mask/sessions' && options.method === 'POST') {
          sessionBodies.push(options.body)
          return envelope(baseSessionData())
        }
        throw new Error(`unexpected json path ${options.path}`)
      },
    })
    const expected: Array<[string, string]> = [
      ['input.webp', 'webp'],
      ['input.bmp', 'bmp'],
      ['input.tiff', 'tiff'],
      ['input.png', 'multipart-png'],
    ]
    for (const [name, mode] of expected) {
      const view = await h.module.maskSessions.open(
        { image: { kind: 'file', path: name } },
        context(),
      )
      expect(view.sessionId).toBe(SESSION_ID)
      if (mode === 'multipart-png') {
        expect(h.filesCalls.map((entry) => entry.path)).toEqual(['input.png'])
      }
    }
    expect(h.presignCalls.map((entry) => entry.format)).toEqual(['webp', 'bmp', 'tiff'])
    expect(h.presignCalls).toHaveLength(3)
    expect(h.filesCalls).toHaveLength(1)
    expect(sessionBodies).toEqual([
      { image: 'file_presign_webp123', auto_analyze: true },
      { image: 'file_presign_bmp123', auto_analyze: true },
      { image: 'file_presign_tiff123', auto_analyze: true },
      { image: 'file_multipart_png123', auto_analyze: true },
    ])
    // One extra /files multipart POST and four sessions POSTs; no presign JSON calls.
    expect(
      h.calls.filter((call) => call.options.path === '/mesh/segment-mask/sessions'),
    ).toHaveLength(4)
    expect(h.calls.filter((call) => call.options.path === '/files')).toHaveLength(1)
    expect(h.calls.every((call) => call.options.safetyClass !== 'safe-read')).toBe(true)
  })

  it('rejects invalid open input locally with zero HTTP calls', async () => {
    const h = createHarness({ root, workspace, home })
    const cases: Array<{ image: unknown; autoAnalyze?: unknown }> = [
      { image: { kind: 'text', value: 'x' } },
      { image: { kind: 'task_id', value: SESSION_ID } },
      { image: { kind: 'url', value: 'http://127.0.0.1/private.png' } },
      { image: { kind: 'file_token', value: 'bad-token' } },
      { image: { kind: 'url', value: 'https://cdn.example.com/a.png' }, autoAnalyze: 'yes' },
      { image: { kind: 'file', path: '../escape.png' } },
    ]
    for (const input of cases) {
      await expect(h.module.maskSessions.open(input as never, context())).rejects.toMatchObject({
        code: 'tripo_invalid_request',
      })
    }
    expect(h.calls).toEqual([])
    expect(h.presignCalls).toEqual([])
  })
})

describe('Tripo maskSessions non-streaming branches and final-mask publication', () => {
  it('matches reply/mask/mask_failed branches without creating any files or task records', async () => {
    const h = createHarness({ root, workspace, home })
    const cases: Array<[Record<string, unknown>, TripoMaskMessageResult]> = [
      [
        { type: 'reply', assistant_reply: 'make a mask' },
        { type: 'reply', assistantReply: 'make a mask' },
      ],
      [
        {
          type: 'mask',
          assistant_reply: 'drawn',
          mask_version: 1,
          mask_url: MASK_URL,
        },
        {
          type: 'mask',
          assistantReply: 'drawn',
          maskVersion: 1,
          maskUrl: MASK_URL,
        },
      ],
      [
        { type: 'mask_failed', assistant_reply: 'try again' },
        { type: 'mask_failed', assistantReply: 'try again' },
      ],
    ]
    for (const [response, expected] of cases) {
      h.setJsonHandler((options) => {
        if (options.method === 'POST' && options.path.endsWith('/messages')) {
          return envelope(response)
        }
        throw new Error(`unexpected ${options.method} ${options.path}`)
      })
      const result = await h.module.maskSessions.send(
        SESSION_ID,
        { content: 'split parts' },
        context(),
      )
      expect(result).toEqual(expected)
      expect(h.calls.at(-1)?.options).toMatchObject({
        method: 'POST',
        path: `/mesh/segment-mask/sessions/${SESSION_ID}/messages`,
        body: { content: 'split parts', stream: false },
        safetyClass: 'billable-submit',
      })
      expect(h.fetchCalls).toEqual([])
      expect(listFilesRecursive(workspace)).toEqual([])
      expect(listFilesRecursive(home)).toEqual([])
    }
    expect(h.calls).toHaveLength(3)
    expect((await h.store.list()).records).toEqual([])
  })

  it('publishes limit_reached success final mask atomically and keeps cancellation fileless', async () => {
    const maskBytes = Buffer.from('final-limit-mask-png-bytes')
    const h = createHarness({
      root,
      workspace,
      home,
      maskBytes,
      jsonHandler(options) {
        if (options.path.endsWith('/messages')) {
          const body = options.body as { content?: string }
          if (body.content === 'trigger limit success') {
            return envelope({
              type: 'limit_reached',
              limit_reason: 'max_masks',
              assistant_reply: 'limit reached, kept latest',
              task_status: 'success',
              mask_version: 8,
              mask_url: MASK_URL,
              masks: 8,
              llm_turns: 10,
              charged_credits: 160,
            })
          }
          return envelope({
            type: 'limit_reached',
            limit_reason: 'max_turns',
            assistant_reply: 'cancelled at limit',
            task_status: 'cancelled',
            mask_version: null,
            masks: 0,
            llm_turns: 20,
            charged_credits: 80,
          })
        }
        throw new Error(`unexpected ${options.path}`)
      },
    })
    const result = await h.module.maskSessions.send(
      SESSION_ID,
      { content: 'trigger limit success' },
      context(),
    )
    expect(result).toMatchObject({
      type: 'limit_reached',
      limitReason: 'max_masks',
      taskStatus: 'success',
      assistantReply: 'limit reached, kept latest',
      maskVersion: 8,
      maskUrl: MASK_URL,
      masks: 8,
      llmTurns: 10,
      chargedCredits: 160,
    })
    expect(result.type === 'limit_reached' && result.artifact).toMatchObject({
      role: 'mask',
      bytes: maskBytes.length,
      sha256: sha256(maskBytes),
    })
    const artifactPath = result.type === 'limit_reached' ? result.artifact?.path : undefined
    expect(artifactPath).toBeTruthy()
    expect(path.resolve(artifactPath!).startsWith(path.resolve(workspace) + path.sep)).toBe(true)
    expect(fs.readFileSync(artifactPath!)).toEqual(maskBytes)
    expect(h.fetchCalls).toHaveLength(1)
    expect(h.fetchCalls[0]).toBe(MASK_URL)
    expect(listDirectories(workspace)).toEqual([
      fs.readdirSync(workspace).find((name) => name.startsWith('tripo-mask-'))!,
    ])
    expect(listDirectories(workspace).some((name) => name === '.tripo-staging')).toBe(false)
    expect(listFilesRecursive(home)).toEqual([])
    expect((await h.store.list()).records).toEqual([])

    // Session is closed after limit_reached; no further POST is attempted.
    const callsBefore = h.calls.length
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'after limit' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_invalid_request' })
    expect(h.calls).toHaveLength(callsBefore)

    // Cancellation at limit does not create files or artifacts.
    const workspaceBefore = listFilesRecursive(workspace)
    const cancelled = await h.module.maskSessions.send(
      OTHER_SESSION_ID,
      { content: 'trigger limit cancelled' },
      context(),
    )
    expect(cancelled).toMatchObject({
      type: 'limit_reached',
      limitReason: 'max_turns',
      taskStatus: 'cancelled',
      maskVersion: null,
      masks: 0,
      llmTurns: 20,
      chargedCredits: 80,
    })
    expect(cancelled.type === 'limit_reached' && cancelled.artifact).toBeUndefined()
    expect(listFilesRecursive(workspace)).toEqual(workspaceBefore)
    expect(h.fetchCalls).toHaveLength(1)
    // Cancelled limit_reached has no pending local delivery: closed calls stay local rejects.
    await expect(
      h.module.maskSessions.finish(OTHER_SESSION_ID, undefined, context()),
    ).rejects.toMatchObject({ code: 'tripo_invalid_request', retryable: false })
    await expect(
      h.module.maskSessions.send(OTHER_SESSION_ID, { content: 'closed cancelled' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_invalid_request', retryable: false })
    expect(h.fetchCalls).toHaveLength(1)
    expect(h.calls).toHaveLength(2)
  })
})

describe('Tripo maskSessions streaming SSE and failure semantics', () => {
  it('normalizes chunked CRLF multiline ping stream events in order and returns the same terminal variant', async () => {
    const sseText =
      ': ping\r\n\r\n' +
      'event: progress\r\ndata: {"progress":10}\r\n\r\n' +
      'event: progress\r\n' +
      'data: {"assistant_reply":\r\n' +
      'data: "分析中…"}\r\n\r\n' +
      'event: mask\r\n' +
      'data: {"assistant_reply":"完成",\r\n' +
      'data: "mask_version":3,"mask_url":"' +
      MASK_URL +
      '"}\r\n\r\n'
    const close = vi.fn()
    const h = createHarness({
      root,
      workspace,
      home,
      streamHandler() {
        return streamHandle(encodeChunks(sseText, [1, 2, 7, 13]), close)
      },
    })
    const events: TripoMaskStreamEvent[] = []
    const result = await h.module.maskSessions.send(
      SESSION_ID,
      { content: 'draw mask', stream: true },
      { ...context(), onEvent: (event) => events.push(event) },
    )
    expect(result).toEqual({
      type: 'mask',
      assistantReply: '完成',
      maskVersion: 3,
      maskUrl: MASK_URL,
    })
    expect(events).toEqual([
      { type: 'progress' },
      { type: 'progress', assistantReply: '分析中…' },
      { type: 'mask', assistantReply: '完成', maskVersion: 3, maskUrl: MASK_URL },
    ])
    expect(events.at(-1)).toEqual(result)
    expect(h.streamCalls).toHaveLength(1)
    expect(h.streamCalls[0].options).toMatchObject({
      method: 'POST',
      path: `/mesh/segment-mask/sessions/${SESSION_ID}/messages`,
      body: { content: 'draw mask', stream: true },
      safetyClass: 'billable-submit',
      timeoutMs: 300000,
    })
    expect(h.calls).toEqual([])
    expect(close).toHaveBeenCalled()
    expect(listFilesRecursive(workspace)).toEqual([])
    expect((await h.store.list()).records).toEqual([])
  })

  it('publishes streaming limit_reached success final mask and returns the same terminal event', async () => {
    const maskBytes = Buffer.from('stream-final-mask-bytes')
    const sseText =
      'event: progress\ndata: {"assistant_reply":"working"}\n\n' +
      'event: limit_reached\n' +
      'data: {"type":"limit_reached","limit_reason":"max_masks","task_status":"success",' +
      '"mask_version":2,"mask_url":"' +
      MASK_URL_2 +
      '","masks":8,"llm_turns":12,"charged_credits":168,"assistant_reply":"limit"}\n\n'
    const h = createHarness({
      root,
      workspace,
      home,
      maskBytes,
      streamHandler() {
        return streamHandle(encodeChunks(sseText, [5, 3, 17]))
      },
    })
    const events: TripoMaskStreamEvent[] = []
    const result = await h.module.maskSessions.send(
      SESSION_ID,
      { content: 'limit stream', stream: true },
      { ...context(), onEvent: (event) => events.push(event) },
    )
    expect(result).toMatchObject({
      type: 'limit_reached',
      limitReason: 'max_masks',
      taskStatus: 'success',
      maskVersion: 2,
      maskUrl: MASK_URL_2,
      masks: 8,
      llmTurns: 12,
      chargedCredits: 168,
    })
    expect(result.type === 'limit_reached' && result.artifact).toBeTruthy()
    expect(events).toHaveLength(2)
    expect(events[0]).toEqual({ type: 'progress', assistantReply: 'working' })
    expect(events[1]).toEqual(result)
    const artifactPath = result.type === 'limit_reached' ? result.artifact?.path : undefined
    expect(artifactPath).toBeTruthy()
    const bytes = fs.readFileSync(artifactPath!)
    expect(bytes.length).toBe(maskBytes.length)
    expect(sha256(bytes)).toBe(result.type === 'limit_reached' ? result.artifact?.sha256 : '')
    expect(h.fetchCalls).toEqual([MASK_URL_2])
    expect(listFilesRecursive(home)).toEqual([])
  })

  it('maps timeout and abort to tripo_session_uncertain without retry; get clears uncertainty', async () => {
    // Default non-stream send timeout is 300000ms via injected fake clock.
    const response = envelope({ type: 'reply', assistant_reply: 'ok' })
    let pendingFirst: (() => void) | undefined
    let hang = true
    let getCalls = 0
    const h = createHarness({
      root,
      workspace,
      home,
      jsonHandler(options) {
        if (options.path.endsWith('/messages')) {
          if (options.method === 'POST' && hang) {
            return new Promise((resolve) => {
              pendingFirst = () => resolve(response)
            })
          }
          return response
        }
        if (options.method === 'GET') {
          getCalls += 1
          return envelope(getCalls === 1 ? baseSessionData() : sessionWithHistoryData())
        }
        throw new Error('unexpected')
      },
    })
    // Confirmed baseline before the timed-out send; later GET shows real progress.
    const baseline = await h.module.maskSessions.get(SESSION_ID)
    expect(baseline.turnCount).toBe(0)
    expect(h.calls).toHaveLength(1)
    const first = h.module.maskSessions.send(SESSION_ID, { content: 'hanging send' }, context())
    await new Promise((resolve) => setImmediate(resolve))
    expect(h.calls).toHaveLength(2)
    expect(h.calls[1].options.timeoutMs).toBe(300000)
    expect(h.clock.pendingCount()).toBeGreaterThan(0)
    h.clock.advanceNext()
    await expect(first).rejects.toMatchObject({
      code: 'tripo_session_uncertain',
      retryable: false,
    })
    expect(h.calls).toHaveLength(2)
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'blocked' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_uncertain' })
    expect(h.calls).toHaveLength(2)
    // A GET showing real previous-turn progress clears uncertainty.
    const view = await h.module.maskSessions.get(SESSION_ID)
    expect(view.sessionId).toBe(SESSION_ID)
    expect(h.calls).toHaveLength(3)
    expect(h.calls[2].options).toMatchObject({
      method: 'GET',
      path: `/mesh/segment-mask/sessions/${SESSION_ID}`,
      safetyClass: 'safe-read',
    })
    hang = false
    const second = await h.module.maskSessions.send(SESSION_ID, { content: 'after get' }, context())
    expect(second).toEqual({ type: 'reply', assistantReply: 'ok' })
    expect(h.calls).toHaveLength(4)
    expect(pendingFirst).toBeTypeOf('function')

    // Streaming uses configured timeout and abort; no automatic resend.
    const h2 = createHarness({
      root,
      workspace,
      home,
      maskSessionTimeoutMs: 1234,
      jsonHandler: (_options) => envelope(sessionWithHistoryData()),
      streamHandler() {
        const never = new ReadableStream<Uint8Array>({
          start() {
            // never enqueues/closes
          },
        })
        return {
          response: { ok: true, status: 200, body: never },
          close: vi.fn(),
        }
      },
    })
    const controller = new AbortController()
    const streamPromise = h2.module.maskSessions.send(
      SESSION_ID,
      { content: 'abort me', stream: true },
      { ...context(controller.signal), onEvent: () => {} },
    )
    await new Promise((resolve) => setImmediate(resolve))
    expect(h2.streamCalls).toHaveLength(1)
    expect(h2.streamCalls[0].options.timeoutMs).toBe(1234)
    controller.abort()
    await expect(streamPromise).rejects.toMatchObject({
      code: 'tripo_session_uncertain',
      retryable: false,
    })
    expect(h2.streamCalls).toHaveLength(1)
    await expect(
      h2.module.maskSessions.send(SESSION_ID, { content: 'again' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_uncertain' })
    expect(h2.streamCalls).toHaveLength(1)
    expect(h2.calls).toEqual([])
    await h2.module.maskSessions.get(SESSION_ID)
    expect(h2.calls).toHaveLength(1)

    // Stream timeout via fake clock (custom timeout already observed above).
    const h3 = createHarness({
      root,
      workspace,
      home,
      maskSessionTimeoutMs: 1000,
      jsonHandler: (_options) => envelope(sessionWithHistoryData()),
      streamHandler() {
        return {
          response: {
            ok: true,
            status: 200,
            body: new ReadableStream<Uint8Array>({
              start() {
                // never enqueues/closes
              },
            }),
          },
          close: vi.fn(),
        }
      },
    })
    const timed = h3.module.maskSessions.send(
      SESSION_ID,
      { content: 'timeout stream', stream: true },
      context(),
    )
    await new Promise((resolve) => setImmediate(resolve))
    expect(h3.streamCalls[0].options.timeoutMs).toBe(1000)
    h3.clock.advanceNext()
    await expect(timed).rejects.toMatchObject({
      code: 'tripo_session_uncertain',
      retryable: false,
    })
    expect(h3.streamCalls).toHaveLength(1)
  })

  it('maps HTTP 5xx and interrupted streams to tripo_session_uncertain with one request', async () => {
    const h = createHarness({
      root,
      workspace,
      home,
      jsonHandler(options) {
        if (options.path.endsWith('/messages')) {
          throw new TripoModuleError({
            code: 'tripo_submission_uncertain',
            message: 'upstream 500',
            retryable: false,
          })
        }
        if (options.method === 'GET') return envelope(sessionWithHistoryData())
        throw new Error('unexpected')
      },
    })
    const postCallsBefore = () =>
      h.calls.filter((call) => call.options.path.endsWith('/messages')).length
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'five hundred' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_uncertain', retryable: false })
    expect(postCallsBefore()).toBe(1)
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'blocked' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_uncertain' })
    expect(postCallsBefore()).toBe(1)
    await h.module.maskSessions.get(SESSION_ID)
    expect(postCallsBefore()).toBe(1)

    // Stream HTTP 500 via requestStream handle
    const h2 = createHarness({
      root,
      workspace,
      home,
      streamHandler() {
        return {
          response: {
            ok: false,
            status: 500,
            text: async () => '{"code":1000,"message":"server error"}',
          },
          close: vi.fn(),
        }
      },
    })
    await expect(
      h2.module.maskSessions.send(SESSION_ID, { content: 'stream 500', stream: true }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_uncertain', retryable: false })
    expect(h2.streamCalls).toHaveLength(1)

    // Stream ends after progress without terminal event -> uncertain.
    const h3 = createHarness({
      root,
      workspace,
      home,
      streamHandler() {
        return streamHandle(
          encodeChunks('event: progress\ndata: {"assistant_reply":"partial"}\n\n', [4]),
        )
      },
    })
    await expect(
      h3.module.maskSessions.send(SESSION_ID, { content: 'interrupted', stream: true }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_uncertain', retryable: false })
    expect(h3.streamCalls).toHaveLength(1)
  })

  it('serializes same-session sends and maps upstream previous message running to tripo_session_busy', async () => {
    let releaseFirst: (() => void) | undefined
    let firstStarted = false
    const h = createHarness({
      root,
      workspace,
      home,
      jsonHandler(options) {
        if (options.path.endsWith('/messages')) {
          if (!firstStarted) {
            firstStarted = true
            return new Promise((resolve) => {
              releaseFirst = () => resolve(envelope({ type: 'reply', assistant_reply: 'first' }))
            })
          }
          return envelope({ type: 'reply', assistant_reply: 'second' })
        }
        throw new Error('unexpected')
      },
    })
    const first = h.module.maskSessions.send(SESSION_ID, { content: 'first' }, context())
    await new Promise((resolve) => setImmediate(resolve))
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'parallel' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_busy', retryable: true })
    expect(h.calls).toHaveLength(1)
    releaseFirst?.()
    await expect(first).resolves.toEqual({ type: 'reply', assistantReply: 'first' })
    const second = await h.module.maskSessions.send(SESSION_ID, { content: 'second' }, context())
    expect(second).toEqual({ type: 'reply', assistantReply: 'second' })
    expect(h.calls).toHaveLength(2)

    const h2 = createHarness({
      root,
      workspace,
      home,
      jsonHandler(options) {
        if (options.path.endsWith('/messages')) {
          throw new TripoModuleError({
            code: 'tripo_invalid_request',
            message: 'previous message still running',
            retryable: false,
          })
        }
        throw new Error('unexpected')
      },
    })
    await expect(
      h2.module.maskSessions.send(OTHER_SESSION_ID, { content: 'busy upstream' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_busy', retryable: true })
    expect(h2.calls).toHaveLength(1)
    // Upstream busy is a rejection before the model, not an uncertain state.
    h2.setJsonHandler((options) => {
      if (options.path.endsWith('/messages')) {
        return envelope({ type: 'reply', assistant_reply: 'ok now' })
      }
      throw new Error('unexpected')
    })
    await expect(
      h2.module.maskSessions.send(OTHER_SESSION_ID, { content: 'retry explicit' }, context()),
    ).resolves.toEqual({ type: 'reply', assistantReply: 'ok now' })
    expect(h2.calls).toHaveLength(2)
  })
})

describe('Tripo maskSessions get/finish and secret redaction', () => {
  it('get only GETs and normalizes full history fields', async () => {
    const h = createHarness({
      root,
      workspace,
      home,
      jsonHandler(options) {
        if (
          options.method === 'GET' &&
          options.path === `/mesh/segment-mask/sessions/${SESSION_ID}`
        ) {
          return envelope({ ...sessionWithHistoryData(), ignored: true })
        }
        throw new Error(`unexpected ${options.method} ${options.path}`)
      },
    })
    const view = await h.module.maskSessions.get(SESSION_ID)
    expect(view).toEqual({
      sessionId: SESSION_ID,
      status: 'awaiting_confirm',
      turnCount: 2,
      maxTurns: 20,
      maxMasks: 8,
      finalMaskVersion: null,
      expiresAt: '2026-12-24T01:00:00.000Z',
      createdAt: '2026-12-24T00:40:00.000Z',
      masks: [
        {
          version: 1,
          maskUrl: MASK_URL,
          prompt: 'head, body',
          createdAt: '2026-12-24T00:41:00.000Z',
        },
        {
          version: 2,
          maskUrl: MASK_URL_2,
          prompt: 'head, body, left arm',
          createdAt: '2026-12-24T00:42:00.000Z',
        },
      ],
      messages: [
        { role: 'user', content: 'split parts', createdAt: '2026-12-24T00:40:30.000Z' },
        { role: 'assistant', content: 'ready', createdAt: '2026-12-24T00:41:00.000Z' },
      ],
    })
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0].options).toMatchObject({
      method: 'GET',
      path: `/mesh/segment-mask/sessions/${SESSION_ID}`,
      safetyClass: 'safe-read',
      timeoutMs: 30000,
    })
  })

  it('finish success selects version, downloads/publishes mask, and cancel variants create no files or mask_version validation has zero HTTP', async () => {
    const maskBytes = Buffer.from('finish-selected-mask-png')
    const bodies: unknown[] = []
    const finishHandler: JsonHandler = (options) => {
      if (options.path === `/mesh/segment-mask/sessions/${SESSION_ID}/finish`) {
        bodies.push(options.body)
        const body = options.body as { mask_version?: number | null }
        if (body.mask_version === 2) {
          return envelope({
            session_id: SESSION_ID,
            task_status: 'success',
            mask_version: 2,
            mask_url: MASK_URL,
            masks: 2,
            llm_turns: 4,
            charged_credits: 46,
          })
        }
        return envelope({
          session_id: SESSION_ID,
          task_status: 'cancelled',
          mask_version: null,
          masks: 1,
          llm_turns: 2,
          charged_credits: 19,
        })
      }
      throw new Error(`unexpected ${options.path}`)
    }
    const h = createHarness({
      root,
      workspace,
      home,
      maskBytes,
      jsonHandler: finishHandler,
    })
    const success = await h.module.maskSessions.finish(SESSION_ID, { maskVersion: 2 }, context())
    expect(success).toMatchObject({
      sessionId: SESSION_ID,
      taskStatus: 'success',
      maskVersion: 2,
      masks: 2,
      llmTurns: 4,
      chargedCredits: 46,
    })
    expect(success.artifact).toMatchObject({
      role: 'mask',
      bytes: maskBytes.length,
      sha256: sha256(maskBytes),
    })
    expect(fs.readFileSync(success.artifact!.path)).toEqual(maskBytes)
    expect(h.calls[0].options).toMatchObject({
      method: 'POST',
      path: `/mesh/segment-mask/sessions/${SESSION_ID}/finish`,
      body: { mask_version: 2 },
      safetyClass: 'billable-submit',
      timeoutMs: 30000,
    })
    expect(JSON.stringify(success)).not.toContain(SIGNATURE_SECRET)
    expect(JSON.stringify(success)).not.toContain('https://')
    expect(listFilesRecursive(home)).toEqual([])
    expect((await h.store.list()).records).toEqual([])

    const workspaceBefore = listFilesRecursive(workspace)
    const hCancelOmitted = createHarness({
      root,
      workspace,
      home,
      maskBytes,
      jsonHandler: finishHandler,
    })
    const cancelledOmitted = await hCancelOmitted.module.maskSessions.finish(
      SESSION_ID,
      undefined,
      context(),
    )
    expect(cancelledOmitted).toEqual({
      sessionId: SESSION_ID,
      taskStatus: 'cancelled',
      maskVersion: null,
      masks: 1,
      llmTurns: 2,
      chargedCredits: 19,
    })
    expect(cancelledOmitted.artifact).toBeUndefined()
    expect(bodies.at(-1)).toEqual({})

    const hCancelNull = createHarness({
      root,
      workspace,
      home,
      maskBytes,
      jsonHandler: finishHandler,
    })
    const cancelledNull = await hCancelNull.module.maskSessions.finish(
      SESSION_ID,
      { maskVersion: null },
      context(),
    )
    expect(cancelledNull.taskStatus).toBe('cancelled')
    expect(cancelledNull.artifact).toBeUndefined()
    expect(bodies.at(-1)).toEqual({ mask_version: null })
    expect(listFilesRecursive(workspace)).toEqual(workspaceBefore)
    expect(h.fetchCalls).toHaveLength(1)
    expect(hCancelOmitted.fetchCalls).toHaveLength(0)
    expect(hCancelNull.fetchCalls).toHaveLength(0)

    const hInvalid = createHarness({
      root,
      workspace,
      home,
      maskBytes,
      jsonHandler: finishHandler,
    })
    for (const invalid of [0, -1, 1.5, '2', Number.NaN]) {
      await expect(
        hInvalid.module.maskSessions.finish(
          SESSION_ID,
          { maskVersion: invalid as never },
          context(),
        ),
      ).rejects.toMatchObject({ code: 'tripo_invalid_request' })
    }
    expect(hInvalid.calls).toEqual([])
  })

  it('verifies declared Content-Length for mask downloads and never rejects decoding/absent lengths', async () => {
    const body = Buffer.from('mask-content-length-body')
    const finishHandler: JsonHandler = (options) => {
      if (options.path === `/mesh/segment-mask/sessions/${SESSION_ID}/finish`) {
        return envelope({
          session_id: SESSION_ID,
          task_status: 'success',
          mask_version: 2,
          mask_url: MASK_URL,
          masks: 2,
          llm_turns: 4,
          charged_credits: 46,
        })
      }
      throw new Error(`unexpected ${options.path}`)
    }
    const cases: Array<[string, HeadersInit, boolean]> = [
      ['equal', { 'content-length': String(body.length) }, true],
      ['truncated', { 'content-length': String(body.length + 4) }, false],
      ['oversized', { 'content-length': String(body.length - 1) }, false],
      ['missing', {}, true],
      ['identity', { 'content-encoding': 'identity', 'content-length': String(body.length) }, true],
      [
        'identity-mismatch',
        { 'content-encoding': 'identity', 'content-length': String(body.length + 2) },
        false,
      ],
      ['gzip', { 'content-encoding': 'gzip', 'content-length': String(body.length + 9) }, true],
    ]
    for (const [_index, [name, headers, shouldPublish]] of cases.entries()) {
      const h = createHarness({
        root,
        workspace,
        home,
        jsonHandler: finishHandler,
        maskResponse: () => new Response(new Uint8Array(body), { status: 200, headers }),
      })
      const beforeFiles = listFilesRecursive(workspace)
      const beforeDirs = listDirectories(workspace)
      if (shouldPublish) {
        const result = await h.module.maskSessions.finish(SESSION_ID, { maskVersion: 2 }, context())
        expect(result.artifact, name).toMatchObject({
          role: 'mask',
          bytes: body.length,
          sha256: sha256(body),
        })
        expect(fs.readFileSync(result.artifact!.path)).toEqual(body)
      } else {
        await expect(
          h.module.maskSessions.finish(SESSION_ID, { maskVersion: 2 }, context()),
        ).rejects.toMatchObject({
          code: 'tripo_download_failed',
          retryable: true,
        })
        expect(listFilesRecursive(workspace), name).toEqual(beforeFiles)
        expect(listDirectories(workspace), name).toEqual(beforeDirs)
      }
    }
  })

  it('redacts secrets and signed URLs from errors and never persists mask session state or signed URLs', async () => {
    const h = createHarness({
      root,
      workspace,
      home,
      jsonHandler(options) {
        if (options.path.endsWith('/messages')) {
          throw new TripoModuleError({
            code: 'tripo_invalid_request',
            message: `bad key ${KEY} url ${MASK_URL}`,
            retryable: false,
            details: { url: MASK_URL, note: KEY },
          })
        }
        throw new Error('unexpected')
      },
    })
    let error: unknown
    try {
      await h.module.maskSessions.send(SESSION_ID, { content: 'leak test' }, context())
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(TripoModuleError)
    const serialized = JSON.stringify({
      message: (error as TripoModuleError).message,
      details: (error as TripoModuleError).details,
    })
    expect(serialized).not.toContain(KEY)
    expect(serialized).not.toContain(SIGNATURE_SECRET)
    expect(serialized).not.toContain('https://')
    // No task JSON or session JSON/mask copies created anywhere in profile home.
    expect(listFilesRecursive(home)).toEqual([])
    expect((await h.store.list()).records).toEqual([])
    // Workspace untouched too (no intermediate mask download).
    expect(listFilesRecursive(workspace)).toEqual([])
    // Mask DTOs are memory receipts; session views are not persisted anywhere.
    expect(fs.existsSync(path.join(home, 'state'))).toBe(false)
  })

  it('rejects malformed session/get/finish responses and invalid IDs without network', async () => {
    const h = createHarness({
      root,
      workspace,
      home,
      jsonHandler(options) {
        if (options.method === 'GET') {
          return envelope({ session_id: SESSION_ID, status: 'bogus' })
        }
        if (options.path === '/mesh/segment-mask/sessions') {
          return { data: {} }
        }
        return envelope({ session_id: SESSION_ID, task_status: 'success', masks: 1 })
      },
    })
    await expect(h.module.maskSessions.get('not-a-uuid')).rejects.toMatchObject({
      code: 'tripo_invalid_request',
    })
    expect(h.calls).toEqual([])
    await expect(
      h.module.maskSessions.send('not-a-uuid', { content: 'x' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_invalid_request' })
    await expect(
      h.module.maskSessions.finish('not-a-uuid', { maskVersion: 1 }, context()),
    ).rejects.toMatchObject({ code: 'tripo_invalid_request' })
    expect(h.calls).toEqual([])

    await expect(
      h.module.maskSessions.open(
        { image: { kind: 'url', value: 'https://cdn.example.com/a.png' } },
        context(),
      ),
    ).rejects.toMatchObject({ code: 'tripo_upstream_unavailable' })
    await expect(h.module.maskSessions.get(SESSION_ID)).rejects.toMatchObject({
      code: 'tripo_upstream_unavailable',
    })
    h.setJsonHandler(() =>
      envelope({
        session_id: SESSION_ID,
        task_status: 'success',
        mask_version: 1,
        mask_url: MASK_URL,
        masks: 1,
        llm_turns: 1,
      }),
    )
    await expect(
      h.module.maskSessions.finish(SESSION_ID, { maskVersion: 1 }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_uncertain', retryable: false })
  })
})

describe('Tripo mask limit_reached local recovery and malformed finish uncertainty', () => {
  function limitSuccessResponse(): Record<string, unknown> {
    return envelope({
      type: 'limit_reached',
      limit_reason: 'max_masks',
      assistant_reply: 'limit reached, kept latest',
      task_status: 'success',
      mask_version: 8,
      mask_url: MASK_URL,
      masks: 8,
      llm_turns: 10,
      charged_credits: 160,
    })
  }

  function finishSuccessResponse(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return envelope({
      session_id: SESSION_ID,
      task_status: 'success',
      mask_version: 8,
      mask_url: MASK_URL,
      masks: 8,
      llm_turns: 10,
      charged_credits: 160,
      ...overrides,
    })
  }

  function readyBaseline(): Record<string, unknown> {
    return baseSessionData({
      status: 'ready',
      turn_count: 1,
      masks: [],
      messages: [
        {
          role: 'user',
          content: 'first request',
          created_at: '2026-12-24T00:40:30.000Z',
        },
        {
          role: 'assistant',
          content: 'ready for next',
          created_at: '2026-12-24T00:41:00.000Z',
        },
      ],
    })
  }

  it('recovers a failed limit_reached final mask through local send retry without new API calls', async () => {
    const maskBytes = Buffer.from('limit-retry-mask-bytes')
    let fetchMode: 'fail' | 'ok' = 'fail'
    let messagePosts = 0
    let finishPosts = 0
    const messageBodies: unknown[] = []
    const h = createHarness({
      root,
      workspace,
      home,
      jsonHandler(options) {
        if (options.path.endsWith('/messages')) {
          messagePosts += 1
          messageBodies.push(options.body)
          return limitSuccessResponse()
        }
        if (options.path.endsWith('/finish')) {
          finishPosts += 1
          throw new Error('local retry must not POST finish')
        }
        throw new Error(`unexpected ${options.method} ${options.path}`)
      },
      maskResponse() {
        if (fetchMode === 'fail') throw new Error('mask artifact host offline')
        return responseFor(maskBytes)
      },
    })
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'first limit' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_download_failed', retryable: true })
    expect(messagePosts).toBe(1)
    expect(h.fetchCalls).toHaveLength(1)
    expect(listFilesRecursive(workspace)).toEqual([])

    // Retry still failing keeps pending and remains retryable.
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'must not be consumed' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_download_failed', retryable: true })
    expect(messagePosts).toBe(1)
    expect(h.fetchCalls).toHaveLength(2)
    expect(listFilesRecursive(workspace)).toEqual([])

    // finish with omitted/null/version only retries local publish; no finish POST.
    for (const input of [undefined, { maskVersion: null }]) {
      await expect(
        h.module.maskSessions.finish(SESSION_ID, input, context()),
      ).rejects.toMatchObject({ code: 'tripo_download_failed', retryable: true })
    }
    expect(finishPosts).toBe(0)
    expect(messagePosts).toBe(1)
    expect(h.calls).toHaveLength(1)
    expect(h.fetchCalls).toHaveLength(4)

    fetchMode = 'ok'
    const result = await h.module.maskSessions.send(
      SESSION_ID,
      { content: 'different content' },
      context(),
    )
    expect(result).toMatchObject({
      type: 'limit_reached',
      limitReason: 'max_masks',
      taskStatus: 'success',
      assistantReply: 'limit reached, kept latest',
      maskVersion: 8,
      maskUrl: MASK_URL,
      masks: 8,
      llmTurns: 10,
      chargedCredits: 160,
    })
    expect(result.type === 'limit_reached' && result.artifact).toMatchObject({
      role: 'mask',
      bytes: maskBytes.length,
      sha256: sha256(maskBytes),
    })
    expect(messagePosts).toBe(1)
    expect(finishPosts).toBe(0)
    expect(h.calls).toHaveLength(1)
    expect(h.streamCalls).toEqual([])
    expect(h.fetchCalls).toHaveLength(5)
    expect(messageBodies).toHaveLength(1)
    const artifactPath = result.type === 'limit_reached' ? result.artifact?.path : undefined
    expect(fs.readFileSync(artifactPath!)).toEqual(maskBytes)
    expect(listFilesRecursive(home)).toEqual([])
    expect((await h.store.list()).records).toEqual([])

    // Pending cleared: duplicate closed calls are local invalid_request with zero fetch/POST.
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'after success' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_invalid_request', retryable: false })
    await expect(
      h.module.maskSessions.finish(SESSION_ID, undefined, context()),
    ).rejects.toMatchObject({ code: 'tripo_invalid_request', retryable: false })
    expect(messagePosts).toBe(1)
    expect(finishPosts).toBe(0)
    expect(h.fetchCalls).toHaveLength(5)
  })

  it('recovers limit_reached pending through finish as TripoMaskFinishView and safely rejects overlap', async () => {
    const maskBytes = Buffer.from('limit-finish-retry-mask-bytes')
    let fetchMode: 'fail' | 'deferred' | 'ok' = 'fail'
    let releaseFetch: (() => void) | undefined
    let messagePosts = 0
    let finishPosts = 0
    const h = createHarness({
      root,
      workspace,
      home,
      jsonHandler(options) {
        if (options.path.endsWith('/messages')) {
          messagePosts += 1
          return limitSuccessResponse()
        }
        if (options.path.endsWith('/finish')) {
          finishPosts += 1
          throw new Error('local retry must not POST finish')
        }
        throw new Error(`unexpected ${options.method} ${options.path}`)
      },
      async maskResponse() {
        if (fetchMode === 'fail') throw new Error('mask artifact host offline')
        if (fetchMode === 'deferred') {
          await new Promise<void>((resolve) => {
            releaseFetch = resolve
          })
        }
        return responseFor(maskBytes)
      },
    })
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'first limit' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_download_failed', retryable: true })
    expect(messagePosts).toBe(1)
    expect(h.fetchCalls).toHaveLength(1)

    fetchMode = 'deferred'
    const retrying = h.module.maskSessions.finish(SESSION_ID, undefined, context())
    await new Promise((resolve) => setImmediate(resolve))
    await expect(
      h.module.maskSessions.finish(SESSION_ID, { maskVersion: 8 }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_busy', retryable: true })
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'overlap' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_busy', retryable: true })
    expect(h.fetchCalls).toHaveLength(2)
    expect(messagePosts).toBe(1)
    expect(finishPosts).toBe(0)

    releaseFetch?.()
    const view = await retrying
    expect(view).toMatchObject({
      sessionId: SESSION_ID,
      taskStatus: 'success',
      maskVersion: 8,
      masks: 8,
      llmTurns: 10,
      chargedCredits: 160,
    })
    expect(view.artifact).toMatchObject({
      role: 'mask',
      bytes: maskBytes.length,
      sha256: sha256(maskBytes),
    })
    expect(fs.readFileSync(view.artifact!.path)).toEqual(maskBytes)
    expect(messagePosts).toBe(1)
    expect(finishPosts).toBe(0)
    expect(h.calls).toHaveLength(1)
    expect(h.fetchCalls).toHaveLength(2)

    await expect(
      h.module.maskSessions.finish(SESSION_ID, { maskVersion: 8 }, context()),
    ).rejects.toMatchObject({ code: 'tripo_invalid_request', retryable: false })
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'after success' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_invalid_request', retryable: false })
    expect(h.fetchCalls).toHaveLength(2)
    expect(messagePosts).toBe(1)
    expect(finishPosts).toBe(0)
  })

  it('recovers a failed streaming limit_reached through local send retry without another stream POST', async () => {
    const maskBytes = Buffer.from('stream-limit-retry-mask-bytes')
    const sseText =
      'event: limit_reached\n' +
      'data: {"type":"limit_reached","limit_reason":"max_masks","task_status":"success",' +
      '"mask_version":2,"mask_url":"' +
      MASK_URL_2 +
      '","masks":8,"llm_turns":12,"charged_credits":168,"assistant_reply":"limit"}\n\n'
    let fetchMode: 'fail' | 'ok' = 'fail'
    const streamHandler = () => streamHandle(encodeChunks(sseText, [5, 3]))
    const h = createHarness({
      root,
      workspace,
      home,
      streamHandler,
      maskResponse() {
        if (fetchMode === 'fail') throw new Error('mask artifact host offline')
        return responseFor(maskBytes)
      },
    })
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'stream limit', stream: true }, context()),
    ).rejects.toMatchObject({ code: 'tripo_download_failed', retryable: true })
    expect(h.streamCalls).toHaveLength(1)
    expect(h.calls).toEqual([])
    expect(h.fetchCalls).toHaveLength(1)

    fetchMode = 'ok'
    const result = await h.module.maskSessions.send(
      SESSION_ID,
      { content: 'new content ignored', stream: true },
      context(),
    )
    expect(result).toMatchObject({
      type: 'limit_reached',
      limitReason: 'max_masks',
      taskStatus: 'success',
      maskVersion: 2,
      maskUrl: MASK_URL_2,
      masks: 8,
      llmTurns: 12,
      chargedCredits: 168,
      assistantReply: 'limit',
    })
    expect(result.type === 'limit_reached' && result.artifact).toMatchObject({
      role: 'mask',
      bytes: maskBytes.length,
      sha256: sha256(maskBytes),
    })
    expect(h.streamCalls).toHaveLength(1)
    expect(h.calls).toEqual([])
    expect(h.fetchCalls).toHaveLength(2)
  })

  it('marks finish malformed or mismatched success responses uncertain and unlocks only on real progress', async () => {
    const cases: Array<{
      name: string
      malformed: Record<string, unknown>
      reason: string
    }> = [
      {
        name: 'malformed missing required fields',
        malformed: envelope({
          session_id: SESSION_ID,
          task_status: 'success',
          mask_version: 1,
          mask_url: MASK_URL,
          masks: 1,
          llm_turns: 1,
        }),
        reason: 'malformed_response',
      },
      {
        name: 'session_id mismatch',
        malformed: envelope({
          session_id: OTHER_SESSION_ID,
          task_status: 'success',
          mask_version: 1,
          mask_url: MASK_URL,
          masks: 1,
          llm_turns: 1,
          charged_credits: 1,
        }),
        reason: 'session_mismatch',
      },
    ]
    for (const testCase of cases) {
      const baseline = readyBaseline()
      let currentGet = baseline
      let finishPosts = 0
      let messagePosts = 0
      let failFinish = true
      const h = createHarness({
        root,
        workspace,
        home,
        jsonHandler(options) {
          if (options.path.endsWith('/finish')) {
            finishPosts += 1
            if (failFinish) return testCase.malformed
            return envelope({
              session_id: SESSION_ID,
              task_status: 'cancelled',
              mask_version: null,
              masks: 1,
              llm_turns: 1,
              charged_credits: 0,
            })
          }
          if (options.path.endsWith('/messages')) {
            messagePosts += 1
            return envelope({ type: 'reply', assistant_reply: 'must not post' })
          }
          if (options.method === 'GET') return envelope(currentGet)
          throw new Error(`unexpected ${options.method} ${options.path}`)
        },
        maskResponse: () => {
          throw new Error('malformed finish must not download artifacts')
        },
      })
      await h.module.maskSessions.get(SESSION_ID)
      expect(messagePosts).toBe(0)
      const error = await h.module.maskSessions
        .finish(SESSION_ID, { maskVersion: 1 }, context())
        .then(
          () => {
            throw new Error(`expected uncertain for ${testCase.name}`)
          },
          (caught: unknown) => caught as { code: string; retryable: boolean; details?: unknown },
        )
      expect(error.code, testCase.name).toBe('tripo_session_uncertain')
      expect(error.retryable, testCase.name).toBe(false)
      expect(error.details, testCase.name).toMatchObject({ reason: testCase.reason })
      expect(finishPosts).toBe(1)
      expect(h.fetchCalls).toEqual([])

      for (const input of [{ maskVersion: 1 }, { maskVersion: null }, undefined]) {
        await expect(
          h.module.maskSessions.finish(SESSION_ID, input, context()),
        ).rejects.toMatchObject({ code: 'tripo_session_uncertain', retryable: false })
      }
      await expect(
        h.module.maskSessions.send(SESSION_ID, { content: 'blocked' }, context()),
      ).rejects.toMatchObject({ code: 'tripo_session_uncertain', retryable: false })
      expect(finishPosts).toBe(1)
      expect(messagePosts).toBe(0)
      expect(h.calls).toHaveLength(2)

      // Unchanged GET does not clear uncertainty.
      await h.module.maskSessions.get(SESSION_ID)
      await expect(
        h.module.maskSessions.finish(SESSION_ID, { maskVersion: 1 }, context()),
      ).rejects.toMatchObject({ code: 'tripo_session_uncertain', retryable: false })
      expect(finishPosts).toBe(1)

      // Failed GET does not clear uncertainty either.
      h.setJsonHandler(() => {
        throw new Error('get unavailable')
      })
      await expect(h.module.maskSessions.get(SESSION_ID)).rejects.toBeTruthy()
      await expect(
        h.module.maskSessions.finish(SESSION_ID, { maskVersion: 1 }, context()),
      ).rejects.toMatchObject({ code: 'tripo_session_uncertain', retryable: false })
      expect(finishPosts).toBe(1)

      // Real progress unlocks an explicit finish write.
      currentGet = { ...baseline, turn_count: 2 }
      h.setJsonHandler((options) => {
        if (options.method === 'GET') return envelope(currentGet)
        if (options.path.endsWith('/finish')) {
          finishPosts += 1
          failFinish = false
          return envelope({
            session_id: SESSION_ID,
            task_status: 'cancelled',
            mask_version: null,
            masks: 1,
            llm_turns: 1,
            charged_credits: 0,
          })
        }
        throw new Error(`unexpected ${options.method} ${options.path}`)
      })
      const progressed = await h.module.maskSessions.get(SESSION_ID)
      expect(progressed.turnCount).toBe(2)
      const finished = await h.module.maskSessions.finish(SESSION_ID, { maskVersion: 1 }, context())
      expect(finished.taskStatus).toBe('cancelled')
      expect(finishPosts).toBe(2)
      expect(messagePosts).toBe(0)
      await h.module.dispose()
    }
  })

  it('keeps definite HTTP finish rejection certain while confirmed success and cancel remain normal', async () => {
    let finishPosts = 0
    let failFirst = true
    const h = createHarness({
      root,
      workspace,
      home,
      jsonHandler(options) {
        if (options.path.endsWith('/finish')) {
          finishPosts += 1
          if (failFirst) {
            failFirst = false
            throw new TripoModuleError({
              code: 'tripo_insufficient_balance',
              message: 'insufficient balance',
              retryable: false,
            })
          }
          return envelope({
            session_id: SESSION_ID,
            task_status: 'cancelled',
            mask_version: null,
            masks: 1,
            llm_turns: 1,
            charged_credits: 0,
          })
        }
        throw new Error(`unexpected ${options.method} ${options.path}`)
      },
    })
    await expect(
      h.module.maskSessions.finish(SESSION_ID, { maskVersion: 1 }, context()),
    ).rejects.toMatchObject({ code: 'tripo_insufficient_balance', retryable: false })
    expect(finishPosts).toBe(1)
    const cancelled = await h.module.maskSessions.finish(SESSION_ID, undefined, context())
    expect(cancelled).toMatchObject({
      sessionId: SESSION_ID,
      taskStatus: 'cancelled',
      maskVersion: null,
    })
    expect(finishPosts).toBe(2)
  })
})

describe('Tripo mask finish write guards and confirmed terminal state', () => {
  function readyBaseline(): Record<string, unknown> {
    return baseSessionData({
      status: 'ready',
      turn_count: 1,
      masks: [],
      messages: [
        {
          role: 'user',
          content: 'first request',
          created_at: '2026-12-24T00:40:30.000Z',
        },
        {
          role: 'assistant',
          content: 'ready for next',
          created_at: '2026-12-24T00:41:00.000Z',
        },
      ],
    })
  }

  it('blocks finish locally while a send is uncertain and unlocks only after a real get progression', async () => {
    const baseline = readyBaseline()
    let currentGet = baseline
    let messagePosts = 0
    let finishPosts = 0
    let getCalls = 0
    const h = createHarness({
      root,
      workspace,
      home,
      maskSessionTimeoutMs: 1000,
      jsonHandler(options) {
        if (options.method === 'POST' && options.path === '/mesh/segment-mask/sessions') {
          return envelope(baseline)
        }
        if (options.path.endsWith('/messages')) {
          messagePosts += 1
          return new Promise(() => {
            // never resolves: guard timeout marks the session uncertain
          })
        }
        if (options.method === 'GET') {
          getCalls += 1
          return envelope(currentGet)
        }
        if (options.path.endsWith('/finish')) {
          finishPosts += 1
          return envelope({
            session_id: SESSION_ID,
            task_status: 'cancelled',
            mask_version: null,
            masks: 1,
            llm_turns: 1,
            charged_credits: 0,
          })
        }
        throw new Error(`unexpected ${options.method} ${options.path}`)
      },
    })
    await h.module.maskSessions.open(
      { image: { kind: 'url', value: 'https://example.com/source.png' } },
      context(),
    )
    const pendingSend = h.module.maskSessions.send(
      SESSION_ID,
      { content: 'ambiguous send' },
      context(),
    )
    await new Promise((resolve) => setImmediate(resolve))
    h.clock.advanceNext()
    await expect(pendingSend).rejects.toMatchObject({
      code: 'tripo_session_uncertain',
      retryable: false,
    })
    expect(messagePosts).toBe(1)
    for (const input of [{ maskVersion: 1 }, undefined, { maskVersion: null }]) {
      await expect(
        h.module.maskSessions.finish(SESSION_ID, input, context()),
      ).rejects.toMatchObject({
        code: 'tripo_session_uncertain',
        retryable: false,
      })
    }
    expect(finishPosts).toBe(0)
    expect(messagePosts).toBe(1)

    // An unchanged GET does not clear uncertainty; finish remains blocked.
    await h.module.maskSessions.get(SESSION_ID)
    expect(getCalls).toBe(1)
    await expect(
      h.module.maskSessions.finish(SESSION_ID, { maskVersion: 1 }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_uncertain' })
    expect(finishPosts).toBe(0)

    // Real progression unlocks an explicit finish write.
    currentGet = { ...baseline, turn_count: 2 }
    const progressed = await h.module.maskSessions.get(SESSION_ID)
    expect(progressed.turnCount).toBe(2)
    const finished = await h.module.maskSessions.finish(SESSION_ID, { maskVersion: 1 }, context())
    expect(finished.taskStatus).toBe('cancelled')
    expect(finishPosts).toBe(1)
    await h.module.dispose()
  })

  it('returns retryable busy for overlapping send/finish writes and rejects closed duplicate finishes with zero POST', async () => {
    let releaseSend: (() => void) | undefined
    let sendPosts = 0
    let finishPosts = 0
    const sendHarness = createHarness({
      root,
      workspace,
      home,
      jsonHandler(options) {
        if (options.path.endsWith('/messages')) {
          sendPosts += 1
          return new Promise((resolve) => {
            releaseSend = () => resolve(envelope({ type: 'reply', assistant_reply: 'first done' }))
          })
        }
        if (options.path.endsWith('/finish')) {
          finishPosts += 1
          return envelope({
            session_id: SESSION_ID,
            task_status: 'cancelled',
            mask_version: null,
            masks: 1,
            llm_turns: 1,
            charged_credits: 0,
          })
        }
        throw new Error('unexpected')
      },
    })
    const inFlightSend = sendHarness.module.maskSessions.send(
      SESSION_ID,
      { content: 'hold send' },
      context(),
    )
    await new Promise((resolve) => setImmediate(resolve))
    await expect(
      sendHarness.module.maskSessions.finish(SESSION_ID, { maskVersion: 1 }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_busy', retryable: true })
    expect(sendPosts).toBe(1)
    expect(finishPosts).toBe(0)
    releaseSend?.()
    await expect(inFlightSend).resolves.toEqual({ type: 'reply', assistantReply: 'first done' })
    await sendHarness.module.dispose()

    let releaseFinish: (() => void) | undefined
    let secondFinishPosts = 0
    let messagePosts = 0
    const finishHarness = createHarness({
      root,
      workspace,
      home,
      jsonHandler(options) {
        if (options.path.endsWith('/finish')) {
          secondFinishPosts += 1
          return new Promise((resolve) => {
            releaseFinish = () =>
              resolve(
                envelope({
                  session_id: SESSION_ID,
                  task_status: 'cancelled',
                  mask_version: null,
                  masks: 1,
                  llm_turns: 1,
                  charged_credits: 0,
                }),
              )
          })
        }
        if (options.path.endsWith('/messages')) {
          messagePosts += 1
          return envelope({ type: 'reply', assistant_reply: 'should not post' })
        }
        throw new Error('unexpected')
      },
    })
    const inFlightFinish = finishHarness.module.maskSessions.finish(
      SESSION_ID,
      { maskVersion: 1 },
      context(),
    )
    await new Promise((resolve) => setImmediate(resolve))
    await expect(
      finishHarness.module.maskSessions.finish(SESSION_ID, undefined, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_busy', retryable: true })
    await expect(
      finishHarness.module.maskSessions.send(SESSION_ID, { content: 'blocked' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_busy', retryable: true })
    expect(secondFinishPosts).toBe(1)
    expect(messagePosts).toBe(0)
    releaseFinish?.()
    const finished = await inFlightFinish
    expect(finished.taskStatus).toBe('cancelled')

    await expect(
      finishHarness.module.maskSessions.finish(SESSION_ID, { maskVersion: 1 }, context()),
    ).rejects.toMatchObject({ code: 'tripo_invalid_request', retryable: false })
    await expect(
      finishHarness.module.maskSessions.send(SESSION_ID, { content: 'closed' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_invalid_request', retryable: false })
    expect(secondFinishPosts).toBe(1)
    expect(messagePosts).toBe(0)
    await finishHarness.module.dispose()
  })

  it('remembers closed before publishing and retries local mask delivery without a second finish POST', async () => {
    const maskBytes = Buffer.from('retried-local-mask-bytes')
    let finishPosts = 0
    let getPosts = 0
    let failMaskFetch = true
    const h = createHarness({
      root,
      workspace,
      home,
      jsonHandler(options) {
        if (options.path === `/mesh/segment-mask/sessions/${SESSION_ID}/finish`) {
          finishPosts += 1
          return envelope({
            session_id: SESSION_ID,
            task_status: 'success',
            mask_version: 2,
            mask_url: MASK_URL,
            masks: 2,
            llm_turns: 4,
            charged_credits: 46,
          })
        }
        if (options.method === 'GET') {
          getPosts += 1
          return envelope({
            ...baseSessionData({
              status: 'closed',
              turn_count: 2,
              final_mask_version: 2,
            }),
          })
        }
        throw new Error(`unexpected ${options.method} ${options.path}`)
      },
      maskResponse() {
        if (failMaskFetch) throw new Error('mask artifact host offline')
        return responseFor(maskBytes)
      },
    })
    await expect(
      h.module.maskSessions.finish(SESSION_ID, { maskVersion: 2 }, context()),
    ).rejects.toMatchObject({ code: 'tripo_download_failed', retryable: true })
    expect(finishPosts).toBe(1)

    // Read-only reconciliation still works and never triggers a new settlement POST.
    const reconciled = await h.module.maskSessions.get(SESSION_ID)
    expect(reconciled.status).toBe('closed')
    expect(getPosts).toBe(1)
    expect(finishPosts).toBe(1)

    // Retrying finish delivers the confirmed artifact locally without resending finish.
    failMaskFetch = false
    const retried = await h.module.maskSessions.finish(SESSION_ID, { maskVersion: 2 }, context())
    expect(retried.artifact).toMatchObject({
      role: 'mask',
      bytes: maskBytes.length,
      sha256: sha256(maskBytes),
    })
    expect(fs.readFileSync(retried.artifact!.path)).toEqual(maskBytes)
    expect(finishPosts).toBe(1)

    // Once delivered, a duplicate closed finish is rejected with zero POST.
    await expect(
      h.module.maskSessions.finish(SESSION_ID, { maskVersion: 2 }, context()),
    ).rejects.toMatchObject({ code: 'tripo_invalid_request', retryable: false })
    expect(finishPosts).toBe(1)
    await h.module.dispose()
  })
})

describe('Tripo mask session uncertainty baseline progression', () => {
  function baselineData(): Record<string, unknown> {
    return baseSessionData({
      status: 'ready',
      turn_count: 1,
      masks: [],
      messages: [
        {
          role: 'user',
          content: 'first request',
          created_at: '2026-12-24T00:40:30.000Z',
        },
        {
          role: 'assistant',
          content: 'ready for next',
          created_at: '2026-12-24T00:41:00.000Z',
        },
      ],
    })
  }

  async function timedUncertainSend(getView: () => unknown): Promise<{
    h: Harness
    postCount: () => number
    getCount: () => number
    setGetView: (next: () => unknown) => void
  }> {
    const baseline = baselineData()
    let currentGetView = getView
    let postCount = 0
    let getCount = 0
    let hangFirst = true
    const h = createHarness({
      root,
      workspace,
      home,
      maskSessionTimeoutMs: 1000,
      jsonHandler(options) {
        if (options.method === 'POST' && options.path === '/mesh/segment-mask/sessions') {
          return envelope(baseline)
        }
        if (options.path.endsWith('/messages')) {
          postCount += 1
          if (hangFirst) {
            hangFirst = false
            return new Promise(() => {
              // never resolves: guard timeout marks the session uncertain
            })
          }
          return envelope({ type: 'reply', assistant_reply: 'ok' })
        }
        if (options.method === 'GET') {
          getCount += 1
          return currentGetView()
        }
        throw new Error(`unexpected request ${options.method} ${options.path}`)
      },
    })
    await h.module.maskSessions.open(
      { image: { kind: 'url', value: 'https://example.com/source.png' } },
      context(),
    )
    const pending = h.module.maskSessions.send(
      SESSION_ID,
      { content: 'ambiguous message' },
      context(),
    )
    await new Promise((resolve) => setImmediate(resolve))
    h.clock.advanceNext()
    await expect(pending).rejects.toMatchObject({
      code: 'tripo_session_uncertain',
      retryable: false,
    })
    return {
      h,
      postCount: () => postCount,
      getCount: () => getCount,
      setGetView: (next) => {
        currentGetView = next
      },
    }
  }

  it('keeps uncertain for unchanged GET and failed GET, clears only after real progress, and never replays sends', async () => {
    const baseline = baselineData()
    const state = await timedUncertainSend(() => envelope(baseline))
    expect(state.postCount()).toBe(1)

    // Same ready/turnCount/no new assistant or mask: still uncertain.
    const same = await state.h.module.maskSessions.get(SESSION_ID)
    expect(same.status).toBe('ready')
    expect(same.turnCount).toBe(1)
    await expect(
      state.h.module.maskSessions.send(SESSION_ID, { content: 'blocked' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_uncertain' })
    expect(state.postCount()).toBe(1)
    expect(state.getCount()).toBe(1)

    // GET itself failing never clears uncertainty.
    state.setGetView(() => {
      throw new Error('get unavailable')
    })
    await expect(state.h.module.maskSessions.get(SESSION_ID)).rejects.toBeTruthy()
    await expect(
      state.h.module.maskSessions.send(SESSION_ID, { content: 'still blocked' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_uncertain' })
    expect(state.postCount()).toBe(1)
    expect(state.getCount()).toBe(2)

    // Real previous-turn progress clears uncertainty; the next explicit send works.
    state.setGetView(() =>
      envelope({
        ...baseline,
        turn_count: 2,
        messages: [
          ...(baseline.messages as Array<Record<string, unknown>>),
          {
            role: 'assistant',
            content: 'new assistant result',
            created_at: '2026-12-24T00:43:00.000Z',
          },
        ],
      }),
    )
    const progressed = await state.h.module.maskSessions.get(SESSION_ID)
    expect(progressed.turnCount).toBe(2)
    const sent = await state.h.module.maskSessions.send(
      SESSION_ID,
      { content: 'now allowed' },
      context(),
    )
    expect(sent).toEqual({ type: 'reply', assistantReply: 'ok' })
    expect(state.postCount()).toBe(2)
  })

  it('clears uncertainty for each documented progress form (turnCount, assistant reply, new mask, closed)', async () => {
    const baseline = baselineData()
    const variants: Array<Record<string, unknown>> = [
      { ...baseline, turn_count: 2 },
      {
        ...baseline,
        messages: [
          ...(baseline.messages as Array<Record<string, unknown>>),
          {
            role: 'assistant',
            content: 'progress reply',
            created_at: '2026-12-24T00:43:00.000Z',
          },
        ],
      },
      {
        ...baseline,
        masks: [
          {
            version: 1,
            mask_url: MASK_URL,
            prompt: 'new mask',
            created_at: '2026-12-24T00:44:00.000Z',
          },
        ],
      },
      { ...baseline, status: 'closed' },
    ]
    for (const variant of variants) {
      const state = await timedUncertainSend(() => envelope(variant))
      await state.h.module.maskSessions.get(SESSION_ID)
      if (variant.status === 'closed') {
        await expect(
          state.h.module.maskSessions.send(
            SESSION_ID,
            { content: 'after closed terminal' },
            context(),
          ),
        ).rejects.toMatchObject({ code: 'tripo_invalid_request' })
        expect(state.postCount()).toBe(1)
      } else {
        const sent = await state.h.module.maskSessions.send(
          SESSION_ID,
          { content: 'after progress' },
          context(),
        )
        expect(sent).toEqual({ type: 'reply', assistantReply: 'ok' })
        expect(state.postCount()).toBe(2)
      }
      await state.h.module.dispose()
    }
  })
})

describe('Tripo mask uncertainty adversarial baseline guards', () => {
  async function timeoutSend(h: ReturnType<typeof createHarness>, content: string): Promise<void> {
    const pending = h.module.maskSessions.send(SESSION_ID, { content }, context())
    await new Promise((resolve) => setImmediate(resolve))
    h.clock.advanceNext()
    await expect(pending).rejects.toMatchObject({
      code: 'tripo_session_uncertain',
      retryable: false,
    })
  }

  it('cold send timeout without open/get never unlocks on an unchanged GET; only real progress clears', async () => {
    let currentGet = baseSessionData()
    let messagePosts = 0
    const h = createHarness({
      root,
      workspace,
      home,
      maskSessionTimeoutMs: 1000,
      jsonHandler(options) {
        if (options.path.endsWith('/messages')) {
          messagePosts += 1
          if (messagePosts === 1) {
            return new Promise(() => {
              // never settles: timed-out billable send
            })
          }
          return envelope({ type: 'reply', assistant_reply: 'ok' })
        }
        if (options.method === 'GET') return envelope(currentGet)
        throw new Error(`unexpected ${options.method} ${options.path}`)
      },
    })
    await timeoutSend(h, 'cold send without baseline')
    expect(messagePosts).toBe(1)
    const unchanged = await h.module.maskSessions.get(SESSION_ID)
    expect(unchanged.status).toBe('ready')
    expect(unchanged.turnCount).toBe(0)
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'must stay blocked' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_uncertain' })
    expect(messagePosts).toBe(1)
    await h.module.maskSessions.get(SESSION_ID)
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'still blocked' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_uncertain' })
    expect(messagePosts).toBe(1)

    currentGet = baseSessionData({
      turn_count: 1,
      messages: [
        {
          role: 'assistant',
          content: 'cold send eventually completed',
          created_at: '2026-12-24T00:45:00.000Z',
        },
      ],
    })
    await h.module.maskSessions.get(SESSION_ID)
    const sent = await h.module.maskSessions.send(
      SESSION_ID,
      { content: 'after real progress' },
      context(),
    )
    expect(sent).toEqual({ type: 'reply', assistantReply: 'ok' })
    expect(messagePosts).toBe(2)
    await h.module.dispose()
  })

  it('successful mask send invalidates the stale cache so an old confirmed mask/turn is not next timeout progress', async () => {
    const firstMaskUrl = 'https://cdn.example.com/mask.png?X-Amz-Signature=old'
    const initialMessages = [
      {
        role: 'user',
        content: 'first request',
        created_at: '2026-12-24T00:40:30.000Z',
      },
      {
        role: 'assistant',
        content: 'prior confirmed',
        created_at: '2026-12-24T00:41:00.000Z',
      },
    ]
    const initial = baseSessionData({
      status: 'ready',
      turn_count: 1,
      messages: initialMessages,
    })
    let current = initial
    let messagePosts = 0
    const h = createHarness({
      root,
      workspace,
      home,
      maskSessionTimeoutMs: 1000,
      jsonHandler(options) {
        if (options.method === 'POST' && options.path === '/mesh/segment-mask/sessions') {
          return envelope(current)
        }
        if (options.method === 'GET') return envelope(current)
        if (options.path.endsWith('/messages')) {
          messagePosts += 1
          if (messagePosts === 1) {
            current = baseSessionData({
              status: 'awaiting_confirm',
              turn_count: 2,
              masks: [
                {
                  version: 1,
                  mask_url: firstMaskUrl,
                  prompt: 'first mask',
                  created_at: '2026-12-24T00:42:00.000Z',
                },
              ],
              messages: [
                ...initialMessages,
                {
                  role: 'assistant',
                  content: 'made first mask',
                  created_at: '2026-12-24T00:42:00.000Z',
                },
              ],
            })
            return envelope({
              type: 'mask',
              assistant_reply: 'made first mask',
              mask_version: 1,
              mask_url: firstMaskUrl,
            })
          }
          if (messagePosts === 2) {
            return new Promise(() => {
              // never settles: second timed-out billable send
            })
          }
          return envelope({ type: 'reply', assistant_reply: 'third allowed' })
        }
        throw new Error(`unexpected ${options.method} ${options.path}`)
      },
    })
    await h.module.maskSessions.open(
      { image: { kind: 'url', value: 'https://example.com/source.png' } },
      context(),
    )
    const first = await h.module.maskSessions.send(
      SESSION_ID,
      { content: 'produce mask 1' },
      context(),
    )
    expect(first.type).toBe('mask')
    expect(messagePosts).toBe(1)
    // No get between confirmed mask success and the next timed-out send.
    await timeoutSend(h, 'second ambiguous')
    expect(messagePosts).toBe(2)
    const firstGet = await h.module.maskSessions.get(SESSION_ID)
    expect(firstGet.status).toBe('awaiting_confirm')
    expect(firstGet.turnCount).toBe(2)
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'must stay blocked' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_uncertain' })
    expect(messagePosts).toBe(2)
    await h.module.maskSessions.get(SESSION_ID)
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'still blocked' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_uncertain' })
    expect(messagePosts).toBe(2)

    current = baseSessionData({
      ...current,
      status: 'awaiting_confirm',
      turn_count: 3,
      messages: [
        ...((current.messages as Array<Record<string, unknown>>) ?? []),
        {
          role: 'assistant',
          content: 'second send eventually completed',
          created_at: '2026-12-24T00:46:00.000Z',
        },
      ],
    })
    await h.module.maskSessions.get(SESSION_ID)
    const third = await h.module.maskSessions.send(
      SESSION_ID,
      { content: 'third allowed' },
      context(),
    )
    expect(third).toEqual({ type: 'reply', assistantReply: 'third allowed' })
    expect(messagePosts).toBe(3)
    await h.module.dispose()
  })

  it('does not treat a re-signed mask URL for the same version/prompt/createdAt as new mask progress', async () => {
    const oldMaskUrl = 'https://cdn.example.com/mask.png?X-Amz-Signature=old'
    const rotatedMaskUrl = 'https://cdn.example.com/mask.png?X-Amz-Signature=rotated'
    const mask = {
      version: 1,
      mask_url: oldMaskUrl,
      prompt: 'existing mask',
      created_at: '2026-12-24T00:42:00.000Z',
    }
    const initial = baseSessionData({
      status: 'awaiting_confirm',
      turn_count: 1,
      masks: [mask],
    })
    let currentGet = baseSessionData({
      ...initial,
      masks: [{ ...mask, mask_url: rotatedMaskUrl }],
    })
    let messagePosts = 0
    const h = createHarness({
      root,
      workspace,
      home,
      maskSessionTimeoutMs: 1000,
      jsonHandler(options) {
        if (options.method === 'POST' && options.path === '/mesh/segment-mask/sessions') {
          return envelope(initial)
        }
        if (options.method === 'GET') return envelope(currentGet)
        if (options.path.endsWith('/messages')) {
          messagePosts += 1
          if (messagePosts === 1) {
            return new Promise(() => {
              // never settles: timed-out billable send
            })
          }
          return envelope({ type: 'reply', assistant_reply: 'allowed' })
        }
        throw new Error(`unexpected ${options.method} ${options.path}`)
      },
    })
    await h.module.maskSessions.open(
      { image: { kind: 'url', value: 'https://example.com/source.png' } },
      context(),
    )
    await timeoutSend(h, 'ambiguous with old mask baseline')
    expect(messagePosts).toBe(1)
    const refreshed = await h.module.maskSessions.get(SESSION_ID)
    expect(refreshed.masks[0]?.maskUrl).toBe(rotatedMaskUrl)
    await expect(
      h.module.maskSessions.send(SESSION_ID, { content: 'must stay blocked' }, context()),
    ).rejects.toMatchObject({ code: 'tripo_session_uncertain' })
    expect(messagePosts).toBe(1)

    currentGet = baseSessionData({
      ...initial,
      turn_count: 2,
      masks: [
        mask,
        {
          version: 2,
          mask_url: 'https://cdn.example.com/mask2.png?X-Amz-Signature=new',
          prompt: 'new mask',
          created_at: '2026-12-24T00:47:00.000Z',
        },
      ],
    })
    await h.module.maskSessions.get(SESSION_ID)
    const sent = await h.module.maskSessions.send(
      SESSION_ID,
      { content: 'after new mask' },
      context(),
    )
    expect(sent).toEqual({ type: 'reply', assistantReply: 'allowed' })
    expect(messagePosts).toBe(2)
    await h.module.dispose()
  })
})
