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
  TripoTaskView,
} from '../../../../runtime/tripo/index.js'
import type {
  TripoCredentialVault,
  TripoStoredCredential,
} from '../../../../runtime/tripo/credential-vault.js'
import type { TripoFilesUploader } from '../../../../runtime/tripo/inputs.js'
import { createTripoReconciler } from '../../../../runtime/tripo/reconciler.js'
import type { TripoClock, TripoDownloadPort } from '../../../../runtime/tripo/reconciler.js'
import { createTripoTaskStore } from '../../../../runtime/tripo/store.js'
import type { TripoTaskRecord, TripoTaskStore } from '../../../../runtime/tripo/store.js'
import { createTripoTransport } from '../../../../runtime/tripo/transport.js'
import type { TripoRequestOptions } from '../../../../runtime/tripo/transport.js'

const KEY = 'tsk_live_reconciler_test_secret_123456'

function uuidFor(index: number): string {
  const hex = (index + 1).toString(16).padStart(12, '0')
  return `00000000-0000-4000-8000-${hex}`
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 3; i += 1) {
    await Promise.resolve()
    await new Promise((resolve) => setImmediate(resolve))
  }
}

class FakeClock implements TripoClock {
  nowMs: number
  private nextId = 1
  private readonly timers = new Map<number, { due: number; handler: () => void }>()
  readonly scheduledDelays: number[] = []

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
    this.scheduledDelays.push(timeoutMs)
    return id
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number)
  }

  pendingCount(): number {
    return this.timers.size
  }

  private earliest(limit?: number): [number, { due: number; handler: () => void }] | null {
    let best: [number, { due: number; handler: () => void }] | null = null
    for (const entry of this.timers.entries()) {
      if (limit !== undefined && entry[1].due > limit) continue
      if (
        !best ||
        entry[1].due < best[1].due ||
        (entry[1].due === best[1].due && entry[0] < best[0])
      ) {
        best = entry
      }
    }
    return best
  }

  async advanceNext(): Promise<number> {
    const next = this.earliest()
    if (!next) throw new Error('no timer scheduled')
    this.timers.delete(next[0])
    this.nowMs = next[1].due
    next[1].handler()
    await flushAsync()
    return this.nowMs
  }

  async advance(ms: number): Promise<void> {
    const target = this.nowMs + ms
    for (;;) {
      const next = this.earliest(target)
      if (!next) break
      this.timers.delete(next[0])
      this.nowMs = next[1].due
      next[1].handler()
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
    async upload(input) {
      return {
        fileToken: 'file_uploaded123',
        kind: 'model',
        format: input.format ?? 'png',
        size: 1,
        mode: 'multipart',
      }
    },
  }
}

interface TransportCall {
  options: TripoRequestOptions
  recordCount: number
}

interface HarnessOptions {
  handler?: (options: TripoRequestOptions, index: number) => unknown | Promise<unknown>
  clock?: FakeClock
  random?: () => number
  downloadPort?: TripoDownloadPort
  store?: TripoTaskStore
  activePollTimeoutMs?: number
  unknownTimeoutMs?: number
  transportFactory?: TripoModuleTransportFactory
  env?: Record<string, string | undefined>
  realDownloader?: boolean
  downloadFetch?: typeof fetch
}

interface Harness {
  module: ReturnType<typeof createTripoModule>
  store: TripoTaskStore
  clock: FakeClock
  calls: TransportCall[]
  downloads: string[]
  downloadSpy: ReturnType<typeof vi.fn>
  transportFactory: ReturnType<typeof vi.fn> | TripoModuleTransportFactory
}

