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
import {
  createTripoDownloader,
  recoverTripoPublications,
  verifyExpectedFiles,
} from '../../../../runtime/tripo/download.js'
import type { TripoDownloaderOptions } from '../../../../runtime/tripo/download.js'
import { createTripoTaskStore } from '../../../../runtime/tripo/store.js'
import type {
  TripoTaskPublicationExpected,
  TripoTaskRecord,
  TripoTaskStore,
} from '../../../../runtime/tripo/store.js'
import { createTripoReconciler } from '../../../../runtime/tripo/reconciler.js'
import type { TripoClock } from '../../../../runtime/tripo/reconciler.js'
import type { TripoSubmitClientBundle } from '../../../../runtime/tripo/tasks.js'
import type { TripoRequestOptions } from '../../../../runtime/tripo/transport.js'

const KEY = 'tsk_live_publish_test_secret_123456'
const SOURCE_ID = '123e4567-e89b-42d3-a456-426614174000'
const FIXTURE_PATH = path.resolve(process.cwd(), 'tests/fixtures/tripo/responses/rig_model.json')

interface Fixture {
  code: number
  data: Record<string, unknown>
}

function loadRigFixture(): Fixture {
  return JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8')) as Fixture
}

function sha256(content: Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex')
}

function dummyFiles(): TripoFilesUploader {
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

function fakeVault(): TripoCredentialVault {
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

function fakeClock(): TripoClock {
  const now = 0
  let nextId = 1
  const timers = new Map<number, { due: number; handler: () => void }>()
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
  }
}

function createFakeFetch(contents: Map<string, Buffer>): {
  fetchImpl: typeof fetch
  calls: string[]
} {
  const calls: string[] = []
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push(url)
    const content = contents.get(url)
    if (!content) throw new Error('unexpected fetch')
    return new Response(new Uint8Array(content), { status: 200 })
  }) as typeof fetch
  return { fetchImpl, calls }
}

function makeRecord(localRef: string, overrides: Partial<TripoTaskRecord> = {}): TripoTaskRecord {
  const iso = '2026-12-23T00:00:00.000Z'
  return {
    schemaVersion: 1,
    localRef,
    remoteTaskId: SOURCE_ID,
    capability: 'rig_model',
    model: 'v1.0-20240301',
    createdAt: iso,
    updatedAt: iso,
    pollWindowStartedAt: 1700000000000,
    remoteStatus: 'success',
    outcomeKind: 'files-and-data',
    outputDir: workspace,
    stagingDir: path.join(workspace, '.tripo-staging', localRef),
    finalDir: path.join(workspace, `tripo-${localRef.slice(0, 8)}`),
    localStatus: 'pending_download',
    publication: null,
    ...overrides,
  }
}

function expectedEntry(
  content: Buffer,
  relativePath = 'model.glb',
  role = 'model',
): TripoTaskPublicationExpected {
  return {
    role,
    relativePath,
    bytes: content.length,
    sha256: sha256(content),
  }
}

function writeStagingFile(stagingDir: string, relativePath: string, content: Buffer): void {
  fs.mkdirSync(path.dirname(path.join(stagingDir, relativePath)), { recursive: true })
  fs.writeFileSync(path.join(stagingDir, relativePath), content)
}

function writeTargetFile(targetDir: string, relativePath: string, content: Buffer): void {
  fs.mkdirSync(path.dirname(path.join(targetDir, relativePath)), { recursive: true })
  fs.writeFileSync(path.join(targetDir, relativePath), content)
}

