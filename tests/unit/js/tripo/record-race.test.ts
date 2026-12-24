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
import type { TripoClock, TripoDownloadPort } from '../../../../runtime/tripo/reconciler.js'
import { createTripoTaskStore } from '../../../../runtime/tripo/store.js'
import type { TripoTaskRecord, TripoTaskStore } from '../../../../runtime/tripo/store.js'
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
    let waited: TripoTaskView | null = null
    let waitResolved = false
    void waiting.then((view) => {
      waitResolved = true
      waited = view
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
    expect(waited?.progress).toBe(20)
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
      expect(final?.observationAccepted).toBe(1)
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
