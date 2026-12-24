import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTripoModule } from '../../../../runtime/tripo/index.js'
import type {
  TripoModuleOptions,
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
} from '../../../../runtime/tripo/download.js'
import { TripoModuleError } from '../../../../runtime/tripo/errors.js'
import { createTripoReconciler } from '../../../../runtime/tripo/reconciler.js'
import type { TripoClock, TripoDownloadPort } from '../../../../runtime/tripo/reconciler.js'
import { createTripoTaskStore } from '../../../../runtime/tripo/store.js'
import type { TripoTaskRecord, TripoTaskStore } from '../../../../runtime/tripo/store.js'
import { submitTripoTask } from '../../../../runtime/tripo/tasks.js'
import type { TripoSubmitClientBundle } from '../../../../runtime/tripo/tasks.js'
import type { TripoRequestOptions } from '../../../../runtime/tripo/transport.js'
import type { TripoTaskView } from '../../../../runtime/tripo/types.js'

const KEY = 'tsk_live_record_race_test_secret_123456'
const REMOTE_ID = '123e4567-e89b-42d3-a456-426614174000'
const FIXTURE_PATH = path.resolve(
  process.cwd(),
  'tests/fixtures/tripo/responses/text_to_model.json',
)

function fixtureData(): Record<string, unknown> {
  const parsed = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8')) as {
    data: Record<string, unknown>
  }
  return { ...parsed.data, task_id: REMOTE_ID }
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve()
    await new Promise((resolve) => setImmediate(resolve))
  }
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve: (value: T) => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

class FakeClock implements TripoClock {
  nowMs: number
  private nextId = 1
  private readonly timers = new Map<number, { due: number; handler: () => void }>()

  constructor(nowMs = 0) {
    this.nowMs = nowMs
  }

  now(): number {
    return this.nowMs
  }

  setTimeout(handler: () => void, timeoutMs: number): unknown {
    const id = this.nextId
    this.nextId += 1
    this.timers.set(id, { due: this.nowMs + timeoutMs, handler })
    return id
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number)
  }

  pendingCount(): number {
    return this.timers.size
  }

  async advance(ms: number): Promise<void> {
    const target = this.nowMs + ms
    for (;;) {
      let best: [number, { due: number; handler: () => void }] | null = null
      for (const entry of this.timers.entries()) {
        if (entry[1].due > target) continue
        if (!best || entry[1].due < best[1].due) best = entry
      }
      if (!best) break
      this.timers.delete(best[0])
      this.nowMs = best[1].due
      best[1].handler()
      await flushAsync()
    }
    this.nowMs = target
    await flushAsync()
  }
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

interface FakeCall {
  options: TripoRequestOptions
}

type Handler = (options: TripoRequestOptions, index: number) => unknown | Promise<unknown>

