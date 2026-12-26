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
import { createTripoTaskStore } from '../../../../runtime/tripo/store.js'
import type { TripoTaskRecord, TripoTaskStore } from '../../../../runtime/tripo/store.js'
import { TripoModuleError } from '../../../../runtime/tripo/errors.js'
import type { TripoRequestOptions } from '../../../../runtime/tripo/transport.js'
import type {
  TripoInput,
  TripoJson,
  TripoRequest,
  TripoTaskView,
} from '../../../../runtime/tripo/types.js'

const KEY = 'tsk_live_tasks_test_secret_123456'
const SOURCE_ID = '123e4567-e89b-42d3-a456-426614174000'
const NEW_ID = '987e6543-e21b-42d3-a456-426614174000'
const SESSION_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const FILES_TOKEN = 'file_uploaded123'

interface FakeVaultState {
  vault: TripoCredentialVault
  availableCalls: number
  loadCalls: number
}

function createFakeVault(): FakeVaultState {
  let stored: TripoStoredCredential | null = null
  const state: FakeVaultState = {
    availableCalls: 0,
    loadCalls: 0,
    vault: {
      async available() {
        state.availableCalls += 1
        return true
      },
      async load() {
        state.loadCalls += 1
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
    },
  }
  return state
}

interface FilesCall {
  input: { path: string; workspaceDir: string; format?: string }
  opts?: { mode?: string; signal?: AbortSignal }
}

function createFakeFiles(
  options: {
    token?: string
    downloads?: string[]
  } = {},
): {
  files: TripoFilesUploader
  calls: FilesCall[]
} {
  const calls: FilesCall[] = []
  const files: TripoFilesUploader = {
    async upload(input, opts) {
      calls.push({ input: { ...input }, ...(opts ? { opts } : {}) })
      const size = fs.existsSync(input.path) ? fs.statSync(input.path).size : 0
      return {
        fileToken: options.token ?? FILES_TOKEN,
        kind: input.path.toLowerCase().endsWith('.glb') ? 'model' : 'image',
        format: input.format ?? 'png',
        size,
        mode: 'multipart',
      }
    },
  }
  return { files, calls }
}

interface TransportCall {
  options: TripoRequestOptions
  recordSnapshot: TripoTaskRecord[]
}

interface HarnessOptions {
  env?: Record<string, string | undefined>
  files?: TripoFilesUploader
  store?: TripoTaskStore
  handler?: (
    options: TripoRequestOptions,
    callIndex: number,
    harness: { store: TripoTaskStore; calls: TransportCall[] },
  ) => unknown | Promise<unknown>
  vault?: FakeVaultState
}

function createHarness(options: HarnessOptions = {}): {
  module: ReturnType<typeof createTripoModule>
  calls: TransportCall[]
  filesCalls: FilesCall[]
  store: TripoTaskStore
  vault: FakeVaultState
  files: TripoFilesUploader
  transportFactory: ReturnType<typeof vi.fn>
} {
  const store = options.store ?? createTripoTaskStore(home)
  const vault = options.vault ?? createFakeVault()
  const fakeFiles = options.files
    ? { files: options.files, calls: [] as FilesCall[] }
    : createFakeFiles()
  const calls: TransportCall[] = []
  const handler =
    options.handler ??
    ((requestOptions: TripoRequestOptions) => {
      if (requestOptions.path === '/files') return { file_token: FILES_TOKEN }
      return { task_id: NEW_ID }
    })
  const transportFactory = vi.fn(
    (_credential: { region: string; apiKey: string }): TripoModuleRequestClient => ({
      async requestJson<T = unknown>(requestOptions: TripoRequestOptions): Promise<T> {
        const snapshot = (await store.list()).records
        const call: TransportCall = {
          options: requestOptions,
          recordSnapshot: snapshot,
        }
        calls.push(call)
        const result = await handler(requestOptions, calls.length, { store, calls })
        return result as T
      },
    }),
  )
  const moduleOptions: TripoModuleOptions = {
    home,
    env: options.env ?? { TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' },
    vault: vault.vault,
    store,
    files: fakeFiles.files,
    transportFactory: transportFactory as unknown as TripoModuleTransportFactory,
  }
  const module = createTripoModule(moduleOptions)
  return {
    module,
    calls,
    filesCalls: fakeFiles.calls,
    store,
    vault,
    files: fakeFiles.files,
    transportFactory,
  }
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

function baseContext(): { workspaceDir: string } {
  return { workspaceDir: workspace }
}

function promptRequest(overrides: Partial<TripoRequest> = {}): TripoRequest {
  return {
    capability: 'text_to_model',
    model: 'v3.5-20261108',
    inputs: { prompt: { kind: 'text', value: 'a cat' } },
    ...overrides,
  }
}

async function writeSourceRecord(
  store: TripoTaskStore,
  options: {
    remoteTaskId?: string
    capability?: TripoTaskRecord['capability']
    expired: boolean
    withBackup: boolean
    backupName?: string
  },
): Promise<{ record: TripoTaskRecord; backupPath?: string }> {
  const sourceId = options.remoteTaskId ?? SOURCE_ID
  const targetDir = path.join(
    workspace,
    `backup-${sourceId.slice(0, 4)}-${options.withBackup ? 'yes' : 'no'}`,
  )
  let backupPath: string | undefined
  let publication: TripoTaskRecord['publication'] = null
  if (options.withBackup) {
    fs.mkdirSync(targetDir, { recursive: true })
    backupPath = path.join(targetDir, options.backupName ?? 'model.glb')
    const bytes = Buffer.from(`backup-model-bytes-${sourceId}`)
    fs.writeFileSync(backupPath, bytes)
    publication = {
      state: 'stored',
      targetDir,
      expected: [
        {
          role: 'model',
          relativePath: options.backupName ?? 'model.glb',
          bytes: bytes.length,
          sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        },
      ],
    }
  }
  const record: TripoTaskRecord = {
    schemaVersion: 1,
    localRef: `source_${sourceId.slice(0, 8)}`,
    remoteTaskId: sourceId,
    capability: options.capability ?? 'text_to_model',
    model: 'v3.5-20261108',
    requestSummary: { inputs: [] },
    createdAt: '2026-12-23T00:00:00.000Z',
    updatedAt: '2026-12-23T00:01:00.000Z',
    pollWindowStartedAt: 1700000000000,
    remoteStatus: options.expired ? 'failed' : 'success',
    ...(options.expired ? { rawRemoteStatus: 'expired' } : {}),
    outcomeKind: 'files',
    outputDir: workspace,
    stagingDir: path.join(workspace, '.tripo-staging', `source_${sourceId.slice(0, 8)}`),
    finalDir: targetDir,
    localStatus: options.expired && !options.withBackup ? 'expired' : 'stored',
    publication,
  }
  await store.write(record)
  return { record, backupPath }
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
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-tasks-'))
  workspace = path.join(root, 'workspace')
  home = path.join(root, 'profile-home')
  fs.mkdirSync(workspace)
  fs.mkdirSync(home)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('Tripo submit envelope and input kinds', () => {
  it('persists localRef paths and submission record before POST, returns queued view and saves externalTaskIdLabel', async () => {
    const prompt = 'private prompt original should not be persisted'
    const viewPromise = createHarness({
      handler: () => ({ task_id: NEW_ID }),
    })
    const { module, calls, store } = viewPromise
    const view = await module.submit(
      {
        capability: 'text_to_model',
        model: 'v3.5-20261108',
        inputs: { prompt: { kind: 'text', value: prompt } },
        params: { texture: false },
      },
      baseContext(),
    )
    expect(view).toMatchObject({
      ref: view.localRef,
      remoteTaskId: NEW_ID,
      capability: 'text_to_model',
      model: 'v3.5-20261108',
      submissionUncertain: false,
      remoteStatus: 'queued',
      localStatus: null,
    })
    expect('rawRemoteStatus' in view).toBe(false)
    expect(view.externalTaskIdLabel).toBe(`text_to_model:${NEW_ID}`)
    expect(calls).toHaveLength(1)
    expect(calls[0].options).toMatchObject({
      method: 'POST',
      path: '/generation/text-to-model',
      safetyClass: 'billable-submit',
      body: {
        model: 'v3.5-20261108',
        prompt,
        texture: false,
      },
    })
    // Store snapshot seen from inside the transport POST proves pre-POST persistence.
    expect(calls[0].recordSnapshot).toHaveLength(1)
    const persistedBeforePost = calls[0].recordSnapshot[0]
    expect(persistedBeforePost.localRef).toBe(view.localRef)
    expect(persistedBeforePost.publication).toBeNull()
    expect(persistedBeforePost.outputDir).toBe(fs.realpathSync(workspace))
    expect(persistedBeforePost.stagingDir).toBe(
      path.join(fs.realpathSync(workspace), '.tripo-staging', view.localRef),
    )
    expect(persistedBeforePost.finalDir).toBe(
      path.join(fs.realpathSync(workspace), `tripo-${view.localRef.slice(0, 8)}`),
    )
    expect(persistedBeforePost.remoteTaskId).toBeUndefined()
    expect(persistedBeforePost.externalTaskIdLabel).toBeTruthy()
    expect(persistedBeforePost.createdAt).toBeTruthy()
    expect(persistedBeforePost.updatedAt).toBeTruthy()
    expect(persistedBeforePost.requestSummary).toBeTruthy()
    expect(fs.existsSync(persistedBeforePost.finalDir)).toBe(false)
    expect(fs.existsSync(persistedBeforePost.stagingDir)).toBe(false)

    const finalRecord = await store.read(view.localRef)
    expect(finalRecord?.remoteTaskId).toBe(NEW_ID)
    expect(finalRecord?.remoteStatus).toBe('queued')
    expect(finalRecord?.publication).toBeNull()
    expect(finalRecord?.localStatus).toBeNull()
    expect(finalRecord?.externalTaskIdLabel).toBe(`text_to_model:${NEW_ID}`)
    expect(finalRecord?.pollWindowStartedAt).toBeTypeOf('number')
    const rawRecord = fs.readFileSync(
      path.join(home, 'state', 'tripo', 'tasks', `${view.localRef}.json`),
      'utf8',
    )
    expect(rawRecord).not.toContain(prompt)
    expect(rawRecord).not.toContain(KEY)
    expect(rawRecord).not.toContain(FILES_TOKEN)
    expect(rawRecord).not.toContain('private prompt original')
    expect((await module.tasks()).map((entry) => entry.localRef)).toEqual([view.localRef])
    expect((await module.task(view.localRef)).remoteTaskId).toBe(NEW_ID)
    expect((await module.task(NEW_ID)).localRef).toBe(view.localRef)
    expect((await module.wait(view.localRef)).remoteTaskId).toBe(NEW_ID)
  })

  it('passes text, URL, file_token, task_id and session ref_image per manifest rules', async () => {
    // text
    const textHarness = createHarness({ handler: () => ({ task_id: NEW_ID }) })
    await textHarness.module.submit(
      {
        capability: 'text_to_image',
        model: 'seedream_v5',
        inputs: { prompt: { kind: 'text', value: 'cat' } },
      },
      baseContext(),
    )
    expect(textHarness.calls[0].options.body).toEqual({
      model: 'seedream_v5',
      prompt: 'cat',
    })
    expect(textHarness.filesCalls).toEqual([])

    // URL + file_token + task_id
    const urlHarness = createHarness({ handler: () => ({ task_id: NEW_ID }) })
    await urlHarness.module.submit(
      {
        capability: 'image_to_model',
        model: 'v3.5-20261108',
        inputs: { input: { kind: 'url', value: 'https://example.com/photo.png' } },
      },
      baseContext(),
    )
    expect(urlHarness.calls[0].options.body).toMatchObject({
      input: 'https://example.com/photo.png',
    })
    expect(urlHarness.filesCalls).toEqual([])

    const tokenHarness = createHarness({ handler: () => ({ task_id: NEW_ID }) })
    await tokenHarness.module.submit(
      {
        capability: 'image_to_model',
        model: 'v3.5-20261108',
        inputs: { input: { kind: 'file_token', value: 'file_abc123' } },
      },
      baseContext(),
    )
    expect(tokenHarness.calls[0].options.body).toMatchObject({ input: 'file_abc123' })
    expect(tokenHarness.filesCalls).toEqual([])

    const taskIdHarness = createHarness({ handler: () => ({ task_id: NEW_ID }) })
    await taskIdHarness.module.submit(
      {
        capability: 'texture_model',
        model: 'v3.5-20260815',
        inputs: { input: { kind: 'task_id', value: SOURCE_ID } },
      },
      baseContext(),
    )
    expect(taskIdHarness.calls[0].options.body).toMatchObject({
      input: SOURCE_ID,
      model: 'v3.5-20260815',
    })
    expect(taskIdHarness.filesCalls).toEqual([])

    // Optional ref_image session_id on mesh_segment
    const sessionHarness = createHarness({ handler: () => ({ task_id: NEW_ID }) })
    await sessionHarness.module.submit(
      {
        capability: 'mesh_segment',
        model: 'v2.0-20260430',
        inputs: {
          input: { kind: 'file_token', value: 'file_model123' },
          ref_image: { kind: 'session_id', value: SESSION_ID },
        },
      },
      baseContext(),
    )
    expect(sessionHarness.calls[0].options.body).toMatchObject({
      input: 'file_model123',
      ref_image: SESSION_ID,
    })
    expect(sessionHarness.filesCalls).toEqual([])

    // Array inputs: image_to_image passes string[]; multiview task_id is the
    // documented single-element [{"task_id": ...}] object array.
    const imageArray = createHarness({ handler: () => ({ task_id: NEW_ID }) })
    await imageArray.module.submit(
      {
        capability: 'image_to_image',
        model: 'banana',
        inputs: {
          inputs: [
            { kind: 'url', value: 'https://example.com/a.png' },
            { kind: 'url', value: 'https://example.com/b.png' },
          ],
        },
        params: { prompt: 'enhance' },
      },
      baseContext(),
    )
    expect(imageArray.calls[0].options.body).toMatchObject({
      inputs: ['https://example.com/a.png', 'https://example.com/b.png'],
      prompt: 'enhance',
    })
    const multiviewTask = createHarness({ handler: () => ({ task_id: NEW_ID }) })
    await multiviewTask.module.submit(
      {
        capability: 'multiview_to_model',
        model: 'v3.5-20261108',
        inputs: {
          inputs: [{ kind: 'task_id', value: SOURCE_ID }],
        },
      },
      baseContext(),
    )
    expect(multiviewTask.calls[0].options.body).toMatchObject({
      inputs: [{ task_id: SOURCE_ID }],
    })
    const multiviewViews = createHarness({ handler: () => ({ task_id: NEW_ID }) })
    await multiviewViews.module.submit(
      {
        capability: 'multiview_to_model',
        model: 'v3.5-20261108',
        inputs: {
          inputs: [
            { kind: 'url', value: 'https://example.com/front.png' },
            { kind: 'url', value: 'https://example.com/left.png' },
          ],
        },
      },
      baseContext(),
    )
    expect(multiviewViews.calls[0].options.body).toMatchObject({
      inputs: [
        { front: 'https://example.com/front.png' },
        { left: 'https://example.com/left.png' },
      ],
    })
  })

  it('uploads local files inside workspace before POST and never puts path/token/content into record JSON', async () => {
    const file = path.join(workspace, 'input.png')
    fs.writeFileSync(file, PNG_BYTES)
    const { module, calls, filesCalls, store } = createHarness({
      handler: () => ({ task_id: NEW_ID }),
    })
    const view = await module.submit(
      {
        capability: 'image_to_model',
        model: 'v3.5-20261108',
        inputs: { input: { kind: 'file', path: 'input.png' } },
      },
      baseContext(),
    )
    expect(filesCalls).toHaveLength(1)
    expect(filesCalls[0].input).toMatchObject({
      path: fs.realpathSync(file),
      workspaceDir: fs.realpathSync(workspace),
      format: 'png',
    })
    expect(calls[0].options.body).toEqual({
      model: 'v3.5-20261108',
      input: FILES_TOKEN,
    })
    const raw = fs.readFileSync(
      path.join(home, 'state', 'tripo', 'tasks', `${view.localRef}.json`),
      'utf8',
    )
    expect(raw).not.toContain('input.png')
    expect(raw).not.toContain(FILES_TOKEN)
    expect(raw).not.toContain(KEY)
    expect(raw).not.toContain(PNG_BYTES.toString('utf8'))
    expect((await store.read(view.localRef))?.requestSummary).toBeTruthy()
  })

  it('rejects invalid kinds, escaped paths and invalid local requests with zero upload/POST/record', async () => {
    const outside = path.join(root, 'outside.png')
    fs.writeFileSync(outside, PNG_BYTES)
    const invalidRequests: Array<[TripoRequest, string]> = [
      [
        {
          capability: 'image_to_model',
          model: 'v3.5-20261108',
          inputs: { input: { kind: 'bogus', value: 'x' } as unknown as TripoInput },
        },
        'tripo_invalid_request',
      ],
      [
        {
          capability: 'image_to_model',
          model: 'v3.5-20261108',
          inputs: { input: { kind: 'file', path: '../outside.png' } },
        },
        'tripo_invalid_request',
      ],
      [
        {
          capability: 'image_to_model',
          model: 'v3.5-20261108',
          inputs: { input: { kind: 'file', path: outside } },
        },
        'tripo_invalid_request',
      ],
      [
        {
          capability: 'image_to_model',
          model: 'not-a-model',
          inputs: { input: { kind: 'file_token', value: 'file_abc123' } },
        },
        'tripo_model_unsupported',
      ],
      [
        {
          capability: 'text_to_model',
          model: 'v3.5-20261108',
          inputs: { prompt: { kind: 'text', value: 'cat' } },
          params: { bogus: true },
        },
        'tripo_invalid_request',
      ],
    ]
    for (const [request, code] of invalidRequests) {
      const { module, calls, filesCalls, store } = createHarness()
      const error = await rejectError(module.submit(request, baseContext()))
      expect(error.code).toBe(code)
      expect(calls).toEqual([])
      expect(filesCalls).toEqual([])
      expect((await store.list()).records).toEqual([])
    }
  })

  it('fails not_connected before record creation/upload/POST when no credentials exist', async () => {
    const { module, calls, filesCalls, store } = createHarness({ env: {} })
    const file = path.join(workspace, 'input.png')
    fs.writeFileSync(file, PNG_BYTES)
    const error = await rejectError(
      module.submit(
        {
          capability: 'image_to_model',
          model: 'v3.5-20261108',
          inputs: { input: { kind: 'file', path: 'input.png' } },
        },
        baseContext(),
      ),
    )
    expect(error.code).toBe('tripo_not_connected')
    expect(calls).toEqual([])
    expect(filesCalls).toEqual([])
    expect((await store.list()).records).toEqual([])
  })
})

describe('Tripo submit uncertainty without replay', () => {
  it('records submission_uncertain on POST timeout/5xx and never resubmits', async () => {
    const failures = [
      new TripoModuleError({
        code: 'tripo_submission_uncertain',
        message: 'request timed out',
        retryable: false,
        details: { attempts: 1, reason: 'timeout' },
        safetyClass: 'billable-submit',
      }),
      new TripoModuleError({
        code: 'tripo_submission_uncertain',
        message: 'upstream 500',
        retryable: false,
        details: { attempts: 1, httpStatus: 500 },
        safetyClass: 'billable-submit',
      }),
    ]
    for (const [index, failure] of failures.entries()) {
      fs.rmSync(path.join(home, 'state'), { recursive: true, force: true })
      const { module, calls, store } = createHarness({
        handler: () => {
          throw failure
        },
      })
      const request = promptRequest({
        inputs: { prompt: { kind: 'text', value: `cat-${index}` } },
      })
      const error = await rejectError(module.submit(request, baseContext()))
      expect(error.code).toBe('tripo_submission_uncertain')
      expect(error.retryable).toBe(false)
      // The fake transport had exactly one POST; submit never retries.
      expect(calls.filter((call) => call.options.safetyClass === 'billable-submit')).toHaveLength(1)
      const records = (await store.list()).records
      expect(records).toHaveLength(1)
      const record = records[0]
      expect(record.localStatus).toBe('submission_uncertain')
      expect(record.submissionUncertain).toBe(true)
      expect(record.remoteTaskId).toBeUndefined()
      expect(record.publication).toBeNull()
      expect(record.error?.code).toBe('tripo_submission_uncertain')
      expect(record.stagingDir).toContain('.tripo-staging')
      expect(record.finalDir).toMatch(/[\\/]tripo-[0-9a-f]{8}$/)
      const view = await module.task(record.localRef)
      expect(view.submissionUncertain).toBe(true)
      expect(view.localStatus).toBeNull()
      expect(view.remoteStatus).toBeNull()
      expect(view.error?.code).toBe('tripo_submission_uncertain')
      const listView = (await module.tasks())[0]
      expect(listView.localRef).toBe(record.localRef)
      expect(listView.submissionUncertain).toBe(true)
      const raw = fs.readFileSync(
        path.join(home, 'state', 'tripo', 'tasks', `${record.localRef}.json`),
        'utf8',
      )
      expect(raw).not.toContain(KEY)
      expect(raw).not.toContain('private prompt original')
    }
  })

  it('treats a malformed successful submit response as submission_uncertain exactly once', async () => {
    const { module, calls, store } = createHarness({
      handler: () => ({ accepted: true }),
    })
    const error = await rejectError(module.submit(promptRequest(), baseContext()))
    expect(error.code).toBe('tripo_submission_uncertain')
    expect(calls).toHaveLength(1)
    const record = (await store.list()).records[0]
    expect(record.localStatus).toBe('submission_uncertain')
    expect(record.submissionUncertain).toBe(true)
    expect(record.error?.code).toBe('tripo_submission_uncertain')
  })
})

describe('Tripo submit expiry recovery by capability policy', () => {
  it('reuploads a complete local backup for standard post-processing and targets the original endpoint', async () => {
    const store = createTripoTaskStore(home)
    const { backupPath } = await writeSourceRecord(store, {
      expired: true,
      withBackup: true,
      capability: 'text_to_model',
    })
    const { module, calls, filesCalls } = createHarness({
      store,
      handler: () => ({ task_id: NEW_ID }),
    })
    const view = await module.submit(
      {
        capability: 'texture_model',
        model: 'v3.5-20260815',
        inputs: { input: { kind: 'task_id', value: SOURCE_ID } },
      },
      baseContext(),
    )
    expect(view.remoteTaskId).toBe(NEW_ID)
    expect(calls).toHaveLength(1)
    expect(calls[0].options.path).toBe('/models/texture')
    expect(calls[0].options.body).toMatchObject({ input: FILES_TOKEN })
    expect(JSON.stringify(calls[0].options.body)).not.toContain(SOURCE_ID)
    expect(filesCalls).toHaveLength(1)
    expect(filesCalls[0].input.path).toBe(backupPath)
    expect(filesCalls[0].input.workspaceDir).toBe(path.dirname(backupPath!))
    const record = await store.read(view.localRef)
    expect(record?.remoteTaskId).toBe(NEW_ID)
    expect(record?.requestSummary).toMatchObject({
      recovery: [{ field: 'input', fromTaskId: SOURCE_ID, action: 'reupload-file_token' }],
    })
  })

  it('recovers a standard post-processing upstream 2006 once by reuploading the local backup', async () => {
    const store = createTripoTaskStore(home)
    await writeSourceRecord(store, { expired: false, withBackup: true })
    const { module, calls, filesCalls } = createHarness({
      store,
      handler: (_options, callIndex) => {
        if (callIndex === 1) {
          throw new TripoModuleError({
            code: 'tripo_output_expired',
            message: 'source task expired',
            retryable: false,
            upstreamCode: 2006,
            httpStatus: 400,
            safetyClass: 'billable-submit',
          })
        }
        return { task_id: NEW_ID }
      },
    })
    const view = await module.submit(
      {
        capability: 'convert_model',
        inputs: { input: { kind: 'task_id', value: SOURCE_ID } },
        params: { format: 'FBX' },
      },
      baseContext(),
    )
    expect(view.remoteTaskId).toBe(NEW_ID)
    expect(calls).toHaveLength(2)
    expect(calls[0].options.path).toBe('/models/convert')
    expect(calls[1].options.path).toBe('/models/convert')
    expect(calls[0].options.body).toMatchObject({ input: SOURCE_ID })
    expect(calls[1].options.body).toMatchObject({ input: FILES_TOKEN })
    expect(filesCalls).toHaveLength(1)
    const record = await store.read(view.localRef)
    expect(record?.requestSummary).toMatchObject({
      recovery: [{ field: 'input', fromTaskId: SOURCE_ID, action: 'reupload-file_token' }],
    })
    expect(record?.remoteTaskId).toBe(NEW_ID)
  })

  it('preserves concurrent transaction updates across an expired recovery second POST', async () => {
    for (const outcome of ['success', 'failure', 'uncertain'] as const) {
      fs.rmSync(path.join(home, 'state'), { recursive: true, force: true })
      const store = createTripoTaskStore(home)
      await writeSourceRecord(store, { expired: false, withBackup: true })
      const { module, calls } = createHarness({
        store,
        handler: async (_options, callIndex) => {
          const records = (await store.list()).records
          const target = records.find((entry) => entry.capability === 'texture_model')
          if (target) {
            await store.transact(target.localRef, (latest) => ({
              ...latest!,
              progress: callIndex === 1 ? 55 : 66,
              creditsConsumed: callIndex === 1 ? 5 : 7,
            }))
          }
          if (callIndex === 1) {
            throw new TripoModuleError({
              code: 'tripo_output_expired',
              message: 'source expired',
              retryable: false,
              upstreamCode: 2006,
              safetyClass: 'billable-submit',
            })
          }
          if (outcome === 'success') return { task_id: NEW_ID }
          if (outcome === 'failure') {
            throw new TripoModuleError({
              code: 'tripo_insufficient_balance',
              message: 'insufficient balance',
              retryable: false,
              upstreamCode: 2010,
              safetyClass: 'billable-submit',
            })
          }
          throw new TripoModuleError({
            code: 'tripo_submission_uncertain',
            message: 'recovered POST timeout',
            retryable: false,
            safetyClass: 'billable-submit',
          })
        },
      })
      const result = await module
        .submit(
          {
            capability: 'texture_model',
            model: 'v3.5-20260815',
            inputs: { input: { kind: 'task_id', value: SOURCE_ID } },
          },
          baseContext(),
        )
        .then(
          (view) => ({ view }),
          (error: unknown) => ({ error }),
        )
      expect(calls.filter((call) => call.options.safetyClass === 'billable-submit')).toHaveLength(2)
      const record = (await store.list()).records.find(
        (entry) => entry.capability === 'texture_model',
      )
      expect(record).toBeTruthy()
      expect(record?.progress).toBe(66)
      expect(record?.creditsConsumed).toBe(7)
      expect(record?.requestSummary).toMatchObject({
        recovery: [{ field: 'input', fromTaskId: SOURCE_ID, action: 'reupload-file_token' }],
      })
      if (outcome === 'success') {
        expect(record?.remoteTaskId).toBe(NEW_ID)
        expect(record?.remoteStatus).toBe('queued')
        expect('view' in result).toBe(true)
      } else if (outcome === 'failure') {
        expect(record?.remoteTaskId).toBeUndefined()
        expect(record?.localStatus).toBeNull()
        expect(record?.error?.code).toBe('tripo_insufficient_balance')
        expect('error' in result).toBe(true)
      } else {
        expect(record?.remoteTaskId).toBeUndefined()
        expect(record?.localStatus).toBe('submission_uncertain')
        expect(record?.submissionUncertain).toBe(true)
        expect(record?.error?.code).toBe('tripo_submission_uncertain')
        expect('error' in result).toBe(true)
      }
    }
  })

  it('records submission_uncertain when a recovered billable POST has an ambiguous outcome', async () => {
    const cases: Array<{ label: string; fail: () => unknown }> = [
      {
        label: 'wrapped uncertain error',
        fail: () => {
          throw new TripoModuleError({
            code: 'tripo_submission_uncertain',
            message: 'recovered POST timeout',
            retryable: false,
            safetyClass: 'billable-submit',
          })
        },
      },
      {
        label: 'upstream 5xx unavailable',
        fail: () => {
          throw new TripoModuleError({
            code: 'tripo_upstream_unavailable',
            message: 'recovered POST failed with 503',
            retryable: true,
            httpStatus: 503,
            safetyClass: 'billable-submit',
          })
        },
      },
      {
        label: 'network error',
        fail: () => {
          throw new Error('socket hang up')
        },
      },
      {
        label: 'unparseable success response',
        fail: () => ({ accepted: true }),
      },
    ]
    for (const testCase of cases) {
      fs.rmSync(path.join(home, 'state'), { recursive: true, force: true })
      const store = createTripoTaskStore(home)
      await writeSourceRecord(store, { expired: false, withBackup: true })
      const { module, calls, filesCalls } = createHarness({
        store,
        handler: (_options, callIndex) => {
          if (callIndex === 1) {
            throw new TripoModuleError({
              code: 'tripo_output_expired',
              message: `source expired before ${testCase.label}`,
              retryable: false,
              upstreamCode: 2006,
              safetyClass: 'billable-submit',
            })
          }
          return testCase.fail()
        },
      })
      const error = await rejectError(
        module.submit(
          {
            capability: 'texture_model',
            model: 'v3.5-20260815',
            inputs: { input: { kind: 'task_id', value: SOURCE_ID } },
          },
          baseContext(),
        ),
      )
      expect(error.code).toBe('tripo_submission_uncertain')
      expect(error.retryable).toBe(false)
      const billable = calls.filter((call) => call.options.safetyClass === 'billable-submit')
      expect(billable).toHaveLength(2)
      expect(billable[0].options.path).toBe('/models/texture')
      expect(billable[1].options.path).toBe('/models/texture')
      expect((billable[0].options.body as Record<string, unknown>).input).toBe(SOURCE_ID)
      expect((billable[1].options.body as Record<string, unknown>).input).toBe(FILES_TOKEN)
      expect(filesCalls).toHaveLength(1)
      const record = (await store.list()).records.find(
        (entry) => entry.capability === 'texture_model',
      )
      expect(record).toBeTruthy()
      expect(record?.localStatus).toBe('submission_uncertain')
      expect(record?.submissionUncertain).toBe(true)
      expect(record?.error?.code).toBe('tripo_submission_uncertain')
      expect(record?.remoteTaskId).toBeUndefined()
      expect(record?.requestSummary).toMatchObject({
        recovery: [{ field: 'input', fromTaskId: SOURCE_ID, action: 'reupload-file_token' }],
      })
      const view = await module.task(record!.localRef)
      expect(view.submissionUncertain).toBe(true)
      expect(view.localStatus).toBeNull()
      expect(view.remoteStatus).toBeNull()
      expect(view.error?.code).toBe('tripo_submission_uncertain')
      expect((await module.task(record!.localRef, { refresh: true })).submissionUncertain).toBe(
        true,
      )
      expect(calls).toHaveLength(2)

      const restarted = createHarness({
        store,
        handler: () => {
          throw new Error('restart refresh must not POST')
        },
      })
      const restartedView = await restarted.module.task(record!.localRef, { refresh: true })
      expect(restartedView.submissionUncertain).toBe(true)
      expect(restarted.calls).toEqual([])
    }
  })

  it('keeps a definite rejection of a recovered billable POST as a certain failure', async () => {
    const store = createTripoTaskStore(home)
    await writeSourceRecord(store, { expired: false, withBackup: true })
    const { module, calls } = createHarness({
      store,
      handler: (_options, callIndex) => {
        if (callIndex === 1) {
          throw new TripoModuleError({
            code: 'tripo_output_expired',
            message: 'source expired',
            retryable: false,
            upstreamCode: 2006,
            safetyClass: 'billable-submit',
          })
        }
        throw new TripoModuleError({
          code: 'tripo_insufficient_balance',
          message: 'insufficient balance',
          retryable: false,
          upstreamCode: 2010,
          safetyClass: 'billable-submit',
        })
      },
    })
    const error = await rejectError(
      module.submit(
        {
          capability: 'texture_model',
          model: 'v3.5-20260815',
          inputs: { input: { kind: 'task_id', value: SOURCE_ID } },
        },
        baseContext(),
      ),
    )
    expect(error.code).toBe('tripo_insufficient_balance')
    expect(calls.filter((call) => call.options.safetyClass === 'billable-submit')).toHaveLength(2)
    const record = (await store.list()).records.find(
      (entry) => entry.capability === 'texture_model',
    )
    expect(record?.localStatus).toBeNull()
    expect(record?.submissionUncertain).toBe(false)
    expect(record?.remoteTaskId).toBeUndefined()
    expect(record?.error?.code).toBe('tripo_insufficient_balance')
    const view = await module.task(record!.localRef)
    expect(view.submissionUncertain).toBe(false)
    expect(view.error?.code).toBe('tripo_insufficient_balance')
  })

  it('returns tripo_output_expired with recovery hints and zero target POST/upload for restricted capabilities even with backups', async () => {
    const cases: Array<{
      capability: TripoRequest['capability']
      request: TripoRequest
      hintPart: string
    }> = [
      {
        capability: 'retarget_animation',
        request: {
          capability: 'retarget_animation',
          inputs: { input: { kind: 'task_id', value: SOURCE_ID } },
          params: { animation: 'preset:walk' },
        },
        hintPart: 'POST /models/import',
      },
      {
        capability: 'mesh_complete',
        request: {
          capability: 'mesh_complete',
          model: 'v1.0-20250506',
          inputs: { input: { kind: 'task_id', value: SOURCE_ID } },
        },
        hintPart: 'POST /mesh/segment',
      },
      {
        capability: 'edit_multiview',
        request: {
          capability: 'edit_multiview',
          inputs: { input: { kind: 'task_id', value: SOURCE_ID } },
          params: { prompts: [{ view: 'front', prompt: 'change shirt' }] },
        },
        hintPart: 'Image to Multiview',
      },
    ]
    for (const testCase of cases) {
      const store = createTripoTaskStore(home)
      await writeSourceRecord(store, { expired: true, withBackup: true })
      const { module, calls, filesCalls } = createHarness({
        store,
        handler: () => ({ task_id: NEW_ID }),
      })
      const error = await rejectError(module.submit(testCase.request, baseContext()))
      expect(error.code).toBe('tripo_output_expired')
      expect(error.retryable).toBe(false)
      const details = error.details as Record<string, unknown>
      expect(details.recoveryHint).toBeTypeOf('string')
      expect(details.recoveryHint).toContain(testCase.hintPart)
      expect(details.hint).toBe(details.recoveryHint)
      expect(calls).toEqual([])
      expect(filesCalls).toEqual([])
      // Only the pre-seeded source record exists; no new task record is created.
      expect((await store.list()).records).toHaveLength(1)
    }
  })

  it('does not create or POST when an expired reference has no complete local backup', async () => {
    const store = createTripoTaskStore(home)
    await writeSourceRecord(store, { expired: true, withBackup: false })
    const { module, calls, filesCalls } = createHarness({
      store,
      handler: () => ({ task_id: NEW_ID }),
    })
    const error = await rejectError(
      module.submit(
        {
          capability: 'texture_model',
          model: 'v3.5-20260815',
          inputs: { input: { kind: 'task_id', value: SOURCE_ID } },
        },
        baseContext(),
      ),
    )
    expect(error.code).toBe('tripo_output_expired')
    expect((error.details as Record<string, unknown>).reason).toBe('no_complete_local_backup')
    expect(calls).toEqual([])
    expect(filesCalls).toEqual([])
    expect((await store.list()).records).toHaveLength(1)
  })

  it('does not treat a corrupt/mismatched backup as complete', async () => {
    const store = createTripoTaskStore(home)
    const { backupPath } = await writeSourceRecord(store, {
      expired: true,
      withBackup: true,
    })
    fs.writeFileSync(backupPath!, 'tampered-bytes')
    const { module, calls, filesCalls } = createHarness({ store })
    const error = await rejectError(
      module.submit(
        {
          capability: 'mesh_decimate',
          inputs: { input: { kind: 'task_id', value: SOURCE_ID } },
          params: { face_limit: 1000 },
        },
        baseContext(),
      ),
    )
    expect(error.code).toBe('tripo_output_expired')
    expect(calls).toEqual([])
    expect(filesCalls).toEqual([])
  })
})

describe('Tripo submit failure handling and view surface', () => {
  it('persists a definite upstream rejection error without calling it uncertain', async () => {
    const { module, calls, store } = createHarness({
      handler: () => {
        throw new TripoModuleError({
          code: 'tripo_insufficient_balance',
          message: `insufficient balance ${KEY}`,
          retryable: false,
          upstreamCode: 2010,
          safetyClass: 'billable-submit',
        })
      },
    })
    const error = await rejectError(module.submit(promptRequest(), baseContext()))
    expect(error.code).toBe('tripo_insufficient_balance')
    expect(JSON.stringify(error)).not.toContain(KEY)
    expect(calls).toHaveLength(1)
    const record = (await store.list()).records[0]
    expect(record.localStatus).toBeNull()
    expect(record.submissionUncertain).toBe(false)
    expect(record.remoteTaskId).toBeUndefined()
    expect(record.error?.code).toBe('tripo_insufficient_balance')
    expect(JSON.stringify(record)).not.toContain(KEY)
  })

  it('skips billable POST when the pre-submit record write fails', async () => {
    const realStore = createTripoTaskStore(home)
    const failingStore = {
      profileHome: realStore.profileHome,
      tasksDir: realStore.tasksDir,
      async write(): Promise<never> {
        throw new TripoModuleError({
          code: 'tripo_invalid_request',
          message: 'disk unavailable',
          retryable: false,
        })
      },
      async transact(
        ref: string,
        change: Parameters<TripoTaskStore['transact']>[1],
      ): Promise<TripoTaskRecord | null> {
        const latest = await realStore.read(ref)
        const next = change(latest)
        if (next === null || next === undefined) return latest
        return failingStore.write(next)
      },
      subscribe() {
        return () => {}
      },
      reserveObservationTicket: (ref: string) => realStore.reserveObservationTicket(ref),
      pendingTransactionKeys: () => [],
      async list() {
        return realStore.list()
      },
      async read(ref: string) {
        return realStore.read(ref)
      },
      async remove(ref: string) {
        return realStore.remove(ref)
      },
    } as unknown as TripoTaskStore
    const { module, calls, filesCalls } = createHarness({
      store: failingStore,
      handler: () => ({ task_id: NEW_ID }),
    })
    const error = await rejectError(module.submit(promptRequest(), baseContext()))
    expect(error.code).toBe('tripo_invalid_request')
    expect(calls).toEqual([])
    expect(filesCalls).toEqual([])
  })

  it('returns no stale result artifacts before publication and keeps only the record under profile home', async () => {
    const { module, store } = createHarness({
      handler: () => ({ task_id: NEW_ID }),
    })
    const view: TripoTaskView = await module.submit(promptRequest(), baseContext())
    expect(view.result).toBeUndefined()
    const record = await store.read(view.localRef)
    expect(record?.publication).toBeNull()
    const files = listFilesRecursive(home)
    expect(files).toEqual([path.join(home, 'state', 'tripo', 'tasks', `${view.localRef}.json`)])
    const parsed = JSON.parse(fs.readFileSync(files[0], 'utf8')) as Record<string, TripoJson>
    expect(parsed.publication).toBeNull()
    expect(parsed.localStatus).toBeNull()
  })
})

describe('Tripo task view result visibility contract', () => {
  function viewRecord(localRef: string, overrides: Partial<TripoTaskRecord> = {}): TripoTaskRecord {
    return {
      schemaVersion: 1,
      localRef,
      capability: 'rig_check',
      createdAt: '2026-12-23T00:00:00.000Z',
      updatedAt: '2026-12-23T00:00:00.000Z',
      pollWindowStartedAt: 0,
      remoteStatus: null,
      outcomeKind: 'data',
      outputDir: workspace,
      stagingDir: path.join(workspace, '.tripo-staging', localRef),
      finalDir: path.join(workspace, `tripo-${localRef.slice(0, 8)}`),
      localStatus: null,
      publication: null,
      ...overrides,
    }
  }

  it('hides result for pure-data tasks until remote success with delivered inline data, while file tasks expose artifacts only after stored', async () => {
    const store = createTripoTaskStore(home)
    const nonSuccessStatuses: Array<TripoTaskRecord['remoteStatus']> = [
      null,
      'queued',
      'running',
      'failed',
      'cancelled',
    ]
    for (const [index, status] of nonSuccessStatuses.entries()) {
      const ref = `rig_non_success_${index}`
      await store.write(
        viewRecord(ref, {
          remoteStatus: status,
          outcomeKind: 'data',
          localStatus: null,
        }),
      )
    }
    await store.write(
      viewRecord('rig_success_no_data', {
        remoteStatus: 'success',
        outcomeKind: 'data',
        localStatus: null,
      }),
    )
    await store.write(
      viewRecord('rig_success_inline', {
        remoteStatus: 'success',
        outcomeKind: 'data',
        localStatus: 'completed_inline',
        inlineData: { riggable: true, rig_type: 'biped' },
      }),
    )
    await store.write(
      viewRecord('rig_file_pending', {
        capability: 'rig_model',
        model: 'v1.0-20240301',
        remoteStatus: 'success',
        outcomeKind: 'files',
        localStatus: 'pending_download',
      }),
    )
    await store.write(
      viewRecord('rig_file_stored', {
        capability: 'rig_model',
        model: 'v1.0-20240301',
        remoteStatus: 'success',
        outcomeKind: 'files',
        localStatus: 'stored',
        publication: {
          state: 'stored',
          targetDir: path.join(workspace, 'tripo-stored'),
          expected: [
            {
              role: 'model',
              relativePath: 'model.glb',
              bytes: 4,
              sha256: 'a'.repeat(64),
            },
          ],
        },
      }),
    )
    const { module } = createHarness({ store })
    for (const [index] of nonSuccessStatuses.entries()) {
      const view = await module.task(`rig_non_success_${index}`)
      expect(view.result).toBeUndefined()
      expect(view.localStatus).toBeNull()
    }
    expect((await module.task('rig_success_no_data')).result).toBeUndefined()
    const inline = await module.task('rig_success_inline')
    expect(inline.result).toEqual({
      outcomeKind: 'data',
      data: { riggable: true, rig_type: 'biped' },
    })
    expect(inline.result?.artifacts).toBeUndefined()
    expect((await module.task('rig_file_pending')).result).toBeUndefined()
    const stored = await module.task('rig_file_stored')
    expect(stored.result?.artifacts).toHaveLength(1)
    expect(stored.result?.artifacts?.[0]).toMatchObject({
      role: 'model',
      path: path.join(workspace, 'tripo-stored', 'model.glb'),
    })
  })
})