function createHarness(options: HarnessOptions = {}): Harness {
  const clock = options.clock ?? new FakeClock(0)
  const store = options.store ?? createTripoTaskStore(home)
  const calls: TransportCall[] = []
  const downloads: string[] = []
  const downloadSpy = vi.fn(async (localRef: string) => {
    downloads.push(localRef)
  })
  const downloadPort: TripoDownloadPort = options.downloadPort ?? {
    requestDownload: downloadSpy,
  }
  const handler = options.handler ?? (() => ({ tasks: {}, missed: null }))
  const fakeTransportFactory = vi.fn(
    (_credential: { region: string; apiKey: string }): TripoModuleRequestClient => ({
      async requestJson<T = unknown>(requestOptions: TripoRequestOptions): Promise<T> {
        calls.push({ options: requestOptions, recordCount: (await store.list()).records.length })
        const result = await handler(requestOptions, calls.length)
        return result as T
      },
    }),
  )
  const transportFactory =
    options.transportFactory ?? (fakeTransportFactory as unknown as TripoModuleTransportFactory)
  const moduleOptions: TripoModuleOptions = {
    home,
    env: options.env ?? { TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' },
    vault: createFakeVault(),
    store,
    files: createFakeFiles(),
    transportFactory,
    clock,
    random: options.random ?? (() => 0.5),
    ...(options.realDownloader ? {} : { downloadPort }),
    ...(options.downloadFetch ? { downloadFetch: options.downloadFetch } : {}),
    ...(options.activePollTimeoutMs !== undefined
      ? { activePollTimeoutMs: options.activePollTimeoutMs }
      : {}),
    ...(options.unknownTimeoutMs !== undefined
      ? { unknownTimeoutMs: options.unknownTimeoutMs }
      : {}),
  }
  const module = createTripoModule(moduleOptions)
  return {
    module,
    store,
    clock,
    calls,
    downloads,
    downloadSpy,
    transportFactory,
  }
}

function baseRecord(
  localRef: string,
  remoteTaskId: string,
  clock: FakeClock,
  overrides: Partial<TripoTaskRecord> = {},
): TripoTaskRecord {
  const iso = new Date(Math.max(0, clock.now())).toISOString()
  return {
    schemaVersion: 1,
    localRef,
    remoteTaskId,
    capability: 'text_to_model',
    model: 'v3.5-20261108',
    requestSummary: { inputs: [] },
    externalTaskIdLabel: `text_to_model:${remoteTaskId}`,
    createdAt: iso,
    updatedAt: iso,
    pollWindowStartedAt: Math.max(0, clock.now()),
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

async function seed(
  store: TripoTaskStore,
  localRef: string,
  remoteTaskId: string,
  clock: FakeClock,
  overrides: Partial<TripoTaskRecord> = {},
): Promise<TripoTaskRecord> {
  const record = baseRecord(localRef, remoteTaskId, clock, overrides)
  await store.write(record)
  return record
}

function taskListResponse(entries: Array<[string, Record<string, unknown>]>): {
  tasks: Record<string, Record<string, unknown>>
  missed: string[]
} {
  return {
    tasks: Object.fromEntries(entries),
    missed: [],
  }
}

let root: string
let workspace: string
let home: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-reconciler-'))
  workspace = path.join(root, 'workspace')
  home = path.join(root, 'profile-home')
  fs.mkdirSync(workspace)
  fs.mkdirSync(home)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('Tripo reconciler backoff, success wake and download port', () => {
  it('schedules 1000ms then x1.5 capped at 5000ms with bounded ±20% jitter and no busy polling', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    await seed(store, 'rec_backoff', uuidFor(1), clock)
    const { module, calls } = createHarness({
      clock,
      store,
      random: () => 0.5,
      handler: (options) => {
        if (options.path === '/tasks/list') {
          return taskListResponse([[uuidFor(1), { task_id: uuidFor(1), status: 'queued' }]])
        }
        return { tasks: {}, missed: null }
      },
    })
    await module.start()
    expect(clock.scheduledDelays).toEqual([1000])
    expect(calls).toHaveLength(0)
    for (const expected of [1500, 2250, 3375, 5000, 5000]) {
      await clock.advanceNext()
      expect(clock.scheduledDelays.at(-1)).toBe(expected)
    }
    expect(calls).toHaveLength(5)
    expect(calls.every((call) => call.options.path === '/tasks/list')).toBe(true)
    // Advancing without timers is impossible; no extra polls occur spontaneously.
    const before = calls.length
    await flushAsync()
    expect(calls.length).toBe(before)
    await module.dispose()
    expect(clock.pendingCount()).toBe(0)
  })

  it('bounds jitter at both random extremes after clamping to initial/max', async () => {
    for (const [randomValue, expectedDelays] of [
      [0, [1000, 1200, 1800, 2700, 4000, 4000]],
      [1, [1200, 1800, 2700, 4050, 5000, 5000]],
    ] as Array<[number, number[]]>) {
      fs.rmSync(home, { recursive: true, force: true })
      fs.mkdirSync(home)
      const clock = new FakeClock(0)
      const store = createTripoTaskStore(home)
      await seed(store, 'rec_jitter', uuidFor(2), clock)
      const { module } = createHarness({
        clock,
        store,
        random: () => randomValue,
        handler: (options) => {
          if (options.path === '/tasks/list') {
            return taskListResponse([[uuidFor(2), { task_id: uuidFor(2), status: 'running' }]])
          }
          return { tasks: {}, missed: null }
        },
      })
      await module.start()
      for (const expected of expectedDelays) {
        expect(clock.scheduledDelays.length).toBeGreaterThan(0)
        const actual = clock.scheduledDelays.at(-1)
        expect(actual).toBe(expected)
        await clock.advanceNext()
      }
      await module.dispose()
    }
  })

  it('calls requestDownload(localRef) exactly once in the same reconcile before the next timer', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    await seed(store, 'rec_success', uuidFor(3), clock)
    const { module, calls, downloads } = createHarness({
      clock,
      store,
      handler: (options) => {
        if (options.path === '/tasks/list') {
          return taskListResponse([
            [
              uuidFor(3),
              {
                task_id: uuidFor(3),
                status: 'success',
                progress: 100,
                credits_consumed: 30,
                cost_amount: '0.30',
                currency: 'USD',
              },
            ],
          ])
        }
        return { tasks: {}, missed: null }
      },
    })
    await module.start()
    await clock.advanceNext()
    expect(calls).toHaveLength(1)
    expect(downloads).toEqual(['rec_success'])
    expect(clock.pendingCount()).toBeGreaterThan(0)
    const record = await store.read('rec_success')
    expect(record?.remoteStatus).toBe('success')
    expect(record?.localStatus).toBe('pending_download')
    expect(record?.progress).toBe(100)
    expect(record?.creditsConsumed).toBe(30)
    expect(record?.costAmount).toBe('0.30')
    expect(record?.currency).toBe('USD')
    // Subsequent timer cycles do not poll terminal tasks or repeat the download.
    await clock.advanceNext()
    await clock.advanceNext()
    expect(calls).toHaveLength(1)
    expect(downloads).toEqual(['rec_success'])
    await module.dispose()
  })

  it('uses only the transport retry budget per reconcile cycle', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    await seed(store, 'rec_retry', uuidFor(4), clock)
    let fetchCalls = 0
    const fakeFetch = async (): Promise<Response> => {
      fetchCalls += 1
      return new Response(
        JSON.stringify({ code: 1000, status: 'error', message: 'temporary outage' }),
        { status: 503, headers: { 'content-type': 'application/json' } },
      )
    }
    const transport = createTripoTransport({
      region: 'ov',
      apiKey: KEY,
      fetch: fakeFetch as unknown as typeof fetch,
      sleep: async () => {},
      random: () => 0.5,
      now: () => clock.now(),
    })
    const { module } = createHarness({
      clock,
      store,
      transportFactory: (() => transport) as unknown as TripoModuleTransportFactory,
    })
    await module.start()
    await clock.advanceNext()
    expect(fetchCalls).toBe(3)
    expect(clock.scheduledDelays.at(-1)).toBe(1500)
    expect((await store.read('rec_retry'))?.remoteStatus).toBe('queued')
    await clock.advanceNext()
    expect(fetchCalls).toBe(6)
    expect(clock.scheduledDelays.at(-1)).toBe(2250)
    await module.dispose()
  })
})

