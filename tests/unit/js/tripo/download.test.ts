import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTripoModule } from '../../../../runtime/tripo/index.js'
import type {
  TripoModuleOptions,
  TripoModuleRequestClient,
  TripoModuleTransportFactory,
} from '../../../../runtime/tripo/index.js'
import type {
  TripoCredentialVault,
  TripoStoredCredential,
} from '../../../../runtime/tripo/credential-vault.js'
import type { TripoFilesUploader } from '../../../../runtime/tripo/inputs.js'
import { createTripoDownloader } from '../../../../runtime/tripo/download.js'
import type { TripoDownloaderOptions } from '../../../../runtime/tripo/download.js'
import {
  buildArtifactRelativePath,
  sanitizeArtifactFilename,
} from '../../../../runtime/tripo/download.js'
import { extractTripoTaskResult, selectTripoOutput } from '../../../../runtime/tripo/results.js'
import type {
  TripoExtractedArtifact,
  TripoExtractedResult,
} from '../../../../runtime/tripo/results.js'
import type { TripoClock } from '../../../../runtime/tripo/reconciler.js'
import { createTripoTaskStore } from '../../../../runtime/tripo/store.js'
import type { TripoTaskRecord, TripoTaskStore } from '../../../../runtime/tripo/store.js'
import type { TripoSubmitClientBundle } from '../../../../runtime/tripo/tasks.js'
import type { TripoRequestOptions } from '../../../../runtime/tripo/transport.js'
import type { TripoCapabilityId, TripoTaskView } from '../../../../runtime/tripo/types.js'

const KEY = 'tsk_live_download_test_secret_123456'
const SIGNATURE_SECRET = 'download-signed-secret-value'
const SOURCE_ID = '123e4567-e89b-42d3-a456-426614174000'
const ORACLE_PATH = path.resolve(process.cwd(), 'tests/fixtures/tripo/official-oracle.json')
const RESPONSES_DIR = path.resolve(process.cwd(), 'tests/fixtures/tripo/responses')

interface OracleCapability {
  id: string
  outcome: {
    kind: 'files' | 'data' | 'files-and-data' | 'none'
    files: Array<{
      role: string
      selector: string
      required: boolean
      extensions?: string[]
      basename?: string
      allowNoExtension?: boolean
      preserveAsIs?: boolean
    }>
    data: Array<{
      field: string
      selector: string
      required: boolean
      type: string
      values?: string[]
    }>
  }
}

interface Oracle {
  capabilities: Record<string, OracleCapability>
}

interface Fixture {
  code: number
  data: Record<string, unknown>
}

function loadOracle(): Oracle {
  return JSON.parse(fs.readFileSync(ORACLE_PATH, 'utf8')) as Oracle
}

function loadFixture(capability: string): Fixture {
  return JSON.parse(
    fs.readFileSync(path.join(RESPONSES_DIR, `${capability}.json`), 'utf8'),
  ) as Fixture
}

function expectedArtifacts(
  cap: OracleCapability,
  fixture: Fixture,
): Array<{ role: string; url: string; required: boolean }> {
  const out: Array<{ role: string; url: string; required: boolean }> = []
  for (const file of cap.outcome.files) {
    const value = selectTripoOutput(fixture.data, file.selector)
    if (typeof value === 'string' && /^https?:\/\//.test(value)) {
      out.push({ role: file.role, url: value, required: file.required })
    }
  }
  return out
}

function expectedData(cap: OracleCapability, fixture: Fixture): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const item of cap.outcome.data) {
    const value = selectTripoOutput(fixture.data, item.selector)
    if (value !== undefined) out[item.field] = value
  }
  return out
}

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

function createFakeFiles(): TripoFilesUploader {
  return {
    async upload() {
      return {
        fileToken: 'file_uploaded123',
        kind: 'model',
        format: 'glb',
        size: 1,
        mode: 'multipart',
      }
    },
  }
}

interface FetchCall {
  url: string
  init?: RequestInit
}

type FetchHandler = (url: string, init?: RequestInit) => Response | Promise<Response>

function createFetchMock(handler: FetchHandler): {
  fetchImpl: typeof fetch
  calls: FetchCall[]
} {
  const calls: FetchCall[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push({ url, ...(init ? { init } : {}) })
    return handler(url, init)
  }) as typeof fetch
  return { fetchImpl, calls }
}

function responseFor(content: Buffer, status = 200): Response {
  return new Response(new Uint8Array(content), {
    status,
    headers: { 'content-type': 'application/octet-stream' },
  })
}

function makeArtifact(overrides: Partial<TripoExtractedArtifact> = {}): TripoExtractedArtifact {
  return {
    role: 'model',
    url: 'https://cdn.example.com/output/model.glb',
    required: true,
    extensions: ['.glb', '.fbx'],
    basename: 'model',
    ...overrides,
  }
}

interface FakeClock extends TripoClock {
  advanceNext(): Promise<void>
  pendingCount(): number
}

function createFakeClock(): FakeClock {
  let now = 0
  let nextId = 1
  const timers = new Map<number, { due: number; handler: () => void }>()
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 3; i += 1) {
      await Promise.resolve()
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  return {
    now: () => now,
    setTimeout(handler, timeoutMs) {
      const id = nextId
      nextId += 1
      timers.set(id, { due: now + timeoutMs, handler })
      return id
    },
    clearTimeout(handle) {
      timers.delete(handle as number)
    },
    pendingCount: () => timers.size,
    async advanceNext() {
      let best: [number, { due: number; handler: () => void }] | null = null
      for (const entry of timers.entries()) {
        if (!best || entry[1].due < best[1].due) best = entry
      }
      if (!best) throw new Error('no timer')
      timers.delete(best[0])
      now = best[1].due
      best[1].handler()
      await flush()
    },
  }
}