function createHarness(options: {
  store: TripoTaskStore
  handler: Handler
  clock?: FakeClock
  downloadPort?: TripoDownloadPort
  realDownloader?: boolean
  downloadFetch?: typeof fetch
  activePollTimeoutMs?: number
}): {
  module: ReturnType<typeof createTripoModule>
  calls: FakeCall[]
  downloads: string[]
  clock: FakeClock
} {
  const clock = options.clock ?? new FakeClock(0)
  const calls: FakeCall[] = []
  const downloads: string[] = []
  const downloadSpy = vi.fn(async (localRef: string) => {
    downloads.push(localRef)
  })
  const transportFactory = (() => ({
    async requestJson<T = unknown>(requestOptions: TripoRequestOptions): Promise<T> {
      calls.push({ options: requestOptions })
      const result = await options.handler(requestOptions, calls.length)
      return result as T
    },
  })) as unknown as TripoModuleTransportFactory
  const moduleOptions: TripoModuleOptions = {
    home,
    env: { TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' },
    vault: createFakeVault(),
    store: options.store,
    files: createFakeFiles(),
    transportFactory,
    clock,
    random: () => 0.5,
    ...(options.realDownloader
      ? {}
      : { downloadPort: options.downloadPort ?? { requestDownload: downloadSpy } }),
    ...(options.downloadFetch ? { downloadFetch: options.downloadFetch } : {}),
    ...(options.activePollTimeoutMs !== undefined
      ? { activePollTimeoutMs: options.activePollTimeoutMs }
      : {}),
  }
  const module = createTripoModule(moduleOptions)
  return { module, calls, downloads, clock }
}

function baseRecord(localRef: string, overrides: Partial<TripoTaskRecord> = {}): TripoTaskRecord {
  const iso = '2026-12-23T00:00:00.000Z'
  return {
    schemaVersion: 1,
    localRef,
    remoteTaskId: REMOTE_ID,
    capability: 'text_to_model',
    model: 'v3.5-20261108',
    requestSummary: { inputs: [] },
    externalTaskIdLabel: `text_to_model:${REMOTE_ID}`,
    createdAt: iso,
    updatedAt: iso,
    pollWindowStartedAt: 1700000000000,
    remoteStatus: 'queued',
    outcomeKind: 'files',
    outputDir: workspace,
    stagingDir: path.join(workspace, '.tripo-staging', localRef),
    finalDir: path.join(workspace, `tripo-${localRef.slice(0, 8)}`),
    localStatus: null,
    publication: null,
    submissionUncertain: false,
    ...overrides,
  }
}

function sha256(content: Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex')
}

let root: string
let home: string
let workspace: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-record-race-'))
  home = path.join(root, 'profile-home')
  workspace = path.join(root, 'workspace')
  fs.mkdirSync(home)
  fs.mkdirSync(workspace)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('Tripo single-task refresh observation tickets', () => {
  it('reserves persistent tickets before GET and rejects a response from an older ticket', async () => {
    const store = createTripoTaskStore(home)
    await store.write(baseRecord('race_ticket'))
    const first = deferred<unknown>()
    const second = deferred<unknown>()
    const pending: Array<ReturnType<typeof deferred<unknown>>> = [first, second]
    const harness = createHarness({
      store,
      handler: () => pending.shift()!.promise,
    })

    const older = harness.module.task('race_ticket', { refresh: true })
    await flushAsync()
    expect(harness.calls).toHaveLength(1)
    const afterFirstReservation = await store.read('race_ticket')
    expect(afterFirstReservation?.observationIssued).toBe(1)
    expect(afterFirstReservation?.observationAccepted).toBeUndefined()

    const newer = harness.module.task('race_ticket', { refresh: true })
    await flushAsync()
    expect(harness.calls).toHaveLength(2)
    const afterSecondReservation = await store.read('race_ticket')
    expect(afterSecondReservation?.observationIssued).toBe(2)
    expect(afterSecondReservation?.observationAccepted).toBeUndefined()

    second.resolve({
      task_id: REMOTE_ID,
      status: 'success',
      progress: 100,
      credits_consumed: 30,
      cost_amount: '0.30',
      currency: 'USD',
    })
    const newerView = await newer
    expect(newerView.remoteStatus).toBe('success')
    expect(newerView.progress).toBe(100)
    expect(harness.downloads).toEqual(['race_ticket'])

    first.resolve({
      task_id: REMOTE_ID,
      status: 'running',
      progress: 5,
      credits_consumed: 1,
      cost_amount: '0.01',
      currency: 'USD',
    })
    const olderView = await older
    expect(olderView.remoteStatus).toBe('success')
    expect(olderView.progress).toBe(100)
    const final = await store.read('race_ticket')
    expect(final).toMatchObject({
      remoteStatus: 'success',
      progress: 100,
      creditsConsumed: 30,
      costAmount: '0.30',
      currency: 'USD',
      localStatus: 'pending_download',
      observationIssued: 2,
      observationAccepted: 2,
    })
    expect(harness.downloads).toEqual(['race_ticket'])
  })

  it('rejects an older ticket even when it arrives after a newer success with a local error', async () => {
    const store = createTripoTaskStore(home)
    await store.write(
      baseRecord('race_stale_error', {
        remoteStatus: 'running',
        localStatus: 'download_failed',
        error: {
          code: 'tripo_download_failed',
          message: 'local delivery failed',
          retryable: true,
        },
      }),
    )
    const first = deferred<unknown>()
    const second = deferred<unknown>()
    const pending = [first, second]
    const harness = createHarness({
      store,
      handler: () => pending.shift()!.promise,
    })

    const older = harness.module.task('race_stale_error', { refresh: true })
    await flushAsync()
    const newer = harness.module.task('race_stale_error', { refresh: true })
    await flushAsync()
    second.resolve({ task_id: REMOTE_ID, status: 'running', progress: 60 })
    await newer
    first.resolve({ task_id: REMOTE_ID, status: 'success', progress: 100 })
    await older
    const final = await store.read('race_stale_error')
    expect(final).toMatchObject({
      remoteStatus: 'running',
      progress: 60,
      localStatus: 'download_failed',
      observationAccepted: 2,
    })
    expect(final?.error).toMatchObject({ code: 'tripo_download_failed' })
    expect(final?.error?.message).toBe('local delivery failed')
    expect(harness.downloads).toEqual([])
  })

  it('does not send GET when reserving the observation ticket fails', async () => {
    const store = createTripoTaskStore(home)
    await store.write(baseRecord('race_reserve_fail'))
    const harness = createHarness({
      store,
      handler: () => {
        throw new Error('GET must not be sent')
      },
    })
    const writeSpy = vi.spyOn(store, 'write').mockRejectedValueOnce(new Error('disk unavailable'))
    await expect(harness.module.task('race_reserve_fail', { refresh: true })).rejects.toThrow(
      'disk unavailable',
    )
    expect(harness.calls).toEqual([])
    writeSpy.mockRestore()
    const record = await store.read('race_reserve_fail')
    expect(record?.observationIssued).toBeUndefined()
    expect(record?.observationAccepted).toBeUndefined()

    const waitSpy = vi.spyOn(store, 'write').mockRejectedValueOnce(new Error('disk unavailable'))
    const view = await harness.module.wait('race_reserve_fail', 1000)
    expect(view.localRef).toBe('race_reserve_fail')
    expect(waitSpy).toHaveBeenCalled()
    expect(harness.calls).toEqual([])
    waitSpy.mockRestore()
  })

  it('keeps observationAccepted unchanged when a reserved request fails and reservation alone does not wake wait', async () => {
    const clock = new FakeClock(1000)
    const store = createTripoTaskStore(home)
    await store.write(baseRecord('race_wait_ticket', { remoteStatus: 'running', progress: 10 }))
    const requests: Array<ReturnType<typeof deferred<unknown>>> = []
    const harness = createHarness({
      store,
      clock,
      handler: () => {
        const item = deferred<unknown>()
        requests.push(item)
        return item.promise
      },
    })
    const waiting = harness.module.wait('race_wait_ticket', 5000)
    await flushAsync()
    expect(requests).toHaveLength(1)
    requests[0].resolve({ task_id: REMOTE_ID, status: 'running', progress: 20 })
    await flushAsync()
    const waiterResult: { view: TripoTaskView | null } = { view: null }
    let waitResolved = false
    void waiting.then((view) => {
      waitResolved = true
      waiterResult.view = view
    })
    await flushAsync()
    expect(waitResolved).toBe(false)

    const refresh = harness.module.task('race_wait_ticket', { refresh: true })
    const refreshError = refresh.catch((error: unknown) => error)
    await flushAsync()
    expect(requests).toHaveLength(2)
    const reserved = await store.read('race_wait_ticket')
    expect(reserved?.observationIssued).toBe(2)
    expect(reserved?.observationAccepted).toBe(1)
    await clock.advance(100)
    await flushAsync()
    expect(waitResolved).toBe(false)

    requests[1].resolve({ task_id: REMOTE_ID, status: 42 })
    expect(await refreshError).toMatchObject({
      code: 'tripo_upstream_unavailable',
    })
    const afterFailure = await store.read('race_wait_ticket')
    expect(afterFailure?.observationIssued).toBe(2)
    expect(afterFailure?.observationAccepted).toBe(1)
    expect(afterFailure?.remoteStatus).toBe('running')
    expect(afterFailure?.progress).toBe(20)
    await clock.advance(4900)
    await flushAsync()
    expect(waitResolved).toBe(true)
    expect(waiterResult.view?.progress).toBe(20)
    await harness.module.dispose()
  })

  it('applies a valid newer success once and keeps terminal sticky on later refresh', async () => {
    const store = createTripoTaskStore(home)
    await store.write(baseRecord('race_success_once'))
    let call = 0
    const harness = createHarness({
      store,
      handler: () => {
        call += 1
        if (call === 1) {
          return {
            task_id: REMOTE_ID,
            status: 'success',
            progress: 100,
            credits_consumed: 30,
            cost_amount: '0.30',
            currency: 'USD',
          }
        }
        return { task_id: REMOTE_ID, status: 'running', progress: 5 }
      },
    })
    const first = await harness.module.task('race_success_once', { refresh: true })
    expect(first.localStatus).toBe('pending_download')
    expect(first.result).toBeUndefined()
    expect(harness.downloads).toEqual(['race_success_once'])
    const stored = await store.read('race_success_once')
    expect(stored).toMatchObject({
      remoteStatus: 'success',
      progress: 100,
      observationIssued: 1,
      observationAccepted: 1,
    })

    const second = await harness.module.task('race_success_once', { refresh: true })
    expect(second.remoteStatus).toBe('success')
    expect(second.progress).toBe(100)
    expect(harness.downloads).toEqual(['race_success_once'])
    const after = await store.read('race_success_once')
    expect(after?.observationIssued).toBe(2)
    expect(after?.observationAccepted).toBe(2)
    expect(after?.remoteStatus).toBe('success')
    expect(after?.progress).toBe(100)
  })
})

describe('Tripo refresh after a real downloader stores delivery', () => {
  function createArtifactFetch(): { fetchImpl: typeof fetch; calls: string[] } {
    const calls: string[] = []
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push(url)
      const body = Buffer.from(`artifact:${url}`)
      return new Response(new Uint8Array(body), { status: 200 })
    }) as typeof fetch
    return { fetchImpl, calls }
  }

  function makeDownloader(
    store: TripoTaskStore,
    data: Record<string, unknown>,
    fetchImpl: typeof fetch,
  ): ReturnType<typeof createTripoDownloader> {
    const bundle: TripoSubmitClientBundle = {
      client: {
        async requestJson<T = unknown>(): Promise<T> {
          return data as T
        },
      },
      apiKey: KEY,
      files: createFakeFiles(),
    }
    return createTripoDownloader({
      store,
      getClient: async () => bundle,
      fetch: fetchImpl,
      now: () => 1000,
    })
  }

  for (const variant of ['task', 'wait'] as const) {
    it(`keeps stored after a late ${variant} refresh and does not re-download on restart`, async () => {
      const clock = new FakeClock(0)
      const store = createTripoTaskStore(home)
      const seeded = baseRecord('race_publish', {
        remoteStatus: 'success',
        localStatus: 'pending_download',
      })
      await store.write(seeded)
      const refreshDeferred = deferred<unknown>()
      const data = fixtureData()
      const harness = createHarness({
        store,
        clock,
        handler: () => refreshDeferred.promise,
      })
      const artifactFetch = createArtifactFetch()
      const downloader = makeDownloader(store, data, artifactFetch.fetchImpl)

      const refreshPromise =
        variant === 'task'
          ? harness.module.task('race_publish', { refresh: true })
          : harness.module.wait('race_publish', 5000)
      await flushAsync()
      expect(harness.calls).toHaveLength(1)

      await downloader.requestDownload('race_publish')
      const storedBeforeRefresh = await store.read('race_publish')
      expect(storedBeforeRefresh?.localStatus).toBe('stored')
      expect(storedBeforeRefresh?.publication?.state).toBe('stored')
      const targetDir = storedBeforeRefresh!.publication!.targetDir
      const expected = storedBeforeRefresh!.publication!.expected
      expect(artifactFetch.calls).toHaveLength(expected.length)

      refreshDeferred.resolve(data)
      const view = await refreshPromise
      expect(view.localStatus).toBe('stored')
      expect(view.result?.artifacts).toHaveLength(expected.length)
      const final = await store.read('race_publish')
      expect(final?.localStatus).toBe('stored')
      expect(final?.publication?.state).toBe('stored')
      expect(final?.publication?.targetDir).toBe(targetDir)
      expect(final?.publication?.expected).toEqual(expected)
      expect(final?.observationAccepted).toBe(2)
      for (const entry of expected) {
        const filePath = path.resolve(targetDir, entry.relativePath)
        expect(fs.existsSync(filePath)).toBe(true)
        expect(sha256(fs.readFileSync(filePath))).toBe(entry.sha256)
      }
      expect(artifactFetch.calls).toHaveLength(expected.length)

      const afterRefresh = await harness.module.task('race_publish')
      expect(afterRefresh.localStatus).toBe('stored')
      expect(harness.calls).toHaveLength(1)

      // Restart with the same home/workspace; background recovery must not fetch again.
      const restartClock = new FakeClock(10000)
      const restartStore = createTripoTaskStore(home)
      const unexpected = vi.fn(() => {
        throw new Error('unexpected network on restart')
      })
      const restart = createHarness({
        store: restartStore,
        clock: restartClock,
        handler: unexpected,
        realDownloader: true,
        downloadFetch: unexpected as unknown as typeof fetch,
      })
      await restart.module.start()
      await restartClock.advance(1000)
      expect(unexpected).not.toHaveBeenCalled()
      expect(restart.downloads).toEqual([])
      const dirs = fs
        .readdirSync(workspace)
        .filter((name) => name.startsWith(`tripo-${'race_publish'.slice(0, 8)}`))
      expect(dirs).toEqual([path.basename(targetDir)])
      for (const entry of expected) {
        const filePath = path.resolve(targetDir, entry.relativePath)
        expect(sha256(fs.readFileSync(filePath))).toBe(entry.sha256)
      }
      await restart.module.dispose()
      await harness.module.dispose()
      await downloader.requestDownload('race_publish')
      expect(artifactFetch.calls).toHaveLength(expected.length)
    })
  }
})