describe('Tripo reconciler status normalization and batching', () => {
  it('normalizes queued/running/success/failed/cancelled and legacy banned/expired raw statuses', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    await seed(store, 'rec_running', uuidFor(10), clock, { remoteStatus: 'queued' })
    await seed(store, 'rec_success', uuidFor(11), clock, { remoteStatus: 'queued' })
    await seed(store, 'rec_failed', uuidFor(12), clock, { remoteStatus: 'queued' })
    await seed(store, 'rec_cancelled', uuidFor(13), clock, { remoteStatus: 'running' })
    await seed(store, 'rec_banned', uuidFor(14), clock, { remoteStatus: 'running' })
    await seed(store, 'rec_expired', uuidFor(15), clock, { remoteStatus: 'running' })
    await seed(store, 'rec_unknown', uuidFor(16), clock, { remoteStatus: 'queued' })
    await seed(store, 'rec_data', uuidFor(17), clock, {
      remoteStatus: 'queued',
      capability: 'rig_check',
      outcomeKind: 'data',
      model: undefined,
    })
    const { module, calls, downloads } = createHarness({
      clock,
      store,
      handler: (options) => {
        if (options.path !== '/tasks/list') return { tasks: {}, missed: null }
        return taskListResponse([
          [uuidFor(10), { task_id: uuidFor(10), status: 'running', progress: 40 }],
          [uuidFor(11), { task_id: uuidFor(11), status: 'success', progress: 100 }],
          [
            uuidFor(12),
            {
              task_id: uuidFor(12),
              status: 'failed',
              progress: 20,
              error_code: 2010,
              error_message: `Insufficient balance ${KEY}`,
            },
          ],
          [uuidFor(13), { task_id: uuidFor(13), status: 'cancelled' }],
          [uuidFor(14), { task_id: uuidFor(14), status: 'banned' }],
          [uuidFor(15), { task_id: uuidFor(15), status: 'expired' }],
          [uuidFor(16), { task_id: uuidFor(16), status: 'mystery_status', progress: 5 }],
          [uuidFor(17), { task_id: uuidFor(17), status: 'success' }],
        ])
      },
    })
    await module.start()
    await clock.advanceNext()
    expect(calls).toHaveLength(1)
    expect(calls[0].options.path).toBe('/tasks/list')
    expect(calls[0].options.safetyClass).toBe('safe-read')

    const running = await store.read('rec_running')
    expect(running?.remoteStatus).toBe('running')
    expect(running?.rawRemoteStatus).toBeUndefined()
    expect(running?.progress).toBe(40)
    expect(running?.localStatus).toBeNull()

    const success = await store.read('rec_success')
    expect(success?.remoteStatus).toBe('success')
    expect(success?.localStatus).toBe('pending_download')
    expect(downloads).toEqual(['rec_success', 'rec_data'])

    const failed = await store.read('rec_failed')
    expect(failed?.remoteStatus).toBe('failed')
    expect(failed?.error?.code).toBe('tripo_insufficient_balance')
    expect(failed?.error?.upstreamCode).toBe(2010)
    expect(JSON.stringify(failed)).not.toContain(KEY)
    expect(failed?.localStatus).toBeNull()

    const cancelled = await store.read('rec_cancelled')
    expect(cancelled?.remoteStatus).toBe('cancelled')
    expect(cancelled?.localStatus).toBeNull()

    const banned = await store.read('rec_banned')
    expect(banned?.remoteStatus).toBe('failed')
    expect(banned?.rawRemoteStatus).toBe('banned')
    expect(banned?.localStatus).toBeNull()

    const expired = await store.read('rec_expired')
    expect(expired?.remoteStatus).toBe('failed')
    expect(expired?.rawRemoteStatus).toBe('expired')
    // Legacy remote expired must not be conflated with local delivery expired.
    expect(expired?.localStatus).toBeNull()

    const unknown = await store.read('rec_unknown')
    expect(unknown?.remoteStatus).toBe('unknown')
    expect(unknown?.rawRemoteStatus).toBe('mystery_status')
    expect(unknown?.progress).toBe(5)
    expect(unknown?.localStatus).toBeNull()

    const dataOnly = await store.read('rec_data')
    expect(dataOnly?.remoteStatus).toBe('success')
    expect(downloads).toEqual(['rec_success', 'rec_data'])

    // Terminal tasks are not polled again; running and unknown remain active.
    await clock.advanceNext()
    expect(calls).toHaveLength(2)
    const secondIds = (calls[1].options.body as { task_ids: string[] }).task_ids.sort()
    expect(secondIds).toEqual([uuidFor(10), uuidFor(16)].sort())
    await module.dispose()
  })

  it('chunks more than 100 known active IDs into <=100 batches and preserves missed records', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    const total = 101
    for (let index = 0; index < total; index += 1) {
      await seed(store, `rec_batch_${index}`, uuidFor(200 + index), clock, {
        remoteStatus: 'queued',
      })
    }
    const chunkSizes: number[] = []
    const requestedIds: string[] = []
    const { module, calls, downloads } = createHarness({
      clock,
      store,
      handler: (options) => {
        if (options.path !== '/tasks/list') return { tasks: {}, missed: null }
        const ids = (options.body as { task_ids: string[] }).task_ids
        chunkSizes.push(ids.length)
        requestedIds.push(...ids)
        expect(ids.length).toBeLessThanOrEqual(100)
        if (chunkSizes.length === 1) {
          return {
            tasks: Object.fromEntries(
              ids.map((id) => [id, { task_id: id, status: 'running', progress: 10 }]),
            ),
            missed: [],
          }
        }
        return { tasks: {}, missed: ids }
      },
    })
    await module.start()
    await clock.advanceNext()
    expect(chunkSizes).toEqual([100, 1])
    expect(calls).toHaveLength(2)
    expect(calls.every((call) => call.options.path === '/tasks/list')).toBe(true)
    expect(new Set(requestedIds).size).toBe(total)
    const records = (await store.list()).records
    expect(records).toHaveLength(total)
    const missedRecords = records.filter((record) => record.remoteStatus === 'queued')
    expect(missedRecords).toHaveLength(1)
    const runningRecords = records.filter((record) => record.remoteStatus === 'running')
    expect(runningRecords).toHaveLength(100)
    expect(downloads).toEqual([])
    await module.dispose()
  })
})