function makeDownloader(options: {
  store: TripoTaskStore
  fixture?: Fixture
  fetchImpl: typeof fetch
  getClientCalls?: TripoRequestOptions[]
  getClient?: () => Promise<TripoSubmitClientBundle>
}): ReturnType<typeof createTripoDownloader> {
  const defaultBundle: TripoSubmitClientBundle = {
    client: {
      async requestJson<T = unknown>(requestOptions: TripoRequestOptions): Promise<T> {
        options.getClientCalls?.push(requestOptions)
        if (!options.fixture) throw new Error('unexpected GET task')
        return options.fixture as unknown as T
      },
    },
    apiKey: KEY,
    files: dummyFiles(),
  }
  const downloaderOptions: TripoDownloaderOptions = {
    store: options.store,
    getClient: options.getClient ?? (async () => defaultBundle),
    fetch: options.fetchImpl,
    now: () => 1_700_000_000_000,
  }
  return createTripoDownloader(downloaderOptions)
}

function wrapFailingStoredWrite(realStore: TripoTaskStore): {
  store: TripoTaskStore
  failures: () => number
} {
  let failed = 0
  const store = {
    profileHome: realStore.profileHome,
    tasksDir: realStore.tasksDir,
    read: (ref: string) => realStore.read(ref),
    list: () => realStore.list(),
    remove: (ref: string) => realStore.remove(ref),
    write: async (record: TripoTaskRecord) => {
      if (record.publication?.state === 'stored') {
        failed += 1
        throw new Error('injected stored record write failure')
      }
      return realStore.write(record)
    },
  } as unknown as TripoTaskStore
  return { store, failures: () => failed }
}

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

let root: string
let workspace: string
let home: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-publish-'))
  workspace = path.join(root, 'workspace')
  home = path.join(root, 'profile-home')
  fs.mkdirSync(workspace)
  fs.mkdirSync(home)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('Tripo publication crash recovery after rename + stored-record write failure', () => {
  it('leaves publishing with complete final files after stored write fails and restart records stored without GET/rename/download', async () => {
    const fixture = loadRigFixture()
    const modelUrl = String((fixture.data.output as Record<string, unknown>).model_url)
    const modelBytes = Buffer.from('published-model-bytes-before-record-failure')
    const fetchMock = createFakeFetch(new Map([[modelUrl, modelBytes]]))
    const realStore = createTripoTaskStore(home)
    const localRef = 'pub_record_fail'
    await realStore.write(makeRecord(localRef))
    const { store: failingStore } = wrapFailingStoredWrite(realStore)
    const downloader = makeDownloader({
      store: failingStore,
      fixture,
      fetchImpl: fetchMock.fetchImpl,
    })
    await expect(downloader.requestDownload(localRef)).rejects.toMatchObject({
      code: 'tripo_download_failed',
      retryable: true,
      details: { stage: 'record-stored', localRef },
    })
    const record = await realStore.read(localRef)
    expect(record?.publication?.state).toBe('publishing')
    expect(record?.publication?.targetDir).toBe(record?.finalDir)
    expect(record?.localStatus).toBe('pending_download')
    const expected = record?.publication?.expected ?? []
    expect(expected).toHaveLength(1)
    const targetDir = record!.publication!.targetDir
    expect(verifyExpectedFiles(targetDir, expected)).toBe(true)
    expect(fs.existsSync(record!.stagingDir)).toBe(false)
    expect(fs.readdirSync(workspace).filter((name) => name.startsWith('tripo-'))).toEqual([
      path.basename(targetDir),
    ])
    const recordPath = path.join(home, 'state', 'tripo', 'tasks', `${localRef}.json`)
    const rawBeforeRestart = fs.readFileSync(recordPath, 'utf8')
    expect(rawBeforeRestart).not.toContain('https://')
    expect(rawBeforeRestart).not.toContain(KEY)
    expect(listFilesRecursive(home)).toEqual([recordPath])

    // Rebuild store/module (restart): only补记 stored; no GET, download or rename.
    const restartedStore = createTripoTaskStore(home)
    let transportCalls = 0
    const transportClient: TripoModuleRequestClient = {
      async requestJson<T = unknown>(): Promise<T> {
        transportCalls += 1
        throw new Error('restart recovery must not query the network')
      },
    }
    const fetchAfterRestart = createFakeFetch(new Map())
    const originalRename = fs.renameSync.bind(fs)
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from) === record!.stagingDir || String(to) === targetDir) {
        throw new Error('restart recovery must not rename the artifact directory')
      }
      return originalRename(from, to)
    })
    const clock = fakeClock()
    const options: TripoModuleOptions = {
      home,
      env: { TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' },
      vault: fakeVault(),
      store: restartedStore,
      files: dummyFiles(),
      transportFactory: (() => transportClient) as unknown as TripoModuleTransportFactory,
      clock,
      downloadFetch: fetchAfterRestart.fetchImpl,
    }
    const module = createTripoModule(options)
    await module.start()
    renameSpy.mockRestore()
    expect(transportCalls).toBe(0)
    expect(fetchAfterRestart.calls).toEqual([])
    const recovered = await restartedStore.read(localRef)
    expect(recovered?.localStatus).toBe('stored')
    expect(recovered?.publication?.state).toBe('stored')
    expect(recovered?.publication?.targetDir).toBe(targetDir)
    expect(verifyExpectedFiles(targetDir, recovered!.publication!.expected)).toBe(true)
    expect(fs.readdirSync(workspace).filter((name) => name.startsWith('tripo-'))).toEqual([
      path.basename(targetDir),
    ])
    expect(listFilesRecursive(home)).toEqual([recordPath])
    const rawAfter = fs.readFileSync(recordPath, 'utf8')
    expect(rawAfter).not.toContain('https://')
    expect(rawAfter).not.toContain(KEY)
    await module.dispose()
  })
})