describe('Tripo background batch reconciliation races', () => {
  function makeArtifactFetch(): { fetchImpl: typeof fetch; calls: string[] } {
    const calls: string[] = []
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push(url)
      return new Response(new Uint8Array(Buffer.from(`artifact:${url}`)), { status: 200 })
    }) as typeof fetch
    return { fetchImpl, calls }
  }

  for (const status of ['success', 'running'] as const) {
    it(`keeps a real stored delivery when a slow batch response arrives with ${status}`, async () => {
      const clock = new FakeClock(0)
      const store = createTripoTaskStore(home)
      await store.write(
        baseRecord('race_slow_batch', {
          remoteStatus: 'running',
          pollWindowStartedAt: 0,
        }),
      )
      const fixture = fixtureData()
      const artifactFetch = makeArtifactFetch()
      const listDeferred = deferred<unknown>()
      const harness = createHarness({
        clock,
        store,
        realDownloader: true,
        downloadFetch: artifactFetch.fetchImpl,
        handler: (options) => {
          if (options.path === '/tasks/list') return listDeferred.promise
          if (options.method === 'GET' && options.path === `/tasks/${REMOTE_ID}`) {
            return fixture
          }
          throw new Error(`unexpected request ${options.path}`)
        },
      })
      await harness.module.start()
      await clock.advance(1000)
      expect(harness.calls).toHaveLength(1)
      expect(harness.calls[0]?.options.path).toBe('/tasks/list')
      expect((await store.read('race_slow_batch'))?.observationIssued).toBe(1)

      const refreshed = await harness.module.task('race_slow_batch', { refresh: true })
      expect(refreshed.localStatus).toBe('stored')
      expect(refreshed.result?.artifacts?.length).toBeGreaterThan(0)
      const stored = await store.read('race_slow_batch')
      expect(stored?.localStatus).toBe('stored')
      expect(stored?.publication?.state).toBe('stored')
      const targetDir = stored!.publication!.targetDir
      const expected = stored!.publication!.expected
      const fetchCount = artifactFetch.calls.length
      expect(fetchCount).toBe(expected.length)
      expect(stored?.observationAccepted).toBe(3)

      listDeferred.resolve({
        tasks: {
          [REMOTE_ID]: {
            task_id: REMOTE_ID,
            status,
            progress: status === 'success' ? 100 : 50,
            credits_consumed: status === 'success' ? 30 : 1,
            cost_amount: status === 'success' ? '0.30' : '0.01',
            currency: 'USD',
          },
        },
        missed: [],
      })
      await flushAsync()
      await flushAsync()
      const final = await store.read('race_slow_batch')
      expect(final?.localStatus).toBe('stored')
      expect(final?.publication?.state).toBe('stored')
      expect(final?.publication?.targetDir).toBe(targetDir)
      expect(final?.publication?.expected).toEqual(expected)
      expect(final?.observationAccepted).toBe(3)
      expect(artifactFetch.calls).toHaveLength(fetchCount)
      const view = await harness.module.task('race_slow_batch')
      expect(view.localStatus).toBe('stored')
      expect(view.result?.artifacts).toHaveLength(expected.length)
      const listed = await harness.module.tasks()
      expect(listed[0]?.localStatus).toBe('stored')
      await harness.module.dispose()
    })
  }

  it('aborts the whole batch without sending when any target ticket reservation fails', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    await store.write(
      baseRecord('rec_batch_res_a', {
        remoteTaskId: '123e4567-e89b-42d3-a456-426614174001',
        remoteStatus: 'running',
        pollWindowStartedAt: 0,
      }),
    )
    await store.write(
      baseRecord('rec_batch_res_b', {
        remoteTaskId: '123e4567-e89b-42d3-a456-426614174002',
        remoteStatus: 'running',
        pollWindowStartedAt: 0,
      }),
    )
    const harness = createHarness({
      clock,
      store,
      handler: () => {
        throw new Error('/tasks/list must not be sent after reservation failure')
      },
    })
    await harness.module.start()
    const originalWrite = store.write.bind(store)
    let writes = 0
    const writeSpy = vi.spyOn(store, 'write').mockImplementation(async (record) => {
      writes += 1
      if (writes === 2) throw new Error('injected reservation write failure')
      return originalWrite(record)
    })
    await clock.advance(1000)
    await flushAsync()
    writeSpy.mockRestore()
    expect(harness.calls).toEqual([])
    expect(writes).toBe(2)
    const first = await store.read('rec_batch_res_a')
    const second = await store.read('rec_batch_res_b')
    expect(first?.observationIssued).toBe(1)
    expect(first?.observationAccepted).toBeUndefined()
    expect(second?.observationIssued).toBeUndefined()
    expect(second?.observationAccepted).toBeUndefined()
    expect(first?.remoteStatus).toBe('running')
    expect(second?.remoteStatus).toBe('running')
    await harness.module.dispose()
  })

  it('rejects an older batch observation after a newer explicit success and still advances newer batches', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    await store.write(
      baseRecord('race_batch_order', {
        remoteStatus: 'running',
        pollWindowStartedAt: 0,
      }),
    )
    const listDeferred = deferred<unknown>()
    let listCalls = 0
    const harness = createHarness({
      clock,
      store,
      handler: (options) => {
        if (options.path === '/tasks/list') {
          listCalls += 1
          return listDeferred.promise
        }
        if (options.path === `/tasks/${REMOTE_ID}`) {
          return {
            task_id: REMOTE_ID,
            status: 'success',
            progress: 100,
            credits_consumed: 30,
            cost_amount: '0.30',
            currency: 'USD',
          }
        }
        throw new Error(`unexpected path ${options.path}`)
      },
    })
    await harness.module.start()
    await clock.advance(1000)
    expect(listCalls).toBe(1)
    expect((await store.read('race_batch_order'))?.observationIssued).toBe(1)

    const refreshed = await harness.module.task('race_batch_order', { refresh: true })
    expect(refreshed.remoteStatus).toBe('success')
    expect(refreshed.progress).toBe(100)
    expect(harness.downloads).toEqual(['race_batch_order'])
    const afterRefresh = await store.read('race_batch_order')
    expect(afterRefresh?.observationIssued).toBe(2)
    expect(afterRefresh?.observationAccepted).toBe(2)

    listDeferred.resolve({
      tasks: {
        [REMOTE_ID]: {
          task_id: REMOTE_ID,
          status: 'running',
          progress: 5,
          credits_consumed: 1,
          cost_amount: '0.01',
        },
      },
      missed: [],
    })
    await flushAsync()
    await flushAsync()
    const final = await store.read('race_batch_order')
    expect(final).toMatchObject({
      remoteStatus: 'success',
      progress: 100,
      creditsConsumed: 30,
      costAmount: '0.30',
      observationIssued: 2,
      observationAccepted: 2,
    })
    expect(harness.downloads).toEqual(['race_batch_order'])
    await harness.module.dispose()
  })

  it('lets later batches advance progress with fresh tickets', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    await store.write(
      baseRecord('race_batch_progress', {
        remoteStatus: 'running',
        progress: 10,
        pollWindowStartedAt: 0,
      }),
    )
    let calls = 0
    const harness = createHarness({
      clock,
      store,
      handler: () => {
        calls += 1
        return {
          tasks: {
            [REMOTE_ID]: {
              task_id: REMOTE_ID,
              status: 'running',
              progress: calls === 1 ? 20 : 30,
            },
          },
          missed: [],
        }
      },
    })
    await harness.module.start()
    await clock.advance(1000)
    await flushAsync()
    expect((await store.read('race_batch_progress'))?.progress).toBe(20)
    expect((await store.read('race_batch_progress'))?.observationAccepted).toBe(1)
    await clock.advance(1500)
    await flushAsync()
    const final = await store.read('race_batch_progress')
    expect(final?.progress).toBe(30)
    expect(final?.observationIssued).toBe(2)
    expect(final?.observationAccepted).toBe(2)
    expect(calls).toBe(2)
    await harness.module.dispose()
  })
})