function baseRecord(
  capability: TripoCapabilityId,
  localRef: string,
  overrides: Partial<TripoTaskRecord> = {},
): TripoTaskRecord {
  const iso = '2026-12-23T00:00:00.000Z'
  return {
    schemaVersion: 1,
    localRef,
    remoteTaskId: SOURCE_ID,
    capability,
    createdAt: iso,
    updatedAt: iso,
    pollWindowStartedAt: 1700000000000,
    remoteStatus: 'success',
    outcomeKind: 'files',
    outputDir: workspace,
    stagingDir: path.join(workspace, '.tripo-staging', localRef),
    finalDir: path.join(workspace, `tripo-${localRef.slice(0, 8)}`),
    localStatus: 'pending_download',
    publication: null,
    ...overrides,
  }
}

function makeDownloader(options: {
  store: TripoTaskStore
  fixture: Fixture
  fetchImpl: typeof fetch
  getClientCalls?: Array<TripoRequestOptions>
}): ReturnType<typeof createTripoDownloader> {
  const client = {
    async requestJson<T = unknown>(requestOptions: TripoRequestOptions): Promise<T> {
      options.getClientCalls?.push(requestOptions)
      return options.fixture as unknown as T
    },
  }
  const bundle = {
    client,
    apiKey: KEY,
    files: createFakeFiles(),
  } as unknown as TripoSubmitClientBundle
  const downloaderOptions: TripoDownloaderOptions = {
    store: options.store,
    getClient: async () => bundle,
    fetch: options.fetchImpl,
    now: () => 1_700_000_000_000,
  }
  return createTripoDownloader(downloaderOptions)
}

let root: string
let workspace: string
let home: string

function listFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFilesRecursive(full))
    else out.push(full)
  }
  return out
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-download-'))
  workspace = path.join(root, 'workspace')
  home = path.join(root, 'profile-home')
  fs.mkdirSync(workspace)
  fs.mkdirSync(home)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('Tripo results extraction: all 20 official capabilities', () => {
  it('maps every manifest selector to exact roles, required/optional flags, files/data/mixed outcomes', () => {
    const oracle = loadOracle()
    const capabilities = Object.keys(oracle.capabilities)
    expect(capabilities).toHaveLength(20)
    for (const capability of capabilities) {
      const cap = oracle.capabilities[capability]
      const fixture = loadFixture(capability)
      const extracted: TripoExtractedResult = extractTripoTaskResult(
        capability as TripoCapabilityId,
        fixture,
      )
      expect(extracted.capability).toBe(capability)
      expect(extracted.outcomeKind).toBe(cap.outcome.kind)
      expect(extracted.filesExpired).toBe(fixture.data.files_expired === true)
      expect(extracted.missingRequired).toEqual([])
      const expected = expectedArtifacts(cap, fixture)
      // Exact role/url/required mapping, including optional rendered_image/uv_render
      // and generated_image selectors; never merely a non-empty check.
      expect(
        extracted.artifacts.map((artifact) => ({
          role: artifact.role,
          url: artifact.url,
          required: artifact.required,
        })),
      ).toEqual(expected)
      for (const artifact of extracted.artifacts) {
        const spec = cap.outcome.files.find((file) => file.role === artifact.role)
        expect(spec).toBeTruthy()
        expect(artifact.extensions).toEqual(spec?.extensions)
        expect(artifact.basename).toBe(spec?.basename)
      }
      const oracleData = expectedData(cap, fixture)
      if (Object.keys(oracleData).length === 0) {
        expect(extracted.data).toBeUndefined()
      } else {
        expect(extracted.data).toEqual(oracleData)
      }
      if (extracted.data !== undefined) {
        const allowedFields = new Set(cap.outcome.data.map((item) => item.field))
        expect(
          Object.keys(extracted.data as Record<string, unknown>).every((key) =>
            allowedFields.has(key),
          ),
        ).toBe(true)
      }
    }
  })

  it('explicitly covers key official shapes from fixtures', () => {
    // text/image generation generated_image_url
    const textToImage = extractTripoTaskResult('text_to_image', loadFixture('text_to_image'))
    expect(textToImage.artifacts).toEqual([
      expect.objectContaining({
        role: 'generated_image',
        required: true,
        url: 'https://cdn.tripo3d.ai/output/image.png',
      }),
    ])
    const imageToImage = extractTripoTaskResult('image_to_image', loadFixture('image_to_image'))
    expect(imageToImage.artifacts.map((entry) => entry.role)).toEqual(['generated_image'])
    const textToModel = extractTripoTaskResult('text_to_model', loadFixture('text_to_model'))
    expect(textToModel.artifacts.map((entry) => [entry.role, entry.required])).toEqual([
      ['model', true],
      ['rendered_image', true],
      ['generated_image', false],
    ])

    // Four nested view URLs
    for (const capability of ['image_to_multiview', 'edit_multiview'] as const) {
      const extracted = extractTripoTaskResult(capability, loadFixture(capability))
      expect(extracted.artifacts.map((entry) => [entry.role, entry.url])).toEqual([
        ['front_view', expect.stringContaining('front')],
        ['left_view', expect.stringContaining('left')],
        ['back_view', expect.stringContaining('back')],
        ['right_view', expect.stringContaining('right')],
      ])
      expect(extracted.artifacts.every((entry) => entry.required)).toBe(true)
    }

    // Pure data rig-check
    const rigCheck = extractTripoTaskResult('rig_check', loadFixture('rig_check'))
    expect(rigCheck.artifacts).toEqual([])
    expect(rigCheck.outcomeKind).toBe('data')
    expect(rigCheck.data).toEqual({ riggable: true, rig_type: 'biped' })

    // Print autofix with model (optional file + data), and without model (pure data)
    const printWithModel = extractTripoTaskResult('print_autofix', loadFixture('print_autofix'))
    expect(printWithModel.outcomeKind).toBe('files-and-data')
    expect(printWithModel.artifacts.map((entry) => [entry.role, entry.required])).toEqual([
      ['model', false],
    ])
    expect(printWithModel.data).toEqual({
      watertight: true,
      non_manifold: 0,
      thinwall_ratio: 0.000005,
    })
    const noModel = loadFixture('print_autofix')
    delete (noModel.data.output as Record<string, unknown>).model_url
    const printWithoutModel = extractTripoTaskResult('print_autofix', noModel)
    expect(printWithoutModel.artifacts).toEqual([])
    expect(printWithoutModel.missingRequired).toEqual([])
    expect(printWithoutModel.data).toEqual(printWithModel.data)

    // Convert zip preserved as-is
    const convert = extractTripoTaskResult('convert_model', loadFixture('convert_model'))
    expect(convert.artifacts[0]).toMatchObject({
      role: 'model',
      required: true,
      preserveAsIs: true,
      extensions: expect.arrayContaining(['.zip']),
    })
    expect(convert.artifacts[0].url).toMatch(/\.zip$/)
    expect(convert.artifacts[1]).toMatchObject({ role: 'rendered_image', required: false })

    // Mesh/UV model + optional uv_render
    const meshUv = extractTripoTaskResult('mesh_uv', loadFixture('mesh_uv'))
    expect(meshUv.artifacts.map((entry) => [entry.role, entry.required])).toEqual([
      ['model', true],
      ['uv_render', false],
    ])

    // Smart segmentation mask + seg_model and whitelisted data
    const smart = extractTripoTaskResult('mesh_smartsegment', loadFixture('mesh_smartsegment'))
    expect(smart.artifacts.map((entry) => [entry.role, entry.required])).toEqual([
      ['mask', true],
      ['seg_model', true],
    ])
    expect(smart.data).toEqual({
      prompt: 'head, body, left arm, right arm, legs',
      seg_task_id: 'b6af63be-30d8-4cc0-b8d8-79be093e0123',
      model_task_id: 'c6af63be-30d8-4cc0-b8d8-79be093e0456',
    })

    // Post-processing optional rendered_image_url
    for (const capability of [
      'texture_model',
      'convert_model',
      'import_model',
      'mesh_segment',
      'mesh_complete',
      'mesh_decimate',
    ] as const) {
      const extracted = extractTripoTaskResult(capability, loadFixture(capability))
      expect(
        extracted.artifacts.some(
          (entry) => entry.role === 'rendered_image' && entry.required === false,
        ),
      ).toBe(true)
    }

    // Optional artifact omitted from response is not required and not invented.
    const textureNoPreview = loadFixture('texture_model')
    delete (textureNoPreview.data.output as Record<string, unknown>).rendered_image_url
    const withoutPreview = extractTripoTaskResult('texture_model', textureNoPreview)
    expect(withoutPreview.artifacts.map((entry) => entry.role)).toEqual(['model'])
    expect(withoutPreview.missingRequired).toEqual([])
  })
})