describe('Tripo reconciler automatic pure-data and no-file settlement', () => {
  function fixtureData(name: string): Record<string, unknown> {
    const parsed = JSON.parse(
      fs.readFileSync(
        path.resolve(process.cwd(), `tests/fixtures/tripo/responses/${name}.json`),
        'utf8',
      ),
    ) as { code: number; data: Record<string, unknown> }
    return parsed.data
  }

  it('settles rig_check pure data observed by the background cycle into completed_inline with inlineData', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    const remoteTaskId = uuidFor(190)
    const output = { riggable: true, rig_type: 'biped', ignored_extra: 'must-not-persist' }
    const rawSuccess = {
      task_id: remoteTaskId,
      status: 'success',
      progress: 100,
      output,
      prompt: 'ignored prompt',
    }
    const fetchSpy = vi.fn(async () => {
      throw new Error('pure-data success must not download files')
    })
    const { module, calls } = createHarness({
      clock,
      store,
      realDownloader: true,
      downloadFetch: fetchSpy as unknown as typeof fetch,
      handler: (options) => {
        if (options.path === '/animations/rig-check') return { task_id: remoteTaskId }
        if (options.path === '/tasks/list') {
          return taskListResponse([[remoteTaskId, rawSuccess]])
        }
        if (options.method === 'GET' && options.path === `/tasks/${remoteTaskId}`) {
          return rawSuccess
        }
        throw new Error(`unexpected request ${options.method} ${options.path}`)
      },
    })
    await module.start()
    const submitted = await module.submit(
      {
        capability: 'rig_check',
        inputs: { input: { kind: 'file_token', value: 'file_probe123' } },
      },
      { workspaceDir: workspace },
    )
    expect(submitted.remoteStatus).toBe('queued')
    await clock.advanceNext()
    const record = await store.read(submitted.localRef)
    expect(record?.remoteStatus).toBe('success')
    expect(record?.localStatus).toBe('completed_inline')
    expect(record?.inlineData).toEqual({ riggable: true, rig_type: 'biped' })
    expect(record?.publication).toBeNull()
    expect(fs.existsSync(record!.finalDir)).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
    const expectedData = { riggable: true, rig_type: 'biped' }
    const view = await module.task(submitted.localRef)
    expect(view.localStatus).toBe('completed_inline')
    expect(view.result).toEqual({ outcomeKind: 'data', data: expectedData })
    const listed = await module.tasks()
    expect(listed[0]?.localStatus).toBe('completed_inline')
    expect(listed[0]?.result).toEqual({ outcomeKind: 'data', data: expectedData })
    const waited = await module.wait(submitted.localRef, 50)
    expect(waited.localStatus).toBe('completed_inline')
    expect(waited.result).toEqual({ outcomeKind: 'data', data: expectedData })
    expect(
      calls.some((call) => call.options.method === 'POST' && call.options.path === '/tasks/list'),
    ).toBe(true)
    expect(fetchSpy).not.toHaveBeenCalled()
    await module.dispose()
  })

  it('settles pure data observed by explicit task refresh without a background timer', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    const remoteTaskId = uuidFor(191)
    const rawSuccess = {
      task_id: remoteTaskId,
      status: 'success',
      progress: 100,
      output: { riggable: false, rig_type: 'quadruped' },
    }
    await seed(store, 'rec_data_refresh', remoteTaskId, clock, {
      remoteStatus: 'queued',
      capability: 'rig_check',
      outcomeKind: 'data',
      model: undefined,
    })
    const fetchSpy = vi.fn(async () => {
      throw new Error('pure-data refresh must not download files')
    })
    const { module, calls } = createHarness({
      clock,
      store,
      realDownloader: true,
      downloadFetch: fetchSpy as unknown as typeof fetch,
      handler: (options) => {
        if (options.method === 'GET' && options.path === `/tasks/${remoteTaskId}`) {
          return rawSuccess
        }
        throw new Error(`unexpected request ${options.method} ${options.path}`)
      },
    })
    const view = await module.task('rec_data_refresh', { refresh: true })
    expect(calls.length).toBeGreaterThanOrEqual(2)
    expect((await store.read('rec_data_refresh'))?.localStatus).toBe('completed_inline')
    expect(view.localStatus).toBe('completed_inline')
    expect(view.result).toEqual({
      outcomeKind: 'data',
      data: { riggable: false, rig_type: 'quadruped' },
    })
    expect(await store.read('rec_data_refresh')).toMatchObject({
      inlineData: { riggable: false, rig_type: 'quadruped' },
      publication: null,
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    await module.dispose()
  })

  it('settles optional-only print_autofix with no model into completed_inline and keeps mixed data before publishing files', async () => {
    // check-only print_autofix: optional model role is absent, data is complete.
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    const checkId = uuidFor(192)
    const printData = fixtureData('print_autofix')
    const checkOutput = {
      printable: { ...(printData.output as Record<string, Record<string, unknown>>).printable },
    }
    const checkRaw = { ...printData, task_id: checkId, status: 'success', output: checkOutput }
    const checkFetch = vi.fn(async () => {
      throw new Error('check-only print success must not download files')
    })
    const check = createHarness({
      clock,
      store,
      realDownloader: true,
      downloadFetch: checkFetch as unknown as typeof fetch,
      handler: (options) => {
        if (options.path === '/tasks/list') {
          return taskListResponse([[checkId, checkRaw]])
        }
        if (options.method === 'GET' && options.path === `/tasks/${checkId}`) return checkRaw
        throw new Error(`unexpected request ${options.method} ${options.path}`)
      },
    })
    await seed(store, 'rec_print_check', checkId, clock, {
      remoteStatus: 'queued',
      capability: 'print_autofix',
      outcomeKind: 'files-and-data',
      model: undefined,
    })
    await check.module.start()
    await clock.advanceNext()
    const checkRecord = await store.read('rec_print_check')
    expect(checkRecord?.localStatus).toBe('completed_inline')
    expect(checkRecord?.publication).toBeNull()
    expect(checkRecord?.inlineData).toEqual({
      watertight: true,
      non_manifold: 0,
      thinwall_ratio: 0.000005,
    })
    expect(fs.existsSync(checkRecord!.finalDir)).toBe(false)
    expect(checkFetch).not.toHaveBeenCalled()
    const checkView = await check.module.task('rec_print_check')
    expect(checkView.result).toEqual({
      outcomeKind: 'files-and-data',
      data: { watertight: true, non_manifold: 0, thinwall_ratio: 0.000005 },
    })
    await check.module.dispose()

    // repair print_autofix with model: data is persisted and the model is published.
    fs.rmSync(home, { recursive: true, force: true })
    fs.mkdirSync(home)
    const mixedClock = new FakeClock(0)
    const mixedStore = createTripoTaskStore(home)
    const repairId = uuidFor(193)
    const repairRaw = { ...printData, task_id: repairId, status: 'success' }
    const body = Buffer.from('reconciled-repaired-model')
    const repairFetch = vi.fn(async () => new Response(new Uint8Array(body), { status: 200 }))
    const mixed = createHarness({
      clock: mixedClock,
      store: mixedStore,
      realDownloader: true,
      downloadFetch: repairFetch as unknown as typeof fetch,
      handler: (options) => {
        if (options.path === '/tasks/list') {
          return taskListResponse([[repairId, repairRaw]])
        }
        if (options.method === 'GET' && options.path === `/tasks/${repairId}`) return repairRaw
        throw new Error(`unexpected request ${options.method} ${options.path}`)
      },
    })
    await seed(mixedStore, 'rec_print_repair', repairId, mixedClock, {
      remoteStatus: 'queued',
      capability: 'print_autofix',
      outcomeKind: 'files-and-data',
      model: undefined,
    })
    await mixed.module.start()
    await mixedClock.advanceNext()
    const repairRecord = await mixedStore.read('rec_print_repair')
    expect(repairRecord?.localStatus).toBe('stored')
    expect(repairRecord?.publication?.state).toBe('stored')
    expect(repairRecord?.publication?.expected).toEqual([
      {
        role: 'model',
        relativePath: 'model.glb',
        bytes: body.length,
        sha256: crypto.createHash('sha256').update(body).digest('hex'),
      },
    ])
    expect(repairRecord?.inlineData).toEqual({
      watertight: true,
      non_manifold: 0,
      thinwall_ratio: 0.000005,
    })
    expect(repairFetch).toHaveBeenCalledTimes(1)
    const repairView = await mixed.module.task('rec_print_repair')
    expect(repairView.result).toMatchObject({
      outcomeKind: 'files-and-data',
      data: { watertight: true, non_manifold: 0, thinwall_ratio: 0.000005 },
    })
    expect(repairView.result?.artifacts?.[0]?.role).toBe('model')
    expect(fs.existsSync(repairView.result!.artifacts![0]!.path)).toBe(true)
    await mixed.module.dispose()
  })
})