describe('Tripo cycle poll-window and pause conditional writes', () => {
  function staleSnapshotOf(
    latest: TripoTaskRecord,
    overrides: Partial<TripoTaskRecord> = {},
  ): TripoTaskRecord {
    const stale: TripoTaskRecord = {
      ...latest,
      progress: 20,
      publication: null,
      inlineData: { stale: true },
      externalTaskIdLabel: 'stale-label',
      error: { code: 'tripo_stale_error', message: 'stale error', retryable: true },
      ...overrides,
    }
    return stale
  }

  it('seeds pollWindowStartedAt from the latest record without restoring stale snapshot fields', async () => {
    const clock = new FakeClock(1000)
    const store = createTripoTaskStore(home)
    const latest = baseRecord('race_seed_window', {
      remoteStatus: 'running',
      pollWindowStartedAt: undefined,
      progress: 80,
      publication: {
        state: 'publishing',
        targetDir: path.join(workspace, 'target'),
        expected: [{ role: 'model', relativePath: 'model.glb', bytes: 1, sha256: 'a'.repeat(64) }],
      },
      inlineData: { latest: true },
      error: { code: 'tripo_latest_error', message: 'latest error', retryable: true },
      externalTaskIdLabel: 'latest-label',
    })
    await store.write(latest)
    const stale = staleSnapshotOf(latest)
    const harness = createHarness({
      clock,
      store,
      handler: () => ({ tasks: {}, missed: [] }),
    })
    const listSpy = vi.spyOn(store, 'list').mockResolvedValue({
      records: [stale],
      errors: [],
    })
    await harness.module.start()
    await clock.advance(1000)
    await flushAsync()
    listSpy.mockRestore()
    const record = await store.read('race_seed_window')
    expect(record?.pollWindowStartedAt).toBe(2000)
    expect(record?.progress).toBe(80)
    expect(record?.publication).toEqual(latest.publication)
    expect(record?.inlineData).toEqual({ latest: true })
    expect(record?.error?.code).toBe('tripo_latest_error')
    expect(record?.error?.message).toBe('latest error')
    expect(record?.externalTaskIdLabel).toBe('latest-label')
    await harness.module.dispose()
  })

  it('pauses a timed-out active record from the latest record without restoring stale fields', async () => {
    const clock = new FakeClock(2000)
    const store = createTripoTaskStore(home)
    const latest = baseRecord('race_pause_latest', {
      remoteStatus: 'running',
      pollWindowStartedAt: 0,
      progress: 80,
      localStatus: 'pending_download',
      publication: {
        state: 'publishing',
        targetDir: path.join(workspace, 'target'),
        expected: [{ role: 'model', relativePath: 'model.glb', bytes: 1, sha256: 'a'.repeat(64) }],
      },
      inlineData: { latest: true },
      externalTaskIdLabel: 'latest-label',
    })
    await store.write(latest)
    const stale = staleSnapshotOf(latest, { localStatus: null })
    const harness = createHarness({
      clock,
      store,
      activePollTimeoutMs: 1000,
      handler: () => ({ tasks: {}, missed: [] }),
    })
    const listSpy = vi.spyOn(store, 'list').mockResolvedValue({
      records: [stale],
      errors: [],
    })
    await harness.module.start()
    await clock.advance(1000)
    await flushAsync()
    listSpy.mockRestore()
    const record = await store.read('race_pause_latest')
    expect(record?.pollPausedReason).toBe('active_timeout')
    expect(record?.error?.code).toBe('tripo_task_poll_timeout')
    expect(record?.progress).toBe(80)
    expect(record?.localStatus).toBe('pending_download')
    expect(record?.publication).toEqual(latest.publication)
    expect(record?.inlineData).toEqual({ latest: true })
    expect(record?.externalTaskIdLabel).toBe('latest-label')
    await harness.module.dispose()
  })

  it('resets an explicit polling window against the latest committed record', async () => {
    const clock = new FakeClock(5000)
    const store = createTripoTaskStore(home)
    const latest = baseRecord('race_explicit_reset', {
      remoteStatus: 'running',
      progress: 10,
      pollWindowStartedAt: 100,
      pollPausedReason: 'active_timeout',
      error: {
        code: 'tripo_task_poll_timeout',
        message: 'Tripo active task polling window expired',
        retryable: true,
      },
    })
    await store.write(latest)
    const harness = createHarness({
      clock,
      store,
      handler: () => ({ task_id: REMOTE_ID, status: 'running', progress: 20 }),
    })
    const originalTransact = store.transact.bind(store)
    let transactCalls = 0
    const transactSpy = vi.spyOn(store, 'transact').mockImplementation(async (localRef, change) => {
      transactCalls += 1
      if (transactCalls === 2) {
        await originalTransact(localRef, (current) => ({
          ...current!,
          inlineData: { latest: true },
          publication: {
            state: 'publishing',
            targetDir: path.join(workspace, 'target'),
            expected: [
              { role: 'model', relativePath: 'model.glb', bytes: 1, sha256: 'a'.repeat(64) },
            ],
          },
        }))
      }
      return originalTransact(localRef, change)
    })
    const view = await harness.module.task('race_explicit_reset', { refresh: true })
    transactSpy.mockRestore()
    expect(view.remoteStatus).toBe('running')
    expect(view.progress).toBe(20)
    const record = await store.read('race_explicit_reset')
    expect(record?.pollWindowStartedAt).toBe(5000)
    expect(record?.pollPausedReason).toBeUndefined()
    expect(record?.error).toBeUndefined()
    expect(record?.inlineData).toEqual({ latest: true })
    expect(record?.publication?.state).toBe('publishing')
  })
})

describe('Tripo submit concurrent transactions', () => {
  it('rejects a localRef collision before POST and preserves the existing record', async () => {
    const store = createTripoTaskStore(home)
    const existing = baseRecord('fixed_collision', {
      capability: 'text_to_model',
      progress: 33,
    })
    await store.write(existing)
    let postCalls = 0
    const bundle: TripoSubmitClientBundle = {
      client: {
        async requestJson<T = unknown>(): Promise<T> {
          postCalls += 1
          throw new Error('collision must not POST')
        },
      },
      apiKey: KEY,
      files: createFakeFiles(),
    }
    const error = await submitTripoTask(
      {
        store,
        getClient: async () => bundle,
        generateLocalRef: () => 'fixed_collision',
      },
      {
        capability: 'text_to_model',
        model: 'v3.5-20261108',
        inputs: { prompt: { kind: 'text', value: 'a cat' } },
      },
      { workspaceDir: workspace },
    ).catch((caught: unknown) => caught)
    expect(error).toMatchObject({
      code: 'tripo_invalid_request',
      details: { field: 'localRef', reason: 'local_ref_exists' },
    })
    expect(postCalls).toBe(0)
    const preserved = await store.read('fixed_collision')
    expect(preserved?.progress).toBe(33)
    expect(preserved?.remoteTaskId).toBe(REMOTE_ID)
    expect(preserved?.capability).toBe('text_to_model')
  })

  for (const outcome of ['success', 'failure', 'uncertain'] as const) {
    it(`preserves an independent concurrent update during a billable POST (${outcome})`, async () => {
      const store = createTripoTaskStore(home)
      let concurrentApplied = false
      const harness = createHarness({
        store,
        handler: async () => {
          const records = (await store.list()).records
          const target = records.find((entry) => entry.localRef !== 'source')
          const localRef = target?.localRef ?? records[0]!.localRef
          await store.transact(localRef, (latest) => ({
            ...latest!,
            progress: 77,
            creditsConsumed: 9,
          }))
          concurrentApplied = true
          if (outcome === 'success') return { task_id: REMOTE_ID }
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
            message: 'POST timeout',
            retryable: false,
            safetyClass: 'billable-submit',
          })
        },
      })
      const submitted = harness.module.submit(
        {
          capability: 'text_to_model',
          model: 'v3.5-20261108',
          inputs: { prompt: { kind: 'text', value: 'a cat' } },
        },
        { workspaceDir: workspace },
      )
      const outcomeResult = await submitted.then(
        (view) => ({ view }),
        (error: unknown) => ({ error }),
      )
      expect(concurrentApplied).toBe(true)
      const records = (await store.list()).records
      const record = records.find((entry) => entry.capability === 'text_to_model')
      expect(record).toBeTruthy()
      expect(record?.progress).toBe(77)
      expect(record?.creditsConsumed).toBe(9)
      if (outcome === 'success') {
        expect(record?.remoteTaskId).toBe(REMOTE_ID)
        expect(record?.remoteStatus).toBe('queued')
        expect(record?.submissionUncertain).toBe(false)
        expect('view' in outcomeResult).toBe(true)
      } else if (outcome === 'failure') {
        expect(record?.remoteTaskId).toBeUndefined()
        expect(record?.localStatus).toBeNull()
        expect(record?.submissionUncertain).toBe(false)
        expect(record?.error?.code).toBe('tripo_insufficient_balance')
        expect('error' in outcomeResult).toBe(true)
      } else {
        expect(record?.remoteTaskId).toBeUndefined()
        expect(record?.localStatus).toBe('submission_uncertain')
        expect(record?.submissionUncertain).toBe(true)
        expect(record?.error?.code).toBe('tripo_submission_uncertain')
        expect('error' in outcomeResult).toBe(true)
      }
    })
  }
})