describe('Tripo downloader streaming validation and publication', () => {
  it('downloads a success fixture immediately through the 3.3 port without waiting for another timer', async () => {
    const fixture = loadFixture('text_to_model')
    const output = fixture.data.output as Record<string, unknown>
    const signedUrls = new Map<string, string>()
    for (const key of Object.keys(output)) {
      const original = output[key]
      if (typeof original === 'string' && original.startsWith('https://')) {
        const signed = `${original}?X-Amz-Signature=${SIGNATURE_SECRET}-${key}`
        output[key] = signed
        signedUrls.set(signed, key)
      }
    }
    const contents = new Map<string, Buffer>()
    const fetchMock = createFetchMock((url) => {
      const key = signedUrls.get(url) ?? 'artifact'
      const bytes = Buffer.from(`streamed-model-bytes-${key}-${'x'.repeat(128)}`)
      contents.set(url, bytes)
      return responseFor(bytes)
    })
    const store = createTripoTaskStore(home)
    const localRef = 'dl_success'
    await store.write(
      baseRecord('text_to_model', localRef, {
        remoteTaskId: SOURCE_ID,
        remoteStatus: 'queued',
        localStatus: null,
        outcomeKind: 'files',
      }),
    )
    const client: TripoModuleRequestClient = {
      async requestJson<T = unknown>(options: TripoRequestOptions): Promise<T> {
        if (options.path === '/tasks/list') {
          return {
            tasks: {
              [SOURCE_ID]: { task_id: SOURCE_ID, status: 'success', progress: 100 },
            },
            missed: [],
          } as unknown as T
        }
        if (options.path === `/tasks/${SOURCE_ID}`) {
          return fixture as unknown as T
        }
        throw new Error(`unexpected path ${options.path}`)
      },
    }
    const clock = createFakeClock()
    const moduleOptions: TripoModuleOptions = {
      home,
      env: { TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' },
      vault: createFakeVault(),
      store,
      files: createFakeFiles(),
      transportFactory: (() => client) as unknown as TripoModuleTransportFactory,
      clock,
      random: () => 0.5,
      downloadFetch: fetchMock.fetchImpl,
    }
    const module = createTripoModule(moduleOptions)
    await module.start()
    expect(fetchMock.calls).toEqual([])
    await clock.advanceNext()
    // Success was observed and the real downloader completed in the same cycle,
    // before any next timer fires.
    const record = await store.read(localRef)
    expect(record?.remoteStatus).toBe('success')
    expect(record?.localStatus).toBe('stored')
    expect(record?.publication?.state).toBe('stored')
    expect(record?.publication?.targetDir).toBe(record?.finalDir)
    const expected = record?.publication?.expected ?? []
    expect(expected.map((entry) => entry.role).sort()).toEqual([
      'generated_image',
      'model',
      'rendered_image',
    ])
    expect(fetchMock.calls).toHaveLength(3)
    for (const call of fetchMock.calls) {
      expect(call.init?.headers).toBeUndefined()
      expect(call.url).toContain('X-Amz-Signature=')
    }
    for (const entry of expected) {
      const file = path.join(record!.publication!.targetDir, entry.relativePath)
      const bytes = fs.readFileSync(file)
      expect(bytes.length).toBe(entry.bytes)
      expect(sha256(bytes)).toBe(entry.sha256)
    }
    // No URLs/secrets in persisted JSON; no model copies under profile home.
    const recordPath = path.join(home, 'state', 'tripo', 'tasks', `${localRef}.json`)
    const raw = fs.readFileSync(recordPath, 'utf8')
    expect(raw).not.toContain(KEY)
    expect(raw).not.toContain(SIGNATURE_SECRET)
    expect(raw).not.toContain('X-Amz-Signature')
    expect(listFilesRecursive(home)).toEqual([recordPath])
    const view: TripoTaskView = await module.task(localRef)
    expect(view.localStatus).toBe('stored')
    expect(view.result?.artifacts).toHaveLength(3)
    expect(JSON.stringify(view)).not.toContain(SIGNATURE_SECRET)
    expect(clock.pendingCount()).toBeGreaterThan(0)
    await module.dispose()
  })

  it('streams chunks, validates exact bytes/sha256 and preserves convert zip bytes as-is', async () => {
    for (const capability of ['text_to_model', 'convert_model'] as const) {
      fs.rmSync(home, { recursive: true, force: true })
      fs.mkdirSync(home)
      const fixture = loadFixture(capability)
      const cap = loadOracle().capabilities[capability]
      const expectedUrlEntries = expectedArtifacts(cap, fixture)
      const bytesByUrl = new Map<string, Buffer>()
      const fetchMock = createFetchMock((url) => {
        const content =
          capability === 'convert_model' && url.includes('.zip')
            ? Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8, 9])
            : Buffer.from(`chunked-${capability}-${url.split('/').pop()}-${'y'.repeat(64)}`)
        bytesByUrl.set(url, content)
        // Construct a chunked ReadableStream response.
        const mid = Math.floor(content.length / 2)
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(content.subarray(0, mid)))
            controller.enqueue(new Uint8Array(content.subarray(mid)))
            controller.close()
          },
        })
        return new Response(stream, { status: 200 })
      })
      const store = createTripoTaskStore(home)
      const localRef = `dl_${capability}`
      await store.write(
        baseRecord(capability, localRef, {
          remoteStatus: 'success',
          localStatus: 'pending_download',
          outcomeKind: cap.outcome.kind,
        }),
      )
      const getClientCalls: TripoRequestOptions[] = []
      const downloader = makeDownloader({
        store,
        fixture,
        fetchImpl: fetchMock.fetchImpl,
        getClientCalls,
      })
      await downloader.requestDownload(localRef)
      const record = await store.read(localRef)
      expect(record?.localStatus).toBe('stored')
      expect(getClientCalls).toHaveLength(1)
      expect(getClientCalls[0]).toMatchObject({
        method: 'GET',
        path: `/tasks/${SOURCE_ID}`,
        safetyClass: 'safe-read',
      })
      expect(record?.publication?.state).toBe('stored')
      expect(record?.publication?.expected.map((entry) => entry.role)).toEqual(
        expectedUrlEntries.map((entry) => entry.role),
      )
      for (const entry of record?.publication?.expected ?? []) {
        const bytes = fs.readFileSync(path.join(record!.publication!.targetDir, entry.relativePath))
        expect(bytes.length).toBe(entry.bytes)
        expect(sha256(bytes)).toBe(entry.sha256)
      }
      if (capability === 'convert_model') {
        const model = record?.publication?.expected.find((entry) => entry.role === 'model')
        expect(model?.relativePath).toBe('model.zip')
        const bytes = fs.readFileSync(
          path.join(record!.publication!.targetDir, model!.relativePath),
        )
        expect([...bytes.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04])
      }
      const raw = fs.readFileSync(
        path.join(home, 'state', 'tripo', 'tasks', `${localRef}.json`),
        'utf8',
      )
      expect(raw).not.toContain('https://')
      expect(raw).not.toContain(KEY)
    }
  })

  it('completes pure data and print check-only inline without files, but stores print repair with model + data', async () => {
    // rig_check pure data
    const rigFixture = loadFixture('rig_check')
    const rigFetch = createFetchMock(() => {
      throw new Error('data-only task must not fetch files')
    })
    const rigStore = createTripoTaskStore(home)
    await rigStore.write(
      baseRecord('rig_check', 'dl_rig', {
        outcomeKind: 'data',
        localStatus: 'pending_download',
      }),
    )
    const rigDownloader = makeDownloader({
      store: rigStore,
      fixture: rigFixture,
      fetchImpl: rigFetch.fetchImpl,
    })
    await rigDownloader.requestDownload('dl_rig')
    const rigRecord = await rigStore.read('dl_rig')
    expect(rigRecord?.localStatus).toBe('completed_inline')
    expect(rigRecord?.inlineData).toEqual({ riggable: true, rig_type: 'biped' })
    expect(rigRecord?.publication).toBeNull()
    expect(fs.existsSync(rigRecord!.finalDir)).toBe(false)
    expect(rigFetch.calls).toEqual([])

    // print_autofix check-only (no model_url)
    fs.rmSync(home, { recursive: true, force: true })
    fs.mkdirSync(home)
    const noModelFixture = loadFixture('print_autofix')
    delete (noModelFixture.data.output as Record<string, unknown>).model_url
    const checkFetch = createFetchMock(() => {
      throw new Error('print check-only must not fetch files')
    })
    const checkStore = createTripoTaskStore(home)
    await checkStore.write(
      baseRecord('print_autofix', 'dl_print_check', {
        outcomeKind: 'files-and-data',
      }),
    )
    const checkDownloader = makeDownloader({
      store: checkStore,
      fixture: noModelFixture,
      fetchImpl: checkFetch.fetchImpl,
    })
    await checkDownloader.requestDownload('dl_print_check')
    const checkRecord = await checkStore.read('dl_print_check')
    expect(checkRecord?.localStatus).toBe('completed_inline')
    expect(checkRecord?.publication).toBeNull()
    expect(checkRecord?.inlineData).toEqual({
      watertight: true,
      non_manifold: 0,
      thinwall_ratio: 0.000005,
    })
    expect(fs.existsSync(checkRecord!.finalDir)).toBe(false)
    expect(checkFetch.calls).toEqual([])

    // print_autofix repair with model + printable data
    const repairFixture = loadFixture('print_autofix')
    const repairBytes = Buffer.from('repaired-binary-model')
    const repairFetch = createFetchMock(() => responseFor(repairBytes))
    const repairStore = createTripoTaskStore(home)
    await repairStore.write(
      baseRecord('print_autofix', 'dl_print_repair', {
        outcomeKind: 'files-and-data',
      }),
    )
    const repairDownloader = makeDownloader({
      store: repairStore,
      fixture: repairFixture,
      fetchImpl: repairFetch.fetchImpl,
    })
    await repairDownloader.requestDownload('dl_print_repair')
    const repairRecord = await repairStore.read('dl_print_repair')
    expect(repairRecord?.localStatus).toBe('stored')
    expect(repairRecord?.publication?.state).toBe('stored')
    expect(repairRecord?.publication?.expected).toEqual([
      {
        role: 'model',
        relativePath: 'model.glb',
        bytes: repairBytes.length,
        sha256: sha256(repairBytes),
      },
    ])
    expect(repairRecord?.inlineData).toEqual(checkRecord?.inlineData)
    expect(
      fs.readFileSync(path.join(repairRecord!.publication!.targetDir, 'model.glb')).toString(),
    ).toBe('repaired-binary-model')
  })

  it('distinguishes expired required artifacts from no-required-artifact success', async () => {
    const expiredFixture = loadFixture('mesh_segment')
    expiredFixture.data.files_expired = true
    const expiredFetch = createFetchMock(() => {
      throw new Error('expired result must not download files')
    })
    const store = createTripoTaskStore(home)
    await store.write(
      baseRecord('mesh_segment', 'dl_expired', {
        outcomeKind: 'files-and-data',
      }),
    )
    const downloader = makeDownloader({
      store,
      fixture: expiredFixture,
      fetchImpl: expiredFetch.fetchImpl,
    })
    await downloader.requestDownload('dl_expired')
    const expired = await store.read('dl_expired')
    expect(expired?.localStatus).toBe('expired')
    expect(expired?.publication).toBeNull()
    expect(expired?.error).toMatchObject({
      code: 'tripo_output_expired',
      retryable: false,
    })
    expect(fs.existsSync(expired!.finalDir)).toBe(false)
    expect(expiredFetch.calls).toEqual([])

    // Missing required model_url without files_expired -> still expired, not completed_inline.
    const missingFixture = loadFixture('text_to_model')
    delete (missingFixture.data.output as Record<string, unknown>).model_url
    const missingStore = createTripoTaskStore(home)
    await missingStore.write(
      baseRecord('text_to_model', 'dl_missing_required', {
        outcomeKind: 'files',
      }),
    )
    const missingDownloader = makeDownloader({
      store: missingStore,
      fixture: missingFixture,
      fetchImpl: expiredFetch.fetchImpl,
    })
    await missingDownloader.requestDownload('dl_missing_required')
    const missing = await missingStore.read('dl_missing_required')
    expect(missing?.localStatus).toBe('expired')
    expect(missing?.error?.code).toBe('tripo_output_expired')

    // Mixed expired result still keeps whitelisted inline data.
    const mixedFixture = loadFixture('print_autofix')
    mixedFixture.data.files_expired = true
    const mixedStore = createTripoTaskStore(home)
    await mixedStore.write(
      baseRecord('print_autofix', 'dl_mixed_expired', {
        outcomeKind: 'files-and-data',
      }),
    )
    const mixedDownloader = makeDownloader({
      store: mixedStore,
      fixture: mixedFixture,
      fetchImpl: expiredFetch.fetchImpl,
    })
    await mixedDownloader.requestDownload('dl_mixed_expired')
    const mixed = await mixedStore.read('dl_mixed_expired')
    expect(mixed?.localStatus).toBe('expired')
    expect(mixed?.inlineData).toEqual({
      watertight: true,
      non_manifold: 0,
      thinwall_ratio: 0.000005,
    })
  })
})