describe('Tripo reconciler poll windows and unknown/timeout pauses', () => {
  it('pauses unknown status at unknownTimeoutMs default 120000 with tripo_task_status_unknown and stops polling', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    await seed(store, 'rec_unknown_timeout', uuidFor(30), clock, {
      remoteStatus: 'queued',
      progress: 5,
    })
    const { module, calls, downloads } = createHarness({
      clock,
      store,
      handler: (options) => {
        if (options.path === '/tasks/list') {
          return taskListResponse([
            [uuidFor(30), { task_id: uuidFor(30), status: 'unrecognized_status', progress: 7 }],
          ])
        }
        return { tasks: {}, missed: null }
      },
    })
    await module.start()
    let pauseSeen = false
    for (let i = 0; i < 60; i += 1) {
      await clock.advanceNext()
      const record = await store.read('rec_unknown_timeout')
      if (record?.pollPausedReason === 'unknown_timeout') {
        pauseSeen = true
        expect(record.remoteStatus).toBe('unknown')
        expect(record.rawRemoteStatus).toBe('unrecognized_status')
        expect(record.progress).toBe(7)
        expect(record.error?.code).toBe('tripo_task_status_unknown')
        expect(record.error?.retryable).toBe(true)
        expect(record.localStatus).toBeNull()
        break
      }
    }
    expect(pauseSeen).toBe(true)
    const pauseCalls = calls.length
    const paused = await store.read('rec_unknown_timeout')
    expect(clock.now() - 1000).toBeGreaterThanOrEqual(120000)
    expect(paused?.pollWindowStartedAt).toBe(0)
    // Auto polling is stopped; advancing timers performs no more queries.
    await clock.advance(200000)
    expect(calls.length).toBe(pauseCalls)
    expect(downloads).toEqual([])
    await module.dispose()
  })

  it('pauses active polling at activePollTimeoutMs default 1800000 keeping status and no download/resubmit', async () => {
    const clock = new FakeClock(1_800_000)
    const store = createTripoTaskStore(home)
    await seed(store, 'rec_active_timeout', uuidFor(40), clock, {
      remoteStatus: 'running',
      progress: 33,
      pollWindowStartedAt: 0,
    })
    const { module, calls, downloads } = createHarness({
      clock,
      store,
      handler: () => {
        throw new Error('should not query timed-out active record')
      },
    })
    await module.start()
    await clock.advanceNext()
    expect(calls).toEqual([])
    const paused = await store.read('rec_active_timeout')
    expect(paused?.remoteStatus).toBe('running')
    expect(paused?.progress).toBe(33)
    expect(paused?.pollPausedReason).toBe('active_timeout')
    expect(paused?.error?.code).toBe('tripo_task_poll_timeout')
    expect(paused?.error?.retryable).toBe(true)
    expect(paused?.localStatus).toBeNull()
    expect(downloads).toEqual([])
    expect(calls.every((call) => call.options.method !== 'POST')).toBe(true)
    await clock.advance(600000)
    expect(calls).toEqual([])
    await module.dispose()
  })

  it('persists pause/window across restart and lets explicit task refresh reset the window and clear pause', async () => {
    const clock = new FakeClock(1_800_000)
    const store = createTripoTaskStore(home)
    await seed(store, 'rec_paused', uuidFor(50), clock, {
      remoteStatus: 'running',
      progress: 22,
      pollWindowStartedAt: 0,
      pollPausedReason: 'active_timeout',
      error: {
        code: 'tripo_task_poll_timeout',
        message: 'Tripo active task polling window expired',
        retryable: true,
        details: { timeoutMs: 1800000, elapsedMs: 1800000 },
      },
    })
    const first = createHarness({
      clock,
      store,
      handler: () => {
        throw new Error('paused record must not be polled after restart')
      },
    })
    await first.module.start()
    await clock.advanceNext()
    expect(first.calls).toEqual([])
    const persisted = await store.read('rec_paused')
    expect(persisted?.pollPausedReason).toBe('active_timeout')
    expect(persisted?.pollWindowStartedAt).toBe(0)
    await first.module.dispose()

    // A new module instance sees the same persisted pause; explicit refresh resets it.
    const refreshClockNow = clock.now()
    const second = createHarness({
      clock,
      store,
      handler: (options) => {
        if (options.path === `/tasks/${uuidFor(50)}`) {
          return {
            task_id: uuidFor(50),
            status: 'running',
            progress: 55,
          }
        }
        return { tasks: {}, missed: null }
      },
    })
    const view = await second.module.task('rec_paused', { refresh: true })
    expect(view.remoteStatus).toBe('running')
    expect(view.progress).toBe(55)
    expect(view.pollPausedReason).toBeUndefined()
    expect(view.error).toBeUndefined()
    expect(second.calls).toHaveLength(1)
    expect(second.calls[0].options).toMatchObject({
      method: 'GET',
      path: `/tasks/${uuidFor(50)}`,
      safetyClass: 'safe-read',
    })
    const resetRecord = await store.read('rec_paused')
    expect(resetRecord?.pollWindowStartedAt).toBe(refreshClockNow)
    expect(resetRecord?.pollPausedReason).toBeUndefined()
    expect(resetRecord?.error).toBeUndefined()
    await second.module.dispose()

    // The reset window/pause state persists across another restart and resumes polling.
    const third = createHarness({
      clock,
      store,
      handler: (options) => {
        if (options.path === '/tasks/list') {
          return taskListResponse([
            [uuidFor(50), { task_id: uuidFor(50), status: 'running', progress: 60 }],
          ])
        }
        return { tasks: {}, missed: null }
      },
    })
    await third.module.start()
    await clock.advanceNext()
    expect(third.calls).toHaveLength(1)
    expect(third.calls[0].options.path).toBe('/tasks/list')
    const resumed = await store.read('rec_paused')
    expect(resumed?.progress).toBe(60)
    expect(resumed?.pollPausedReason).toBeUndefined()
    await third.module.dispose()
  })

  it('explicit wait refreshes and resets pause, then returns the current view after default 30000ms timeout', async () => {
    const clock = new FakeClock(5000)
    const store = createTripoTaskStore(home)
    await seed(store, 'rec_wait', uuidFor(60), clock, {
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
    const { module, calls } = createHarness({
      clock,
      store,
      handler: (options) => {
        if (options.path === `/tasks/${uuidFor(60)}`) {
          return { task_id: uuidFor(60), status: 'running', progress: 20 }
        }
        return { tasks: {}, missed: null }
      },
    })
    const waitPromise = module.wait('rec_wait')
    let resolved = false
    let resolvedView: TripoTaskView | null = null
    void waitPromise.then((view) => {
      resolved = true
      resolvedView = view
    })
    await flushAsync()
    expect(calls).toHaveLength(1)
    expect(calls[0].options.path).toBe(`/tasks/${uuidFor(60)}`)
    expect(resolved).toBe(false)
    const reset = await store.read('rec_wait')
    expect(reset?.pollWindowStartedAt).toBe(5000)
    expect(reset?.pollPausedReason).toBeUndefined()
    expect(reset?.error).toBeUndefined()
    await clock.advance(29999)
    expect(resolved).toBe(false)
    await clock.advance(1)
    await flushAsync()
    expect(resolved).toBe(true)
    const finalView = resolvedView as unknown as TripoTaskView
    expect(finalView).toMatchObject({
      ref: 'rec_wait',
      remoteStatus: 'running',
      progress: 20,
    })
    expect(finalView.error).toBeUndefined()
    expect(finalView.pollPausedReason).toBeUndefined()
    const afterTimeout = await store.read('rec_wait')
    expect(afterTimeout?.error).toBeUndefined()
    expect(afterTimeout?.pollWindowStartedAt).toBe(5000)
    await module.dispose()
  })
})

describe('Tripo reconciler uncertainty and lifecycle', () => {
  it('does not resubmit a submission_uncertain record after restart', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    await seed(store, 'rec_uncertain', uuidFor(70), clock, {
      remoteTaskId: undefined,
      remoteStatus: null,
      localStatus: 'submission_uncertain',
      submissionUncertain: true,
      error: {
        code: 'tripo_submission_uncertain',
        message: 'POST timed out',
        retryable: false,
      },
      publication: null,
    })
    const first = createHarness({
      clock,
      store,
      handler: () => {
        throw new Error('uncertain record must not trigger any query or create POST')
      },
    })
    await first.module.start()
    await clock.advanceNext()
    expect(first.calls).toEqual([])
    await first.module.dispose()

    const second = createHarness({
      clock,
      store,
      handler: () => {
        throw new Error('restart must not resubmit uncertain record')
      },
    })
    await second.module.start()
    await clock.advance(60000)
    expect(second.calls).toEqual([])
    const record = await store.read('rec_uncertain')
    expect(record?.localStatus).toBe('submission_uncertain')
    expect(record?.submissionUncertain).toBe(true)
    expect(record?.remoteTaskId).toBeUndefined()
    await second.module.dispose()
  })

  it('dispose stops timers, aborts in-flight queries and is idempotent', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    await seed(store, 'rec_dispose', uuidFor(80), clock)
    let inFlightStarted = false
    let aborted = false
    const { module, calls } = createHarness({
      clock,
      store,
      handler: (options) => {
        inFlightStarted = true
        return new Promise((resolve, reject) => {
          const signal = options.signal
          if (!signal) return // never resolves without injected signal
          if (signal.aborted) {
            aborted = true
            reject(new Error('aborted'))
            return
          }
          signal.addEventListener(
            'abort',
            () => {
              aborted = true
              reject(new Error('aborted'))
            },
            { once: true },
          )
        })
      },
    })
    await module.start()
    expect(clock.pendingCount()).toBe(1)
    await clock.advanceNext()
    expect(inFlightStarted).toBe(true)
    const disposePromise = module.dispose()
    await flushAsync()
    await disposePromise
    expect(aborted).toBe(true)
    expect(clock.pendingCount()).toBe(0)
    const callsAfterDispose = calls.length
    await clock.advance(120000)
    expect(calls.length).toBe(callsAfterDispose)
    await module.dispose()
    expect(clock.pendingCount()).toBe(0)
  })
})