describe('Tripo downloader publication transactions', () => {
  function rigCheckFixture(): Record<string, unknown> {
    const file = path.resolve(process.cwd(), 'tests/fixtures/tripo/responses/rig_check.json')
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { data: Record<string, unknown> }
    return { ...parsed.data, task_id: REMOTE_ID, status: 'success' }
  }

  function makeDownloader(
    store: TripoTaskStore,
    requestHandler: () => Promise<unknown> | unknown,
    fetchImpl: typeof fetch,
  ): ReturnType<typeof createTripoDownloader> {
    const bundle: TripoSubmitClientBundle = {
      client: {
        async requestJson<T = unknown>(): Promise<T> {
          return (await requestHandler()) as T
        },
      },
      apiKey: KEY,
      files: createFakeFiles(),
    }
    return createTripoDownloader({
      store,
      getClient: async () => bundle,
      fetch: fetchImpl,
      now: () => 1000,
    })
  }

  it('preserves concurrent remote progress and costs through every publication transaction', async () => {
    const store = createTripoTaskStore(home)
    const seeded = baseRecord('race_download_fields', {
      remoteStatus: 'success',
      progress: 100,
      localStatus: 'pending_download',
    })
    await store.write(seeded)
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      await store.transact('race_download_fields', (latest) => ({
        ...latest!,
        progress: 88,
        creditsConsumed: 44,
        costAmount: '0.44',
        currency: 'USD',
      }))
      return new Response(new Uint8Array(Buffer.from(`bytes:${url}`)), { status: 200 })
    }) as typeof fetch
    const data = fixtureData()
    const downloader = makeDownloader(store, () => data, fetchImpl)
    await downloader.requestDownload('race_download_fields')
    const final = await store.read('race_download_fields')
    expect(final).toMatchObject({
      remoteStatus: 'success',
      progress: 88,
      creditsConsumed: 44,
      costAmount: '0.44',
      currency: 'USD',
      localStatus: 'stored',
    })
    expect(final?.publication?.state).toBe('stored')
    const view = await createTripoModule({
      home,
      env: { TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' },
      vault: createFakeVault(),
      store,
      files: createFakeFiles(),
      transportFactory: (() => ({
        async requestJson() {
          throw new Error('no network')
        },
      })) as unknown as TripoModuleTransportFactory,
    }).task('race_download_fields')
    expect(view.localStatus).toBe('stored')
    expect(view.result?.artifacts).toHaveLength(final!.publication!.expected.length)
    for (const entry of final!.publication!.expected) {
      const file = path.resolve(final!.publication!.targetDir, entry.relativePath)
      expect(fs.existsSync(file)).toBe(true)
      expect(sha256(fs.readFileSync(file))).toBe(entry.sha256)
    }
  })

  it('keeps completed_inline data when progress updates during pure data settlement and a late refresh returns', async () => {
    const store = createTripoTaskStore(home)
    await store.write(
      baseRecord('race_inline_data', {
        capability: 'rig_check',
        model: undefined,
        remoteStatus: 'success',
        outcomeKind: 'data',
        localStatus: null,
        progress: 100,
      }),
    )
    const data = rigCheckFixture()
    delete data.progress
    delete data.credits_consumed
    let fetchCalls = 0
    const fetchImpl = (async () => {
      fetchCalls += 1
      throw new Error('pure data must not fetch artifacts')
    }) as typeof fetch
    const downloader = makeDownloader(
      store,
      async () => {
        await store.transact('race_inline_data', (latest) => ({
          ...latest!,
          progress: 66,
          creditsConsumed: 12,
        }))
        return data
      },
      fetchImpl,
    )
    await downloader.requestDownload('race_inline_data')
    const completed = await store.read('race_inline_data')
    expect(completed?.localStatus).toBe('completed_inline')
    expect(completed?.inlineData).toBeTruthy()
    expect(completed?.progress).toBe(66)
    expect(completed?.creditsConsumed).toBe(12)
    expect(completed?.publication).toBeNull()
    expect(fetchCalls).toBe(0)

    const refreshDeferred = deferred<unknown>()
    const harness = createHarness({
      store,
      handler: (options) => {
        if (options.method === 'GET' && options.path === `/tasks/${REMOTE_ID}`) {
          return refreshDeferred.promise
        }
        throw new Error(`unexpected request ${options.path}`)
      },
    })
    const refreshing = harness.module.task('race_inline_data', { refresh: true })
    await flushAsync()
    refreshDeferred.resolve({
      task_id: REMOTE_ID,
      status: 'success',
      progress: 100,
      output: {},
    })
    const view = await refreshing
    expect(view.localStatus).toBe('completed_inline')
    expect(view.result).toEqual({
      outcomeKind: 'data',
      data: completed!.inlineData,
    })
    const final = await store.read('race_inline_data')
    expect(final?.localStatus).toBe('completed_inline')
    expect(final?.inlineData).toEqual(completed!.inlineData)
    expect(final?.publication).toBeNull()
    expect(final?.progress).toBe(100)
    expect(fetchCalls).toBe(0)
  })
})