describe('Tripo downloader failures, retries and target safety', () => {
  it('verifies declared Content-Length for unencoded responses and ignores decoding/absent lengths', async () => {
    const fixture = loadFixture('rig_model')
    const body = Buffer.from('declared-length-artifact-body')
    const cases: Array<[string, HeadersInit, boolean]> = [
      ['equal', { 'content-length': String(body.length) }, true],
      ['truncated', { 'content-length': String(body.length + 5) }, false],
      ['oversized', { 'content-length': String(body.length - 1) }, false],
      ['missing', {}, true],
      ['identity', { 'content-encoding': 'identity', 'content-length': String(body.length) }, true],
      [
        'identity-mismatch',
        { 'content-encoding': 'identity', 'content-length': String(body.length + 2) },
        false,
      ],
      ['gzip', { 'content-encoding': 'gzip', 'content-length': String(body.length + 9) }, true],
      ['br', { 'content-encoding': 'br', 'content-length': String(body.length + 9) }, true],
      ['invalid-length', { 'content-length': 'not-a-number' }, true],
    ]
    for (const [index, [name, headers, shouldStore]] of cases.entries()) {
      const store = createTripoTaskStore(home)
      const localRef = `len${index}case`
      await store.write(
        baseRecord('rig_model', localRef, {
          outcomeKind: 'files-and-data',
        }),
      )
      const fetchMock = createFetchMock(
        () => new Response(new Uint8Array(body), { status: 200, headers }),
      )
      const downloader = makeDownloader({
        store,
        fixture,
        fetchImpl: fetchMock.fetchImpl,
      })
      await downloader.requestDownload(localRef)
      const record = await store.read(localRef)
      if (shouldStore) {
        expect(record?.localStatus, name).toBe('stored')
        expect(record?.publication?.state).toBe('stored')
        const [entry] = record?.publication?.expected ?? []
        expect(entry?.bytes).toBe(body.length)
        expect(entry?.sha256).toBe(sha256(body))
        expect(
          fs.readFileSync(path.join(record!.publication!.targetDir, entry!.relativePath)),
        ).toEqual(body)
      } else {
        expect(record?.localStatus, name).toBe('download_failed')
        expect(record?.error).toMatchObject({
          code: 'tripo_download_failed',
          retryable: true,
        })
        expect(record?.publication).toBeNull()
        expect(fs.existsSync(record!.finalDir)).toBe(false)
        expect(fs.existsSync(record!.stagingDir)).toBe(false)
        expect(listFilesRecursive(workspace).filter((file) => file.endsWith('.partial'))).toEqual(
          [],
        )
      }
    }
  })

  it('retries a truncated single artifact with matching Content-Length and publishes only on success', async () => {
    const fixture = loadFixture('rig_model')
    const body = Buffer.from('single-truncated-artifact')
    const localRef = 'lenretry'
    const store = createTripoTaskStore(home)
    await store.write(baseRecord('rig_model', localRef, { outcomeKind: 'files-and-data' }))
    let mode: 'truncated' | 'ok' = 'truncated'
    const fetchMock = createFetchMock(
      () =>
        new Response(new Uint8Array(body), {
          status: 200,
          headers: {
            'content-length': String(mode === 'truncated' ? body.length + 4 : body.length),
          },
        }),
    )
    const downloader = makeDownloader({ store, fixture, fetchImpl: fetchMock.fetchImpl })
    await downloader.requestDownload(localRef)
    const failed = await store.read(localRef)
    expect(failed?.localStatus).toBe('download_failed')
    expect(failed?.error).toMatchObject({ code: 'tripo_download_failed', retryable: true })
    expect(failed?.publication).toBeNull()
    expect(fs.existsSync(failed!.finalDir)).toBe(false)
    expect(fs.existsSync(failed!.stagingDir)).toBe(false)

    mode = 'ok'
    await downloader.requestDownload(localRef)
    const stored = await store.read(localRef)
    expect(stored?.localStatus).toBe('stored')
    expect(stored?.publication?.state).toBe('stored')
    expect(fs.existsSync(stored!.finalDir)).toBe(true)
    const [entry] = stored?.publication?.expected ?? []
    expect(fs.readFileSync(path.join(stored!.publication!.targetDir, entry!.relativePath))).toEqual(
      body,
    )
  })

  it('fails multi-file download when the second artifact is truncated and publishes on a matching retry', async () => {
    const fixture = loadFixture('text_to_model')
    const cap = loadOracle().capabilities.text_to_model
    const expected = expectedArtifacts(cap, fixture)
    expect(expected).toHaveLength(3)
    const localRef = 'lenmulti'
    const store = createTripoTaskStore(home)
    await store.write(baseRecord('text_to_model', localRef, { outcomeKind: 'files' }))
    let truncateSecond = true
    const fetchMock = createFetchMock((url) => {
      const index = expected.findIndex((entry) => entry.url === url)
      const bytes = Buffer.from(`multi-length-${index}-${url}`)
      const declared =
        index === 1 && truncateSecond ? String(bytes.length + 3) : String(bytes.length)
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { 'content-length': declared },
      })
    })
    const downloader = makeDownloader({ store, fixture, fetchImpl: fetchMock.fetchImpl })
    await downloader.requestDownload(localRef)
    const failed = await store.read(localRef)
    expect(failed?.localStatus).toBe('download_failed')
    expect(failed?.error).toMatchObject({ code: 'tripo_download_failed', retryable: true })
    expect(failed?.publication).toBeNull()
    expect(fs.existsSync(failed!.finalDir)).toBe(false)
    expect(fs.existsSync(failed!.stagingDir)).toBe(false)
    expect(listFilesRecursive(workspace).filter((file) => file.endsWith('.partial'))).toEqual([])

    truncateSecond = false
    await downloader.requestDownload(localRef)
    const stored = await store.read(localRef)
    expect(stored?.localStatus).toBe('stored')
    expect(stored?.publication?.state).toBe('stored')
    const files = listFilesRecursive(stored!.publication!.targetDir)
    expect(files).toHaveLength(3)
    for (const entry of stored!.publication!.expected) {
      const bytes = fs.readFileSync(path.join(stored!.publication!.targetDir, entry.relativePath))
      expect(bytes.length).toBe(entry.bytes)
      expect(sha256(bytes)).toBe(entry.sha256)
    }
  })

  it('fails download_failed on second artifact network error and retries with fresh URL to stored', async () => {
    const fixture = loadFixture('text_to_model')
    const cap = loadOracle().capabilities.text_to_model
    const expected = expectedArtifacts(cap, fixture)
    expect(expected).toHaveLength(3)
    let failSecond = true
    const fetchMock = createFetchMock((url) => {
      if (failSecond && url === expected[1].url) {
        throw new Error('network down')
      }
      return responseFor(Buffer.from(`retry-bytes-${url}`))
    })
    const store = createTripoTaskStore(home)
    await store.write(baseRecord('text_to_model', 'dl_retry_net', { outcomeKind: 'files' }))
    const getCalls: TripoRequestOptions[] = []
    const downloader = makeDownloader({
      store,
      fixture,
      fetchImpl: fetchMock.fetchImpl,
      getClientCalls: getCalls,
    })
    await downloader.requestDownload('dl_retry_net')
    const failed = await store.read('dl_retry_net')
    expect(failed?.localStatus).toBe('download_failed')
    expect(failed?.publication).toBeNull()
    expect(failed?.error).toMatchObject({
      code: 'tripo_download_failed',
      retryable: true,
      details: { reason: 'network' },
    })
    expect(fs.existsSync(failed!.finalDir)).toBe(false)
    expect(listFilesRecursive(failed!.stagingDir)).toEqual([])

    // Retry refreshes the task URL list via GET and succeeds atomically.
    failSecond = false
    await downloader.requestDownload('dl_retry_net')
    const stored = await store.read('dl_retry_net')
    expect(stored?.localStatus).toBe('stored')
    expect(stored?.publication?.state).toBe('stored')
    expect(getCalls).toHaveLength(2)
    expect(
      getCalls.every((call) => call.method === 'GET' && call.path === `/tasks/${SOURCE_ID}`),
    ).toBe(true)
    const files = listFilesRecursive(stored!.publication!.targetDir)
    expect(files).toHaveLength(3)
    for (const entry of stored!.publication!.expected) {
      const bytes = fs.readFileSync(path.join(stored!.publication!.targetDir, entry.relativePath))
      expect(entry.bytes).toBe(bytes.length)
      expect(entry.sha256).toBe(sha256(bytes))
    }
  })

  it('fails download_failed on second artifact disk write error and keeps final absent', async () => {
    const fixture = loadFixture('text_to_model')
    const cap = loadOracle().capabilities.text_to_model
    const expected = expectedArtifacts(cap, fixture)
    const store = createTripoTaskStore(home)
    const localRef = 'dl_retry_disk'
    await store.write(baseRecord('text_to_model', localRef, { outcomeKind: 'files' }))
    const record = await store.read(localRef)
    const stagingPath = record!.stagingDir
    const fetchMock = createFetchMock((url) => {
      if (url === expected[1].url) {
        // Pre-create the partial target as a directory to force a disk write failure.
        const relative = 'rendered_image.png.partial'
        fs.mkdirSync(path.join(stagingPath, relative), { recursive: true })
      }
      return responseFor(Buffer.from(`disk-retry-${url}`))
    })
    const downloader = makeDownloader({
      store,
      fixture,
      fetchImpl: fetchMock.fetchImpl,
    })
    await downloader.requestDownload(localRef)
    const failed = await store.read(localRef)
    expect(failed?.localStatus).toBe('download_failed')
    expect(failed?.publication).toBeNull()
    expect(failed?.error).toMatchObject({
      code: 'tripo_download_failed',
      retryable: true,
      details: { reason: 'write' },
    })
    expect(fs.existsSync(failed!.finalDir)).toBe(false)
    // Next retry clears its own staging and publishes cleanly.
    const retryFetch = createFetchMock((url) => responseFor(Buffer.from(`disk-ok-${url}`)))
    const retryDownloader = makeDownloader({
      store,
      fixture,
      fetchImpl: retryFetch.fetchImpl,
    })
    await retryDownloader.requestDownload(localRef)
    expect((await store.read(localRef))?.localStatus).toBe('stored')
    expect(fs.existsSync((await store.read(localRef))!.finalDir)).toBe(true)
  })

  it('fails download_failed on publication rename error, leaves no half final, and retries with fresh URL', async () => {
    const fixture = loadFixture('text_to_model')
    const store = createTripoTaskStore(home)
    const localRef = 'dl_rename_fail'
    await store.write(baseRecord('text_to_model', localRef, { outcomeKind: 'files' }))
    const record = await store.read(localRef)
    const stagingDir = record!.stagingDir
    const fetchMock = createFetchMock((url) => responseFor(Buffer.from(`rename-${url}`)))
    const getCalls: TripoRequestOptions[] = []
    const originalRename = fs.renameSync.bind(fs)
    let failOnce = true
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (failOnce && path.resolve(String(from)) === path.resolve(stagingDir)) {
        failOnce = false
        throw new Error('injected rename failure')
      }
      return originalRename(from, to)
    })
    const downloader = makeDownloader({
      store,
      fixture,
      fetchImpl: fetchMock.fetchImpl,
      getClientCalls: getCalls,
    })
    await downloader.requestDownload(localRef)
    renameSpy.mockRestore()
    const failed = await store.read(localRef)
    expect(failed?.localStatus).toBe('download_failed')
    expect(failed?.publication).toBeNull()
    expect(failed?.error).toMatchObject({
      code: 'tripo_download_failed',
      retryable: true,
      details: { reason: 'rename' },
    })
    expect(fs.existsSync(failed!.finalDir)).toBe(false)
    expect(fs.existsSync(failed!.stagingDir)).toBe(false)

    const retryFetch = createFetchMock((url) => responseFor(Buffer.from(`rename-retry-${url}`)))
    const retryDownloader = makeDownloader({
      store,
      fixture,
      fetchImpl: retryFetch.fetchImpl,
      getClientCalls: getCalls,
    })
    await retryDownloader.requestDownload(localRef)
    const stored = await store.read(localRef)
    expect(stored?.localStatus).toBe('stored')
    expect(getCalls).toHaveLength(2)
    expect(fs.existsSync(stored!.finalDir)).toBe(true)
  })

  it('preserves an externally occupied mismatched targetDir and persists a new unique targetDir', async () => {
    const fixture = loadFixture('text_to_model')
    const store = createTripoTaskStore(home)
    const localRef = 'dl_occupied'
    await store.write(baseRecord('text_to_model', localRef, { outcomeKind: 'files' }))
    const record = await store.read(localRef)
    const foreignDir = record!.finalDir
    fs.mkdirSync(foreignDir, { recursive: true })
    fs.writeFileSync(path.join(foreignDir, 'foreign.txt'), 'foreign-must-survive')
    const fetchMock = createFetchMock((url) => responseFor(Buffer.from(`occupied-${url}`)))
    const downloader = makeDownloader({
      store,
      fixture,
      fetchImpl: fetchMock.fetchImpl,
    })
    await downloader.requestDownload(localRef)
    const stored = await store.read(localRef)
    expect(stored?.localStatus).toBe('stored')
    expect(stored?.publication?.state).toBe('stored')
    expect(stored?.publication?.targetDir).not.toBe(foreignDir)
    expect(stored?.publication?.targetDir?.startsWith(`${foreignDir}-`)).toBe(true)
    expect(fs.readFileSync(path.join(foreignDir, 'foreign.txt'), 'utf8')).toBe(
      'foreign-must-survive',
    )
    expect(listFilesRecursive(foreignDir)).toEqual([path.join(foreignDir, 'foreign.txt')])
    for (const entry of stored!.publication!.expected) {
      const bytes = fs.readFileSync(path.join(stored!.publication!.targetDir, entry.relativePath))
      expect(sha256(bytes)).toBe(entry.sha256)
    }
    // No artifact/secrets copied to profile home.
    expect(listFilesRecursive(home)).toEqual([
      path.join(home, 'state', 'tripo', 'tasks', `${localRef}.json`),
    ])
  })

  it('sanitizes malicious/reserved filenames and rejects traversal outside staging', () => {
    expect(sanitizeArtifactFilename('../CON')).not.toContain('/')
    expect(sanitizeArtifactFilename('../CON')).not.toContain('\\')
    expect(sanitizeArtifactFilename('../CON').startsWith('.')).toBe(false)
    expect(sanitizeArtifactFilename('CON')).toBe('_CON')
    expect(sanitizeArtifactFilename('aux.txt')).toBe('_aux.txt')
    expect(sanitizeArtifactFilename('a/b\\c:d*e?f"g<h>i|j')).toBe('a_b_c_d_e_f_g_h_i_j')
    expect(sanitizeArtifactFilename('..')).toBe('artifact')
    expect(sanitizeArtifactFilename('\u0000bad')).toBe('_bad')
    expect(
      buildArtifactRelativePath(
        makeArtifact({
          basename: '../CON',
          url: 'https://cdn.example.com/../../CON.glb',
          extensions: ['.glb'],
        }),
      ),
    ).toBe('_CON.glb')
    expect(
      buildArtifactRelativePath(
        makeArtifact({
          basename: 'ok',
          url: 'https://cdn.example.com/model.ZIP',
          extensions: ['.zip'],
          allowNoExtension: true,
          preserveAsIs: true,
        }),
      ),
    ).toBe('ok.zip')
    expect(
      buildArtifactRelativePath(
        makeArtifact({
          basename: 'model',
          url: 'https://cdn.example.com/download/model',
          extensions: ['.glb'],
          allowNoExtension: true,
          preserveAsIs: true,
        }),
      ),
    ).toBe('model')
  })
})