describe('Tripo delivery retry, restart and explicit refresh recovery', () => {
  const RIG_FIXTURE = JSON.parse(
    fs.readFileSync(
      path.resolve(process.cwd(), 'tests/fixtures/tripo/responses/rig_model.json'),
      'utf8',
    ),
  ) as { code: number; data: Record<string, unknown> }

  function rigResponse(taskId: string, url: string): Record<string, unknown> {
    return {
      ...RIG_FIXTURE.data,
      task_id: taskId,
      output: { model_url: url },
    }
  }

  function createDeliveryHarness(options: {
    clock: FakeClock
    store: TripoTaskStore
    remoteTaskId: string
    fetchImpl: typeof fetch
    urlTag?: string
  }): {
    module: ReturnType<typeof createTripoModule>
    calls: TripoRequestOptions[]
    taskGets: () => number
  } {
    const calls: TripoRequestOptions[] = []
    let taskGets = 0
    const transportFactory = (() => ({
      async requestJson<T = unknown>(requestOptions: TripoRequestOptions): Promise<T> {
        calls.push(requestOptions)
        if (
          requestOptions.method === 'GET' &&
          requestOptions.path === `/tasks/${options.remoteTaskId}`
        ) {
          taskGets += 1
          const tag = options.urlTag ?? 'run'
          const url = `https://cdn.tripo3d.ai/output/rigged.glb?token=${tag}-${taskGets}`
          return rigResponse(options.remoteTaskId, url) as T
        }
        throw new Error(
          `unexpected transport request ${requestOptions.method} ${requestOptions.path}`,
        )
      },
    })) as unknown as TripoModuleTransportFactory
    const module = createTripoModule({
      home,
      env: { TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' },
      vault: createFakeVault(),
      store: options.store,
      files: createFakeFiles(),
      transportFactory,
      clock: options.clock,
      random: () => 0.5,
      downloadFetch: options.fetchImpl,
    })
    return { module, calls, taskGets: () => taskGets }
  }

  function fetchRecorder(options: { fail: () => boolean }): {
    fetchImpl: typeof fetch
    urls: string[]
  } {
    const urls: string[] = []
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      urls.push(url)
      if (options.fail()) throw new TypeError('offline artifact host')
      return new Response(new Uint8Array(Buffer.from('downloaded-model-bytes')), {
        status: 200,
      })
    }) as typeof fetch
    return { fetchImpl, urls }
  }

  const rigRecordOverrides: Partial<TripoTaskRecord> = {
    capability: 'rig_model',
    model: 'v1.0-20240301',
    remoteStatus: 'success',
    outcomeKind: 'files-and-data',
    localStatus: 'pending_download',
  }

  it('persists download_failed, retries once on a new reconciler instance with a refreshed URL, and never loops', async () => {
    const remoteTaskId = uuidFor(30)
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    await seed(store, 'delivery_restart', remoteTaskId, clock, rigRecordOverrides)
    const firstFetch = fetchRecorder({ fail: () => true })
    const first = createDeliveryHarness({
      clock,
      store,
      remoteTaskId,
      fetchImpl: firstFetch.fetchImpl,
    })
    await first.module.start()
    await clock.advanceNext()
    expect(first.calls).toHaveLength(1)
    expect(firstFetch.urls).toHaveLength(1)
    const failed = await store.read('delivery_restart')
    expect(failed?.localStatus).toBe('download_failed')
    expect(failed?.publication).toBeNull()
    expect(failed?.error).toMatchObject({
      code: 'tripo_download_failed',
      retryable: true,
    })
    // Same process: no automatic busy loop after a failure.
    await clock.advance(20000)
    expect(first.calls).toHaveLength(1)
    expect(firstFetch.urls).toHaveLength(1)
    await first.module.dispose()

    const restartClock = new FakeClock(1000)
    const restartedStore = createTripoTaskStore(home)
    const restartFetch = fetchRecorder({ fail: () => true })
    const restarted = createDeliveryHarness({
      clock: restartClock,
      store: restartedStore,
      remoteTaskId,
      fetchImpl: restartFetch.fetchImpl,
      urlTag: 'restart',
    })
    await restarted.module.start()
    await restartClock.advanceNext()
    // One refreshed task GET and one artifact attempt; the URL is freshly signed.
    expect(restarted.calls).toHaveLength(1)
    expect(restarted.calls[0]).toMatchObject({
      method: 'GET',
      path: `/tasks/${remoteTaskId}`,
      safetyClass: 'safe-read',
    })
    expect(restarted.taskGets()).toBe(1)
    expect(restartFetch.urls).toHaveLength(1)
    expect(restartFetch.urls[0]).toContain('token=restart-1')
    expect(restartFetch.urls[0]).not.toBe(firstFetch.urls[0])
    const stillFailed = await restartedStore.read('delivery_restart')
    expect(stillFailed?.localStatus).toBe('download_failed')
    expect(stillFailed?.error?.retryable).toBe(true)
    await restartClock.advance(30000)
    expect(restarted.calls).toHaveLength(1)
    expect(restartFetch.urls).toHaveLength(1)
    await restarted.module.dispose()
  })

  it('explicit task refresh rearms failed delivery, downloads with a new URL, publishes stored and never posts billable creates', async () => {
    const remoteTaskId = uuidFor(31)
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    await seed(store, 'delivery_refresh', remoteTaskId, clock, rigRecordOverrides)
    let shouldFail = true
    const fetchMock = fetchRecorder({ fail: () => shouldFail })
    const harness = createDeliveryHarness({
      clock,
      store,
      remoteTaskId,
      fetchImpl: fetchMock.fetchImpl,
    })
    await harness.module.start()
    await clock.advanceNext()
    expect(fetchMock.urls).toHaveLength(1)
    const failedRecord = await store.read('delivery_refresh')
    expect(failedRecord?.localStatus).toBe('download_failed')
    const failedView = await harness.module.task('delivery_refresh')
    expect(failedView.result).toBeUndefined()
    expect(fs.existsSync(failedRecord!.stagingDir)).toBe(false)
    expect(fs.existsSync(failedRecord!.finalDir)).toBe(false)

    shouldFail = false
    const refreshed = await harness.module.task('delivery_refresh', { refresh: true })
    expect(refreshed.localStatus).toBe('stored')
    expect(refreshed.result?.artifacts).toHaveLength(1)
    const artifact = refreshed.result!.artifacts![0]!
    expect(artifact.role).toBe('model')
    expect(fs.existsSync(artifact.path)).toBe(true)
    const stored = await store.read('delivery_refresh')
    expect(stored?.localStatus).toBe('stored')
    expect(stored?.publication?.state).toBe('stored')
    expect(fetchMock.urls).toHaveLength(2)
    expect(fetchMock.urls[1]).not.toBe(fetchMock.urls[0])
    expect(fetchMock.urls[1]).toContain('token=')
    expect(harness.calls.every((call) => call.method === 'GET')).toBe(true)
    expect(
      harness.calls.filter((call) => (call.safetyClass as string) === 'billable-submit'),
    ).toEqual([])
    await harness.module.dispose()
  })

  it('explicit refresh recovers a publishing record from complete final files without GET, download or rename', async () => {
    const remoteTaskId = uuidFor(32)
    const clock = new FakeClock(0)
    const realStore = createTripoTaskStore(home)
    await seed(realStore, 'delivery_publishing', remoteTaskId, clock, rigRecordOverrides)
    let failStoredWrites = 1
    let storedWrites = 0
    const store = {
      profileHome: realStore.profileHome,
      tasksDir: realStore.tasksDir,
      read: (ref: string) => realStore.read(ref),
      list: () => realStore.list(),
      remove: (ref: string) => realStore.remove(ref),
      transact: (ref: string, change: Parameters<TripoTaskStore['transact']>[1]) =>
        realStore.transact(ref, change),
      reserveObservationTicket: (ref: string) => realStore.reserveObservationTicket(ref),
      subscribe: (listener: Parameters<TripoTaskStore['subscribe']>[0]) =>
        realStore.subscribe(listener),
      write: async (record: TripoTaskRecord) => {
        if (record.publication?.state === 'stored') {
          storedWrites += 1
          if (failStoredWrites > 0) {
            failStoredWrites -= 1
            throw new Error('injected stored record write failure')
          }
        }
        return realStore.write(record)
      },
    } as unknown as TripoTaskStore
    const fetchMock = fetchRecorder({ fail: () => false })
    const harness = createDeliveryHarness({
      clock,
      store,
      remoteTaskId,
      fetchImpl: fetchMock.fetchImpl,
    })
    await harness.module.start()
    await clock.advanceNext()
    expect(storedWrites).toBe(1)
    expect(harness.calls).toHaveLength(1)
    expect(fetchMock.urls).toHaveLength(1)
    const publishing = await realStore.read('delivery_publishing')
    expect(publishing?.publication?.state).toBe('publishing')
    expect(publishing?.localStatus).toBe('pending_download')
    const targetDir = publishing!.publication!.targetDir
    expect(fs.existsSync(targetDir)).toBe(true)
    expect(fs.existsSync(publishing!.stagingDir)).toBe(false)
    const viewBefore = await harness.module.task('delivery_publishing')
    expect(viewBefore.result).toBeUndefined()

    const originalRename = fs.renameSync.bind(fs)
    const refreshRenames: Array<[string, string]> = []
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from) === publishing!.stagingDir || String(to) === targetDir) {
        refreshRenames.push([String(from), String(to)])
      }
      return originalRename(from, to)
    })
    const refreshed = await harness.module.task('delivery_publishing', { refresh: true })
    renameSpy.mockRestore()
    expect(refreshRenames).toEqual([])
    expect(harness.calls).toHaveLength(1)
    expect(fetchMock.urls).toHaveLength(1)
    expect(refreshed.localStatus).toBe('stored')
    expect(refreshed.result?.artifacts).toHaveLength(1)
    expect(fs.existsSync(refreshed.result!.artifacts![0]!.path)).toBe(true)
    const stored = await realStore.read('delivery_publishing')
    expect(stored?.publication?.state).toBe('stored')
    expect(stored?.localStatus).toBe('stored')
    expect(harness.calls.every((call) => call.method === 'GET')).toBe(true)
    await harness.module.dispose()
  })
})