describe('Tripo publishing recovery without network', () => {
  it('records stored directly when targetDir matches expected (no GET/fetch/rename)', async () => {
    const store = createTripoTaskStore(home)
    const localRef = 'pub_target_match'
    const content = Buffer.from('already-published-complete-artifact')
    const expected = [expectedEntry(content)]
    const base = makeRecord(localRef)
    fs.mkdirSync(base.finalDir, { recursive: true })
    writeTargetFile(base.finalDir, 'model.glb', content)
    await store.write(
      makeRecord(localRef, {
        publication: { state: 'publishing', targetDir: base.finalDir, expected },
      }),
    )
    let getCalls = 0
    let fetchCalls = 0
    const downloader = makeDownloader({
      store,
      fetchImpl: (async () => {
        fetchCalls += 1
        throw new Error('recovery must not fetch')
      }) as typeof fetch,
      getClientCalls: [],
      getClient: async () => {
        getCalls += 1
        throw new Error('recovery must not GET')
      },
    })
    const originalRename = fs.renameSync.bind(fs)
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from) === base.stagingDir || String(to) === base.finalDir) {
        throw new Error('recovery must not rename matching target')
      }
      return originalRename(from, to)
    })
    await downloader.requestDownload(localRef)
    renameSpy.mockRestore()
    expect(getCalls).toBe(0)
    expect(fetchCalls).toBe(0)
    const stored = await store.read(localRef)
    expect(stored?.localStatus).toBe('stored')
    expect(stored?.publication?.state).toBe('stored')
    expect(stored?.publication?.targetDir).toBe(base.finalDir)
    expect(verifyExpectedFiles(base.finalDir, expected)).toBe(true)
  })

  it('retries publish from complete staging when targetDir is missing without downloading again', async () => {
    const store = createTripoTaskStore(home)
    const localRef = 'pub_target_missing'
    const content = Buffer.from('staging-complete-no-target')
    const expected = [expectedEntry(content)]
    const base = makeRecord(localRef)
    writeStagingFile(base.stagingDir, 'model.glb', content)
    await store.write(
      makeRecord(localRef, {
        publication: { state: 'publishing', targetDir: base.finalDir, expected },
      }),
    )
    let getCalls = 0
    let fetchCalls = 0
    const originalRename = fs.renameSync.bind(fs)
    const renameCalls: Array<[string, string]> = []
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from) === base.stagingDir || String(to) === base.finalDir) {
        renameCalls.push([String(from), String(to)])
      }
      return originalRename(from, to)
    })
    const downloader = makeDownloader({
      store,
      fetchImpl: (async () => {
        fetchCalls += 1
        throw new Error('must not fetch')
      }) as typeof fetch,
      getClient: async () => {
        getCalls += 1
        throw new Error('must not GET')
      },
    })
    await downloader.requestDownload(localRef)
    renameSpy.mockRestore()
    expect(getCalls).toBe(0)
    expect(fetchCalls).toBe(0)
    expect(renameCalls).toEqual([[base.stagingDir, base.finalDir]])
    const stored = await store.read(localRef)
    expect(stored?.localStatus).toBe('stored')
    expect(stored?.publication?.state).toBe('stored')
    expect(verifyExpectedFiles(base.finalDir, expected)).toBe(true)
    expect(fs.existsSync(base.stagingDir)).toBe(false)
  })

  it('preserves an externally occupied mismatched targetDir and persists a new unique targetDir during recovery', async () => {
    const store = createTripoTaskStore(home)
    const localRef = 'pub_target_foreign'
    const content = Buffer.from('staging-complete-for-new-target')
    const expected = [expectedEntry(content)]
    const base = makeRecord(localRef)
    fs.mkdirSync(base.finalDir, { recursive: true })
    fs.writeFileSync(path.join(base.finalDir, 'foreign.bin'), 'foreign-data-stays')
    writeStagingFile(base.stagingDir, 'model.glb', content)
    await store.write(
      makeRecord(localRef, {
        publication: { state: 'publishing', targetDir: base.finalDir, expected },
      }),
    )
    let getCalls = 0
    let fetchCalls = 0
    const downloader = makeDownloader({
      store,
      fetchImpl: (async () => {
        fetchCalls += 1
        throw new Error('must not fetch')
      }) as typeof fetch,
      getClient: async () => {
        getCalls += 1
        throw new Error('must not GET')
      },
    })
    await downloader.requestDownload(localRef)
    expect(getCalls).toBe(0)
    expect(fetchCalls).toBe(0)
    const stored = await store.read(localRef)
    expect(stored?.localStatus).toBe('stored')
    expect(stored?.publication?.state).toBe('stored')
    const newTarget = stored!.publication!.targetDir
    expect(newTarget).not.toBe(base.finalDir)
    expect(newTarget.startsWith(`${base.finalDir}-`)).toBe(true)
    expect(fs.readFileSync(path.join(base.finalDir, 'foreign.bin'), 'utf8')).toBe(
      'foreign-data-stays',
    )
    expect(listFilesRecursive(base.finalDir)).toEqual([path.join(base.finalDir, 'foreign.bin')])
    expect(verifyExpectedFiles(newTarget, expected)).toBe(true)
    expect(fs.existsSync(base.stagingDir)).toBe(false)
    expect(
      fs
        .readdirSync(workspace)
        .filter((name) => name.startsWith('tripo-'))
        .sort(),
    ).toEqual([path.basename(base.finalDir), path.basename(newTarget)].sort())
  })

  it('keeps download_failed when staging is corrupt on recovery, then retry refreshes URL and redownloads', async () => {
    const store = createTripoTaskStore(home)
    const localRef = 'pub_staging_corrupt'
    const oldExpected = [expectedEntry(Buffer.from('original-content'), 'model.glb')]
    const base = makeRecord(localRef, {
      capability: 'rig_model',
    })
    writeStagingFile(base.stagingDir, 'model.glb', Buffer.from('corrupted-content'))
    await store.write(
      makeRecord(localRef, {
        publication: { state: 'publishing', targetDir: base.finalDir, expected: oldExpected },
      }),
    )
    let getCalls = 0
    let fetchCalls = 0
    const downloader = makeDownloader({
      store,
      fetchImpl: (async () => {
        fetchCalls += 1
        throw new Error('recovery pass must not fetch')
      }) as typeof fetch,
      getClient: async () => {
        getCalls += 1
        throw new Error('recovery pass must not GET')
      },
    })
    await downloader.requestDownload(localRef)
    expect(getCalls).toBe(0)
    expect(fetchCalls).toBe(0)
    const failed = await store.read(localRef)
    expect(failed?.localStatus).toBe('download_failed')
    expect(failed?.publication).toBeNull()
    expect(failed?.error).toMatchObject({
      code: 'tripo_download_failed',
      retryable: true,
      details: { reason: 'staging_corrupt' },
    })
    expect(fs.existsSync(base.finalDir)).toBe(false)

    // Retry refreshes the target task URL and redownloads fresh content.
    const fixture = loadRigFixture()
    const freshUrl = String((fixture.data.output as Record<string, unknown>).model_url)
    const freshBytes = Buffer.from('fresh-redownloaded-content')
    const fetchMock = createFakeFetch(new Map([[freshUrl, freshBytes]]))
    const retryCalls: TripoRequestOptions[] = []
    const retryDownloader = makeDownloader({
      store,
      fixture,
      fetchImpl: fetchMock.fetchImpl,
      getClientCalls: retryCalls,
    })
    await retryDownloader.requestDownload(localRef)
    expect(retryCalls).toHaveLength(1)
    expect(retryCalls[0]).toMatchObject({
      method: 'GET',
      path: `/tasks/${SOURCE_ID}`,
      safetyClass: 'safe-read',
    })
    expect(fetchMock.calls).toEqual([freshUrl])
    const stored = await store.read(localRef)
    expect(stored?.localStatus).toBe('stored')
    expect(stored?.publication?.state).toBe('stored')
    expect(stored?.publication?.expected).toEqual([
      {
        role: 'model',
        relativePath: 'model.glb',
        bytes: freshBytes.length,
        sha256: sha256(freshBytes),
      },
    ])
    expect(verifyExpectedFiles(base.finalDir, stored!.publication!.expected)).toBe(true)
    const raw = fs.readFileSync(
      path.join(home, 'state', 'tripo', 'tasks', `${localRef}.json`),
      'utf8',
    )
    expect(raw).not.toContain('https://')
    expect(raw).not.toContain(KEY)
    expect(listFilesRecursive(home)).toEqual([
      path.join(home, 'state', 'tripo', 'tasks', `${localRef}.json`),
    ])
  })

  it('recoverTripoPublications leaves stored records untouched and handles missing/corrupt records safely', async () => {
    const store = createTripoTaskStore(home)
    const content = Buffer.from('recover-helper-content')
    const expected = [expectedEntry(content)]
    const base = makeRecord('pub_helper')
    fs.mkdirSync(base.finalDir, { recursive: true })
    writeTargetFile(base.finalDir, 'model.glb', content)
    await store.write(
      makeRecord('pub_helper', {
        publication: { state: 'publishing', targetDir: base.finalDir, expected },
      }),
    )
    await recoverTripoPublications(store, { now: () => 1_700_000_000_000 })
    const stored = await store.read('pub_helper')
    expect(stored?.localStatus).toBe('stored')
    expect(stored?.publication?.state).toBe('stored')
    expect(verifyExpectedFiles(base.finalDir, expected)).toBe(true)
  })
})