describe('Tripo late failure and recovery conditional transitions', () => {
  function rigFixtureWithId(): Record<string, unknown> {
    const file = path.resolve(process.cwd(), 'tests/fixtures/tripo/responses/rig_model.json')
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { data: Record<string, unknown> }
    return { ...parsed.data, task_id: REMOTE_ID, status: 'success' }
  }

  function downloaderWithPendingFetch(store: TripoTaskStore): {
    downloader: ReturnType<typeof createTripoDownloader>
    rejectFetch: (error: Error) => void
    fetchStarted: Promise<void>
  } {
    let rejectFetch: (error: Error) => void = () => {}
    let markStarted: () => void = () => {}
    const fetchStarted = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const fetchImpl = (async () => {
      markStarted()
      return await new Promise<Response>((_, reject) => {
        rejectFetch = reject
      })
    }) as typeof fetch
    const data = rigFixtureWithId()
    const bundle: TripoSubmitClientBundle = {
      client: {
        async requestJson<T = unknown>(): Promise<T> {
          return data as T
        },
      },
      apiKey: KEY,
      files: createFakeFiles(),
    }
    const downloader = createTripoDownloader({
      store,
      getClient: async () => bundle,
      fetch: fetchImpl,
      now: () => 1000,
    })
    return {
      downloader,
      rejectFetch: (error) => rejectFetch(error),
      fetchStarted,
    }
  }

  it('does not clear a concurrent publishing recovery when a late download attempt fails', async () => {
    const store = createTripoTaskStore(home)
    await store.write(
      baseRecord('race_late_fail_publishing', {
        capability: 'rig_model',
        model: 'v1.0-20240301',
        remoteStatus: 'success',
        outcomeKind: 'files-and-data',
        localStatus: 'pending_download',
      }),
    )
    const pending = downloaderWithPendingFetch(store)
    const downloadPromise = pending.downloader.requestDownload('race_late_fail_publishing')
    await pending.fetchStarted
    const content = Buffer.from('recovery-target-complete-file')
    const recoveryTarget = path.join(workspace, 'recovery-target')
    fs.mkdirSync(recoveryTarget, { recursive: true })
    fs.writeFileSync(path.join(recoveryTarget, 'model.glb'), content)
    const expected = [
      {
        role: 'model',
        relativePath: 'model.glb',
        bytes: content.length,
        sha256: sha256(content),
      },
    ]
    await store.transact('race_late_fail_publishing', (latest) => ({
      ...latest!,
      publication: { state: 'publishing', targetDir: recoveryTarget, expected },
      inlineData: { fresh: true },
    }))
    const stagingBefore = (await store.read('race_late_fail_publishing'))!.stagingDir
    pending.rejectFetch(new Error('late artifact fetch failure'))
    await downloadPromise
    const during = await store.read('race_late_fail_publishing')
    expect(during?.publication).toMatchObject({
      state: 'publishing',
      targetDir: recoveryTarget,
    })
    expect(during?.inlineData).toEqual({ fresh: true })
    expect(during?.localStatus).toBe('pending_download')
    expect(during?.error).toBeUndefined()
    expect(fs.existsSync(stagingBefore)).toBe(true)
    expect(fs.readFileSync(path.join(recoveryTarget, 'model.glb'))).toEqual(content)

    await recoverTripoPublications(store, { now: () => 1000 })
    const stored = await store.read('race_late_fail_publishing')
    expect(stored?.localStatus).toBe('stored')
    expect(stored?.publication?.state).toBe('stored')
    expect(stored?.publication?.targetDir).toBe(recoveryTarget)
    expect(stored?.inlineData).toEqual({ fresh: true })
    expect(fs.readFileSync(path.join(recoveryTarget, 'model.glb'))).toEqual(content)
  })

  it('does not downgrade or clean staging when a late failure arrives after completed_inline', async () => {
    const store = createTripoTaskStore(home)
    await store.write(
      baseRecord('race_late_fail_inline', {
        capability: 'rig_model',
        model: 'v1.0-20240301',
        remoteStatus: 'success',
        outcomeKind: 'data',
        localStatus: 'pending_download',
      }),
    )
    const pending = downloaderWithPendingFetch(store)
    const downloadPromise = pending.downloader.requestDownload('race_late_fail_inline')
    await pending.fetchStarted
    await store.transact('race_late_fail_inline', (latest) => ({
      ...latest!,
      localStatus: 'completed_inline',
      publication: null,
      inlineData: { newer: true },
      outcomeKind: 'data',
    }))
    const stagingBefore = (await store.read('race_late_fail_inline'))!.stagingDir
    pending.rejectFetch(new Error('late artifact fetch failure'))
    await downloadPromise
    const final = await store.read('race_late_fail_inline')
    expect(final?.localStatus).toBe('completed_inline')
    expect(final?.inlineData).toEqual({ newer: true })
    expect(final?.publication).toBeNull()
    expect(final?.error).toBeUndefined()
    expect(fs.existsSync(stagingBefore)).toBe(true)
  })

  it('merges concurrent remote fields into a recovery stored commit and retries a failed recovery write without rename', async () => {
    const store = createTripoTaskStore(home)
    const content = Buffer.from('recovery-merge-content')
    const expected = [
      {
        role: 'model',
        relativePath: 'model.glb',
        bytes: content.length,
        sha256: sha256(content),
      },
    ]
    const targetDir = path.join(workspace, 'recovery-merge-target')
    fs.mkdirSync(targetDir, { recursive: true })
    fs.writeFileSync(path.join(targetDir, 'model.glb'), content)
    await store.write(
      baseRecord('race_recovery_merge', {
        capability: 'rig_model',
        model: 'v1.0-20240301',
        remoteStatus: 'success',
        outcomeKind: 'files-and-data',
        localStatus: 'pending_download',
        publication: { state: 'publishing', targetDir, expected },
      }),
    )
    const originalTransact = store.transact.bind(store)
    let injected = false
    const transactSpy = vi.spyOn(store, 'transact').mockImplementation(async (localRef, change) => {
      if (!injected) {
        injected = true
        await originalTransact(localRef, (current) => ({
          ...current!,
          progress: 77,
          creditsConsumed: 9,
        }))
      }
      return originalTransact(localRef, change)
    })
    const renameSpy = vi.spyOn(fs, 'renameSync')
    await recoverTripoPublications(store, { now: () => 1000 })
    transactSpy.mockRestore()
    expect(
      renameSpy.mock.calls.some(([, to]) => path.resolve(String(to)) === path.resolve(targetDir)),
    ).toBe(false)
    renameSpy.mockRestore()
    const stored = await store.read('race_recovery_merge')
    expect(stored?.localStatus).toBe('stored')
    expect(stored?.publication?.state).toBe('stored')
    expect(stored?.publication?.targetDir).toBe(targetDir)
    expect(stored?.progress).toBe(77)
    expect(stored?.creditsConsumed).toBe(9)
    expect(fs.readFileSync(path.join(targetDir, 'model.glb'))).toEqual(content)

    // A failed recovery stored write stays publishing and a retry succeeds without rename.
    const target2 = path.join(workspace, 'recovery-retry-target')
    fs.mkdirSync(target2, { recursive: true })
    fs.writeFileSync(path.join(target2, 'model.glb'), content)
    await store.write(
      baseRecord('race_recovery_retry', {
        capability: 'rig_model',
        model: 'v1.0-20240301',
        remoteStatus: 'success',
        outcomeKind: 'files-and-data',
        localStatus: 'pending_download',
        publication: { state: 'publishing', targetDir: target2, expected },
      }),
    )
    const originalWrite = store.write.bind(store)
    const failedWrite = vi.spyOn(store, 'write').mockImplementation(async (record) => {
      if (record.publication?.state === 'stored' && record.localRef === 'race_recovery_retry') {
        throw new Error('injected stored write failure')
      }
      return originalWrite(record)
    })
    const renameRetry = vi.spyOn(fs, 'renameSync')
    await recoverTripoPublications(store, { now: () => 2000 })
    expect((await store.read('race_recovery_retry'))?.localStatus).toBe('pending_download')
    expect((await store.read('race_recovery_retry'))?.publication?.state).toBe('publishing')
    failedWrite.mockRestore()
    await recoverTripoPublications(store, { now: () => 3000 })
    renameRetry.mockRestore()
    expect(
      renameRetry.mock.calls.some(([, to]) => path.resolve(String(to)) === path.resolve(target2)),
    ).toBe(false)
    const recovered = await store.read('race_recovery_retry')
    expect(recovered?.localStatus).toBe('stored')
    expect(recovered?.publication?.state).toBe('stored')
    expect(recovered?.publication?.targetDir).toBe(target2)
    expect(fs.readFileSync(path.join(target2, 'model.glb'))).toEqual(content)
  })
})