describe('Tripo wait timeout contract', () => {
  it('rejects non-positive, non-finite and non-number timeouts locally with zero network calls', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    await seed(store, 'wait_contract', uuidFor(90), clock, {
      remoteStatus: 'running',
      localStatus: null,
    })
    const { module, calls } = createHarness({
      clock,
      store,
      handler: () => {
        throw new Error('invalid wait timeout must not reach transport')
      },
    })
    const invalidTimeouts: unknown[] = [
      0,
      -1,
      -250,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      '100',
      null,
      {},
    ]
    for (const invalid of invalidTimeouts) {
      await expect(module.wait('wait_contract', invalid as number)).rejects.toMatchObject({
        code: 'tripo_invalid_request',
        retryable: false,
        details: { field: 'timeoutMs' },
      })
    }
    expect(calls).toEqual([])
    await expect(module.wait('missing_ref', 0)).rejects.toMatchObject({
      code: 'tripo_invalid_request',
      details: { field: 'timeoutMs' },
    })
    expect(calls).toEqual([])
    await module.dispose()
  })

  it('still accepts positive integer, positive fractional and default timeouts', async () => {
    for (const timeout of [123, 0.5, 1.5]) {
      const clock = new FakeClock(0)
      const store = createTripoTaskStore(home)
      await seed(store, 'wait_positive', uuidFor(91), clock, {
        remoteStatus: 'running',
        localStatus: null,
      })
      const { module, calls } = createHarness({
        clock,
        store,
        handler: () => ({ task_id: uuidFor(91), status: 'running', progress: 10 }),
      })
      const waitPromise = module.wait('wait_positive', timeout)
      await flushAsync()
      expect(calls).toHaveLength(1)
      expect(clock.scheduledDelays).toContain(timeout)
      await clock.advance(timeout)
      const view = await waitPromise
      expect(view.ref).toBe('wait_positive')
      expect(view.remoteStatus).toBe('running')
      await module.dispose()
    }
  })
})

describe('Tripo explicit refresh in-flight download single-flight', () => {
  const REFRESH_TASK_OUTPUT = {
    model_url: 'https://cdn.tripo3d.ai/output/fresh.glb',
    rendered_image_url: 'https://cdn.tripo3d.ai/output/fresh.png',
  }

  function createDeferredPort(): {
    port: TripoDownloadPort
    attempts: string[]
    releaseAll: () => void
  } {
    const attempts: string[] = []
    const releases: Array<() => void> = []
    const port: TripoDownloadPort = {
      async requestDownload(localRef) {
        attempts.push(localRef)
        if (attempts.length === 1) {
          await new Promise<void>((resolve) => releases.push(resolve))
        }
      },
    }
    return {
      port,
      attempts,
      releaseAll: () => {
        for (const release of releases.splice(0)) release()
      },
    }
  }

  it('getTask(refresh:true) on an in-flight pending_download keeps the latch and never re-enters requestDownload', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    const remoteTaskId = uuidFor(95)
    await seed(store, 'inflight_refresh', remoteTaskId, clock, {
      remoteStatus: 'success',
      localStatus: 'pending_download',
      capability: 'text_to_model',
      model: 'v3.5-20261108',
      outcomeKind: 'files',
    })
    const deferred = createDeferredPort()
    const harness = createHarness({
      clock,
      store,
      downloadPort: deferred.port,
      handler: () => ({
        task_id: remoteTaskId,
        status: 'success',
        progress: 100,
        output: REFRESH_TASK_OUTPUT,
      }),
    })
    await harness.module.start()
    await clock.advanceNext()
    expect(deferred.attempts).toEqual(['inflight_refresh'])
    expect(harness.calls).toHaveLength(0)
    let refreshing: Promise<TripoTaskView> | undefined
    try {
      refreshing = harness.module.task('inflight_refresh', { refresh: true })
      await flushAsync()
      expect(deferred.attempts).toEqual(['inflight_refresh'])
      expect(harness.calls).toHaveLength(1)
      expect(harness.calls[0]?.options).toMatchObject({ method: 'GET', safetyClass: 'safe-read' })
      const view = await refreshing
      expect(view.ref).toBe('inflight_refresh')
      expect(view.localStatus).toBe('pending_download')
      expect(view.result).toBeUndefined()
      expect(harness.calls.every((call) => call.options.method === 'GET')).toBe(true)
    } finally {
      deferred.releaseAll()
      await Promise.race([
        refreshing?.catch(() => undefined) ?? Promise.resolve(),
        new Promise((resolve) => setTimeout(resolve, 20)),
      ])
      await harness.module.dispose()
    }
    expect(deferred.attempts).toEqual(['inflight_refresh'])
  })

  it('wait explicit refresh on an in-flight pending_download keeps the latch and returns the current view', async () => {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    const remoteTaskId = uuidFor(96)
    await seed(store, 'inflight_wait', remoteTaskId, clock, {
      remoteStatus: 'success',
      localStatus: 'pending_download',
      capability: 'text_to_model',
      model: 'v3.5-20261108',
      outcomeKind: 'files',
    })
    const deferred = createDeferredPort()
    const harness = createHarness({
      clock,
      store,
      downloadPort: deferred.port,
      handler: () => ({
        task_id: remoteTaskId,
        status: 'success',
        progress: 100,
        output: REFRESH_TASK_OUTPUT,
      }),
    })
    await harness.module.start()
    await clock.advanceNext()
    expect(deferred.attempts).toEqual(['inflight_wait'])
    let waiting: Promise<TripoTaskView> | undefined
    try {
      waiting = harness.module.wait('inflight_wait', 1.5)
      await flushAsync()
      expect(deferred.attempts).toEqual(['inflight_wait'])
      expect(harness.calls).toHaveLength(1)
      const view = await waiting
      expect(view.ref).toBe('inflight_wait')
      expect(view.localStatus).toBe('pending_download')
      expect(deferred.attempts).toEqual(['inflight_wait'])
      expect(harness.calls.every((call) => call.options.method === 'GET')).toBe(true)
    } finally {
      deferred.releaseAll()
      await Promise.race([
        waiting?.catch(() => undefined) ?? Promise.resolve(),
        new Promise((resolve) => setTimeout(resolve, 20)),
      ])
      await harness.module.dispose()
    }
    expect(deferred.attempts).toEqual(['inflight_wait'])
  })
})