describe('Tripo real downloader single-flight during explicit refresh', () => {
  it('does not start a second real download or touch staging twice while the first artifact fetch is pending', async () => {
    const fixture = loadRigFixture()
    const modelUrl = String((fixture.data.output as Record<string, unknown>).model_url)
    const modelBytes = Buffer.from('single-flight-real-downloader-bytes')
    const store = createTripoTaskStore(home)
    const localRef = 'real_inflight_singleflight'
    const record = makeRecord(localRef, {
      capability: 'rig_model',
      model: 'v1.0-20240301',
      outcomeKind: 'files-and-data',
      publication: null,
      localStatus: 'pending_download',
    })
    await store.write(record)
    const fetchCalls: string[] = []
    const releases: Array<() => void> = []
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      fetchCalls.push(url)
      await new Promise<void>((resolve) => releases.push(resolve))
      return new Response(new Uint8Array(modelBytes), { status: 200 })
    }) as typeof fetch
    const transportCalls: TripoRequestOptions[] = []
    const client: TripoModuleRequestClient = {
      async requestJson<T = unknown>(requestOptions: TripoRequestOptions): Promise<T> {
        transportCalls.push(requestOptions)
        return { ...(fixture.data as Record<string, unknown>), task_id: SOURCE_ID } as unknown as T
      },
    }
    const getClient = async (): Promise<TripoSubmitClientBundle> => ({
      client,
      apiKey: KEY,
      files: dummyFiles(),
    })
    const downloader = createTripoDownloader({
      store,
      getClient,
      fetch: fetchImpl,
      now: () => 1_700_000_000_000,
    })
    let requestDownloadCalls = 0
    const port = {
      async requestDownload(localRefArg: string): Promise<void> {
        requestDownloadCalls += 1
        return downloader.requestDownload(localRefArg)
      },
    }
    const timers: Array<{ id: number; due: number; handler: () => void }> = []
    let nextTimerId = 1
    const clock: TripoClock = {
      now: () => 1_700_000_000_000,
      setTimeout(handler, timeoutMs) {
        const id = nextTimerId
        nextTimerId += 1
        timers.push({ id, due: 1_700_000_000_000 + timeoutMs, handler })
        return id
      },
      clearTimeout(handle) {
        const index = timers.findIndex((timer) => timer.id === handle)
        if (index >= 0) timers.splice(index, 1)
      },
    }
    const flushTicks = async (): Promise<void> => {
      for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve))
    }
    const reconciler = createTripoReconciler({
      store,
      getClient,
      downloadPort: port,
      clock,
      random: () => 0.5,
    })
    let refreshing: Promise<unknown> | undefined
    try {
      await reconciler.start()
      const timer = timers.splice(0, 1)[0]
      expect(timer).toBeTruthy()
      timer!.handler()
      await flushTicks()
      expect(requestDownloadCalls).toBe(1)
      expect(fetchCalls).toEqual([modelUrl])
      expect(transportCalls).toHaveLength(1)
      expect(transportCalls[0]).toMatchObject({ method: 'GET', safetyClass: 'safe-read' })

      refreshing = reconciler.getTask(localRef, { refresh: true })
      await flushTicks()
      expect(requestDownloadCalls).toBe(1)
      expect(fetchCalls).toEqual([modelUrl])
      expect(transportCalls).toHaveLength(2)
      expect(transportCalls.every((call) => call.method === 'GET')).toBe(true)
      const during = (await refreshing) as { localStatus?: string; result?: unknown }
      expect(during.localStatus).toBe('pending_download')
      expect(during.result).toBeUndefined()

      for (const release of releases.splice(0)) release()
      for (let i = 0; i < 30; i += 1) {
        const latest = await store.read(localRef)
        if (latest?.localStatus === 'stored') break
        await flushTicks()
      }
      const stored = await store.read(localRef)
      expect(stored?.localStatus).toBe('stored')
      expect(stored?.publication?.state).toBe('stored')
      expect(
        verifyExpectedFiles(stored!.publication!.targetDir, stored!.publication!.expected),
      ).toBe(true)
      expect(requestDownloadCalls).toBe(1)
      expect(fetchCalls).toEqual([modelUrl])
      expect(transportCalls.every((call) => call.method === 'GET')).toBe(true)
      const workspaceDirs = fs.readdirSync(workspace).filter((name) => name.startsWith('tripo-'))
      expect(workspaceDirs).toEqual([path.basename(stored!.publication!.targetDir)])
      const stagingParent = path.join(workspace, '.tripo-staging')
      expect(fs.existsSync(stagingParent) ? fs.readdirSync(stagingParent) : []).toEqual([])
    } finally {
      for (const release of releases.splice(0)) release()
      refreshing?.catch(() => undefined)
      await reconciler.dispose()
    }
  })
})