describe('Tripo download flags and wait convergence', () => {
  interface InspectableFlags {
    downloadRequested: Set<string>
    downloadInFlight: Set<string>
  }

  function flagsOf(reconciler: ReturnType<typeof createTripoReconciler>): InspectableFlags {
    return reconciler as unknown as InspectableFlags
  }

  async function settleWithin<T>(promise: Promise<T>, ms = 50): Promise<T | null> {
    return Promise.race([
      promise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
    ])
  }

  it('clears both flags after a real stored publish and avoids duplicate downloads later', async () => {
    const store = createTripoTaskStore(home)
    const clock = new FakeClock(0)
    const localRef = 'flags_stored'
    await store.write(
      baseRecord(localRef, {
        capability: 'text_to_model',
        remoteStatus: 'success',
        localStatus: null,
        outcomeKind: 'files',
      }),
    )
    const raw = fixtureData()
    let getCount = 0
    let fetchCount = 0
    const requests: string[] = []
    const bundle: TripoSubmitClientBundle = {
      client: {
        async requestJson<T = unknown>(options?: { method?: string; path?: string }): Promise<T> {
          getCount += 1
          requests.push(`${options?.method ?? 'GET'} ${options?.path ?? ''}`)
          return raw as T
        },
      },
      apiKey: KEY,
      files: createFakeFiles(),
    }
    const downloader = createTripoDownloader({
      store,
      getClient: async () => bundle,
      fetch: (async () => {
        fetchCount += 1
        return new Response(Buffer.from(`stored-artifact-${fetchCount}`))
      }) as typeof fetch,
      now: () => clock.now(),
    })
    const reconciler = createTripoReconciler({
      store,
      getClient: async () => bundle,
      downloadPort: downloader,
      clock,
      random: () => 0.5,
    })
    const flags = flagsOf(reconciler)
    try {
      const view = await reconciler.getTask(localRef, { refresh: true })
      expect(view.localStatus).toBe('stored')
      expect(view.result?.artifacts).toHaveLength(3)
      for (const artifact of view.result?.artifacts ?? []) {
        const bytes = fs.readFileSync(artifact.path)
        expect(bytes.length).toBe(artifact.bytes)
        expect(sha256(bytes)).toBe(artifact.sha256)
      }
      expect(getCount).toBe(2)
      expect(fetchCount).toBe(3)
      expect(requests.every((request) => request.startsWith('GET '))).toBe(true)
      expect(fs.readdirSync(workspace).filter((name) => name.startsWith('tripo-'))).toHaveLength(1)
      const fetchesAfterPublish = fetchCount
      expect([...flags.downloadRequested]).toEqual([])
      expect([...flags.downloadInFlight]).toEqual([])
      await reconciler.start()
      await clock.advance(60000)
      expect(getCount).toBe(2)
      const again = await reconciler.getTask(localRef, { refresh: true })
      expect(again.localStatus).toBe('stored')
      expect(fetchCount).toBe(fetchesAfterPublish)
      expect(getCount).toBe(3)
      expect([...flags.downloadRequested]).toEqual([])
      expect([...flags.downloadInFlight]).toEqual([])
    } finally {
      await reconciler.dispose()
    }
  })

  it('clears both flags after a real completed_inline publish without fetching files', async () => {
    const store = createTripoTaskStore(home)
    const clock = new FakeClock(0)
    const localRef = 'flags_inline'
    await store.write(
      baseRecord(localRef, {
        capability: 'rig_check',
        model: undefined,
        outcomeKind: 'data',
        remoteStatus: 'success',
        localStatus: null,
      }),
    )
    const raw = {
      task_id: REMOTE_ID,
      status: 'success',
      progress: 100,
      output: { riggable: true, rig_type: 'biped' },
    }
    let fetchCount = 0
    const bundle: TripoSubmitClientBundle = {
      client: {
        async requestJson<T = unknown>(): Promise<T> {
          return raw as T
        },
      },
      apiKey: KEY,
      files: createFakeFiles(),
    }
    const downloader = createTripoDownloader({
      store,
      getClient: async () => bundle,
      fetch: (async () => {
        fetchCount += 1
        throw new Error('pure data must not fetch')
      }) as typeof fetch,
      now: () => clock.now(),
    })
    const reconciler = createTripoReconciler({
      store,
      getClient: async () => bundle,
      downloadPort: downloader,
      clock,
      random: () => 0.5,
    })
    const flags = flagsOf(reconciler)
    try {
      const view = await reconciler.getTask(localRef, { refresh: true })
      expect(view.localStatus).toBe('completed_inline')
      expect(view.result).toEqual({
        outcomeKind: 'data',
        data: { riggable: true, rig_type: 'biped' },
      })
      expect([...flags.downloadRequested]).toEqual([])
      expect([...flags.downloadInFlight]).toEqual([])
      await reconciler.start()
      await clock.advance(60000)
      expect(fetchCount).toBe(0)
      expect([...flags.downloadRequested]).toEqual([])
      expect([...flags.downloadInFlight]).toEqual([])
    } finally {
      await reconciler.dispose()
    }
  })

  it('keeps requested but clears in-flight after real failure, then retries once on explicit refresh', async () => {
    const store = createTripoTaskStore(home)
    const clock = new FakeClock(0)
    const localRef = 'flags_fail'
    await store.write(
      baseRecord(localRef, {
        capability: 'text_to_model',
        remoteStatus: 'success',
        localStatus: null,
        outcomeKind: 'files',
      }),
    )
    const raw = fixtureData()
    let fetchCount = 0
    const bundle: TripoSubmitClientBundle = {
      client: {
        async requestJson<T = unknown>(): Promise<T> {
          return raw as T
        },
      },
      apiKey: KEY,
      files: createFakeFiles(),
    }
    const downloader = createTripoDownloader({
      store,
      getClient: async () => bundle,
      fetch: (async () => {
        fetchCount += 1
        if (fetchCount === 1) throw new Error('network down')
        return new Response(Buffer.from(`retry-artifact-${fetchCount}`))
      }) as typeof fetch,
      now: () => clock.now(),
    })
    const reconciler = createTripoReconciler({
      store,
      getClient: async () => bundle,
      downloadPort: downloader,
      clock,
      random: () => 0.5,
    })
    const flags = flagsOf(reconciler)
    try {
      const failedView = await reconciler.getTask(localRef, { refresh: true })
      expect(failedView.localStatus).toBe('download_failed')
      expect(flags.downloadRequested.has(localRef)).toBe(true)
      expect(flags.downloadInFlight.has(localRef)).toBe(false)
      const fetchesAfterFailure = fetchCount
      await reconciler.start()
      await clock.advance(60000)
      expect(fetchCount).toBe(fetchesAfterFailure)
      expect(flags.downloadRequested.has(localRef)).toBe(true)

      const retried = await reconciler.getTask(localRef, { refresh: true })
      expect(retried.localStatus).toBe('stored')
      expect(fetchCount).toBeGreaterThan(fetchesAfterFailure)
      expect([...flags.downloadRequested]).toEqual([])
      expect([...flags.downloadInFlight]).toEqual([])
    } finally {
      await reconciler.dispose()
    }
  })

  it('clears both flags when direct publishing recovery commits stored', async () => {
    const store = createTripoTaskStore(home)
    const clock = new FakeClock(0)
    const localRef = 'flags_recovery'
    const content = Buffer.from('recovery-flags-content')
    const targetDir = path.join(workspace, 'flags-recovery-target')
    fs.mkdirSync(targetDir, { recursive: true })
    fs.writeFileSync(path.join(targetDir, 'model.glb'), content)
    const expected = [
      {
        role: 'model',
        relativePath: 'model.glb',
        bytes: content.length,
        sha256: sha256(content),
      },
    ]
    await store.write(
      baseRecord(localRef, {
        capability: 'rig_model',
        remoteStatus: 'success',
        localStatus: 'pending_download',
        outcomeKind: 'files-and-data',
        publication: { state: 'publishing', targetDir, expected },
      }),
    )
    let getCalls = 0
    const bundle: TripoSubmitClientBundle = {
      client: {
        async requestJson<T = unknown>(): Promise<T> {
          getCalls += 1
          throw new Error('publishing recovery must not GET')
        },
      },
      apiKey: KEY,
      files: createFakeFiles(),
    }
    const downloader = createTripoDownloader({
      store,
      getClient: async () => bundle,
      fetch: (async () => {
        throw new Error('publishing recovery must not fetch')
      }) as typeof fetch,
      now: () => clock.now(),
    })
    const reconciler = createTripoReconciler({
      store,
      getClient: async () => bundle,
      downloadPort: downloader,
      clock,
      random: () => 0.5,
    })
    const flags = flagsOf(reconciler)
    try {
      const view = await reconciler.getTask(localRef, { refresh: true })
      expect(view.localStatus).toBe('stored')
      expect(getCalls).toBe(0)
      expect([...flags.downloadRequested]).toEqual([])
      expect([...flags.downloadInFlight]).toEqual([])
    } finally {
      await reconciler.dispose()
    }
  })

  it('wakes wait when a non-ticket transaction commits stored with matching artifact view', async () => {
    const store = createTripoTaskStore(home)
    const clock = new FakeClock(5000)
    const localRef = 'wait_wake_stored'
    await store.write(
      baseRecord(localRef, {
        capability: 'text_to_model',
        remoteStatus: 'running',
        localStatus: null,
        outcomeKind: 'files',
        pollWindowStartedAt: 5000,
      }),
    )
    const bundle: TripoSubmitClientBundle = {
      client: {
        async requestJson<T = unknown>(): Promise<T> {
          return {
            task_id: REMOTE_ID,
            status: 'running',
            progress: 50,
          } as T
        },
      },
      apiKey: KEY,
      files: createFakeFiles(),
    }
    const reconciler = createTripoReconciler({
      store,
      getClient: async () => bundle,
      downloadPort: { requestDownload: async () => {} },
      clock,
      random: () => 0.5,
    })
    try {
      const waiting = reconciler.wait(localRef, 5000)
      await flushAsync()
      const content = Buffer.from('wait-stored-artifact')
      const targetDir = path.join(workspace, 'wait-stored-target')
      fs.mkdirSync(targetDir, { recursive: true })
      fs.writeFileSync(path.join(targetDir, 'model.glb'), content)
      const expected = [
        {
          role: 'model',
          relativePath: 'model.glb',
          bytes: content.length,
          sha256: sha256(content),
        },
      ]
      await store.transact(localRef, (latest) => ({
        ...latest!,
        remoteStatus: 'success',
        localStatus: 'stored',
        publication: { state: 'stored', targetDir, expected },
      }))
      const resolved = await settleWithin(waiting)
      expect(resolved).not.toBeNull()
      expect(resolved?.localStatus).toBe('stored')
      expect(resolved?.result?.artifacts).toEqual([
        {
          role: 'model',
          path: path.resolve(targetDir, 'model.glb'),
          bytes: content.length,
          sha256: sha256(content),
        },
      ])
    } finally {
      await reconciler.dispose()
    }
  })

  it('wakes wait when a non-ticket transaction commits completed_inline with data result', async () => {
    const store = createTripoTaskStore(home)
    const clock = new FakeClock(5000)
    const localRef = 'wait_wake_inline'
    await store.write(
      baseRecord(localRef, {
        capability: 'rig_check',
        model: undefined,
        remoteStatus: 'running',
        localStatus: null,
        outcomeKind: 'data',
        pollWindowStartedAt: 5000,
      }),
    )
    const bundle: TripoSubmitClientBundle = {
      client: {
        async requestJson<T = unknown>(): Promise<T> {
          return {
            task_id: REMOTE_ID,
            status: 'running',
            progress: 40,
          } as T
        },
      },
      apiKey: KEY,
      files: createFakeFiles(),
    }
    const reconciler = createTripoReconciler({
      store,
      getClient: async () => bundle,
      downloadPort: { requestDownload: async () => {} },
      clock,
      random: () => 0.5,
    })
    try {
      const waiting = reconciler.wait(localRef, 5000)
      await flushAsync()
      await store.transact(localRef, (latest) => ({
        ...latest!,
        remoteStatus: 'success',
        localStatus: 'completed_inline',
        inlineData: { riggable: true, rig_type: 'biped' },
        publication: null,
      }))
      const resolved = await settleWithin(waiting)
      expect(resolved).not.toBeNull()
      expect(resolved?.localStatus).toBe('completed_inline')
      expect(resolved?.result).toEqual({
        outcomeKind: 'data',
        data: { riggable: true, rig_type: 'biped' },
      })
    } finally {
      await reconciler.dispose()
    }
  })

  it('does not resolve wait on ticket-only reservation commits', async () => {
    const store = createTripoTaskStore(home)
    const clock = new FakeClock(5000)
    const localRef = 'wait_ticket_only'
    await store.write(
      baseRecord(localRef, {
        remoteStatus: 'running',
        localStatus: null,
        pollWindowStartedAt: 5000,
      }),
    )
    const bundle: TripoSubmitClientBundle = {
      client: {
        async requestJson<T = unknown>(): Promise<T> {
          return {
            task_id: REMOTE_ID,
            status: 'running',
            progress: 30,
          } as T
        },
      },
      apiKey: KEY,
      files: createFakeFiles(),
    }
    const reconciler = createTripoReconciler({
      store,
      getClient: async () => bundle,
      downloadPort: { requestDownload: async () => {} },
      clock,
      random: () => 0.5,
    })
    try {
      const waiting = reconciler.wait(localRef, 5000)
      await flushAsync()
      const reserved = await store.reserveObservationTicket(localRef)
      expect(reserved).not.toBeNull()
      expect(await settleWithin(waiting, 40)).toBeNull()
    } finally {
      await reconciler.dispose()
    }
  })
})