describe('Tripo publishing recovery single-flight guard', () => {
  function createRecoveryPort(): {
    port: TripoDownloadPort
    attempts: string[]
    resolveAll: () => void
    rejectAll: (error: Error) => void
  } {
    const attempts: string[] = []
    const waiters: Array<{ resolve: () => void; reject: (error: Error) => void }> = []
    const port: TripoDownloadPort = {
      async requestDownload(localRef) {
        attempts.push(localRef)
        if (attempts.length === 1) {
          await new Promise<void>((resolve, reject) => waiters.push({ resolve, reject }))
        }
      },
    }
    return {
      port,
      attempts,
      resolveAll: () => {
        for (const waiter of waiters.splice(0)) waiter.resolve()
      },
      rejectAll: (error) => {
        for (const waiter of waiters.splice(0)) waiter.reject(error)
      },
    }
  }

  async function seedPublishingRecord(
    localRef: string,
    remoteTaskId: string,
  ): Promise<{ clock: FakeClock; store: TripoTaskStore }> {
    const clock = new FakeClock(0)
    const store = createTripoTaskStore(home)
    const base = baseRecord(localRef, remoteTaskId, clock)
    await seed(store, localRef, remoteTaskId, clock, {
      remoteStatus: 'success',
      localStatus: 'pending_download',
      capability: 'text_to_model',
      model: 'v3.5-20261108',
      outcomeKind: 'files',
      publication: {
        state: 'publishing',
        targetDir: base.finalDir,
        expected: [
          {
            role: 'model',
            relativePath: 'model.glb',
            bytes: 1,
            sha256: 'a'.repeat(64),
          },
        ],
      },
    })
    return { clock, store }
  }

  it('two concurrent getTask(refresh:true) calls on a publishing record invoke requestDownload once', async () => {
    const localRef = 'publishing_refresh_pair'
    const remoteTaskId = uuidFor(97)
    const { clock, store } = await seedPublishingRecord(localRef, remoteTaskId)
    const deferred = createRecoveryPort()
    const harness = createHarness({
      clock,
      store,
      downloadPort: deferred.port,
      handler: () => {
        throw new Error('publishing recovery must not GET a signed URL')
      },
    })
    let first: Promise<TripoTaskView> | undefined
    let second: Promise<TripoTaskView> | undefined
    try {
      first = harness.module.task(localRef, { refresh: true })
      second = harness.module.task(localRef, { refresh: true })
      await flushAsync()
      expect(deferred.attempts).toEqual([localRef])
      expect(harness.calls).toEqual([])
      deferred.resolveAll()
      const [view1, view2] = await Promise.all([first, second])
      expect(view1.localStatus).toBe('pending_download')
      expect(view2.localStatus).toBe('pending_download')
      expect(deferred.attempts).toEqual([localRef])
      expect(harness.calls).toEqual([])
    } finally {
      deferred.resolveAll()
      await Promise.allSettled([first, second])
      await harness.module.dispose()
    }
  })

  it('two concurrent wait(ref) refresh segments on a publishing record invoke requestDownload once', async () => {
    const localRef = 'publishing_wait_pair'
    const remoteTaskId = uuidFor(98)
    const { clock, store } = await seedPublishingRecord(localRef, remoteTaskId)
    const deferred = createRecoveryPort()
    const harness = createHarness({
      clock,
      store,
      downloadPort: deferred.port,
      handler: () => {
        throw new Error('publishing wait recovery must not GET a signed URL')
      },
    })
    let first: Promise<TripoTaskView> | undefined
    let second: Promise<TripoTaskView> | undefined
    try {
      first = harness.module.wait(localRef)
      second = harness.module.wait(localRef)
      await flushAsync()
      expect(deferred.attempts).toEqual([localRef])
      expect(harness.calls).toEqual([])
      deferred.resolveAll()
      const [view1, view2] = await Promise.all([first, second])
      expect(view1.localStatus).toBe('pending_download')
      expect(view2.localStatus).toBe('pending_download')
      expect(deferred.attempts).toEqual([localRef])
      expect(harness.calls).toEqual([])
    } finally {
      deferred.resolveAll()
      await Promise.allSettled([first, second])
      await harness.module.dispose()
    }
  })

  it('blocks background reconcile trigger during direct publishing recovery and allows one retry after finally release', async () => {
    const localRef = 'publishing_background_guard'
    const remoteTaskId = uuidFor(99)
    const { clock, store } = await seedPublishingRecord(localRef, remoteTaskId)
    const deferred = createRecoveryPort()
    let getCalls = 0
    const reconciler = createTripoReconciler({
      store,
      getClient: async () => {
        getCalls += 1
        throw new Error('publishing recovery must not GET a signed URL')
      },
      downloadPort: deferred.port,
      clock,
      random: () => 0.5,
    })
    let first: Promise<TripoTaskView> | undefined
    let second: Promise<TripoTaskView> | undefined
    try {
      await reconciler.start()
      first = reconciler.getTask(localRef, { refresh: true })
      await flushAsync()
      expect(deferred.attempts).toEqual([localRef])
      // Background cycle must see the same guard and not enter requestDownload.
      await clock.advanceNext()
      expect(deferred.attempts).toEqual([localRef])
      expect(getCalls).toBe(0)
      deferred.rejectAll(new Error('injected publishing recovery failure'))
      await expect(first).rejects.toThrow('injected publishing recovery failure')
      expect(deferred.attempts).toEqual([localRef])

      // The in-flight guard is released in finally; the next explicit refresh may re-arm once.
      second = reconciler.getTask(localRef, { refresh: true })
      await flushAsync()
      expect(deferred.attempts).toEqual([localRef, localRef])
      deferred.resolveAll()
      await expect(second).resolves.toMatchObject({ ref: localRef })
      expect(deferred.attempts).toEqual([localRef, localRef])
      expect(getCalls).toBe(0)
    } finally {
      deferred.resolveAll()
      await Promise.allSettled([first, second])
      await reconciler.dispose()
    }
  })
})