describe('Tripo legacy record compatibility without migration', () => {
  function writeRawLegacyRecord(store: TripoTaskStore, record: TripoTaskRecord): void {
    fs.mkdirSync(store.tasksDir, { recursive: true })
    const raw = { ...record } as Record<string, unknown>
    delete raw.observationIssued
    delete raw.observationAccepted
    fs.writeFileSync(path.join(store.tasksDir, `${record.localRef}.json`), JSON.stringify(raw))
  }

  it('advances queued, running, pending_download and download_failed legacy files', async () => {
    const store = createTripoTaskStore(home)
    const ids = {
      queued: '123e4567-e89b-42d3-a456-426614174011',
      running: '123e4567-e89b-42d3-a456-426614174012',
      pending: '123e4567-e89b-42d3-a456-426614174013',
      failed: '123e4567-e89b-42d3-a456-426614174014',
    }
    const legacyRecords = [
      baseRecord('legacy_queued', {
        remoteTaskId: ids.queued,
        remoteStatus: 'queued',
        progress: 0,
      }),
      baseRecord('legacy_running', {
        remoteTaskId: ids.running,
        remoteStatus: 'running',
        progress: 20,
      }),
      baseRecord('legacy_pending', {
        remoteTaskId: ids.pending,
        remoteStatus: 'success',
        localStatus: 'pending_download',
        outcomeKind: 'files',
      }),
      baseRecord('legacy_failed', {
        remoteTaskId: ids.failed,
        remoteStatus: 'success',
        localStatus: 'download_failed',
        outcomeKind: 'files',
        publication: null,
        error: {
          code: 'tripo_download_failed',
          message: 'previous failure',
          retryable: true,
        },
      }),
    ]
    for (const record of legacyRecords) writeRawLegacyRecord(store, record)
    for (const record of legacyRecords) {
      const raw = JSON.parse(
        fs.readFileSync(path.join(store.tasksDir, `${record.localRef}.json`), 'utf8'),
      ) as Record<string, unknown>
      expect(raw.observationIssued).toBeUndefined()
      expect(raw.observationAccepted).toBeUndefined()
    }
    const fixture = fixtureData()
    let getCalls = 0
    let fetchCalls = 0
    const harness = createHarness({
      store,
      realDownloader: true,
      downloadFetch: (async (input: RequestInfo | URL) => {
        fetchCalls += 1
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        return new Response(Buffer.from(`legacy:${url}`))
      }) as typeof fetch,
      handler: (options) => {
        if (options.method !== 'GET' || !options.path?.startsWith('/tasks/')) {
          throw new Error(`unexpected request ${options.method} ${options.path}`)
        }
        getCalls += 1
        const id = options.path.slice('/tasks/'.length)
        if (id === ids.queued) {
          return {
            task_id: id,
            status: 'running',
            progress: 55,
            credits_consumed: 3,
            cost_amount: '0.03',
            currency: 'USD',
          }
        }
        return { ...fixture, task_id: id }
      },
    })
    try {
      const queuedView = await harness.module.task('legacy_queued', { refresh: true })
      expect(queuedView.remoteStatus).toBe('running')
      expect(queuedView.progress).toBe(55)
      expect(await store.read('legacy_queued')).toMatchObject({
        remoteStatus: 'running',
        progress: 55,
        observationIssued: 1,
        observationAccepted: 1,
      })
      for (const ref of ['legacy_running', 'legacy_pending', 'legacy_failed']) {
        const view = await harness.module.task(ref, { refresh: true })
        expect(view.localStatus).toBe('stored')
        expect(view.result?.artifacts).toHaveLength(3)
        const stored = await store.read(ref)
        expect(stored?.publication?.state).toBe('stored')
        expect(stored?.observationAccepted).toBeGreaterThanOrEqual(1)
        for (const expected of stored!.publication!.expected) {
          const bytes = fs.readFileSync(
            path.join(stored!.publication!.targetDir, expected.relativePath),
          )
          expect(bytes.length).toBe(expected.bytes)
          expect(sha256(bytes)).toBe(expected.sha256)
        }
      }
      expect(getCalls).toBe(7)
      expect(fetchCalls).toBe(9)
      expect(fs.readdirSync(workspace).filter((name) => name.startsWith('tripo-'))).toHaveLength(3)
    } finally {
      await harness.module.dispose()
    }
  })
})
