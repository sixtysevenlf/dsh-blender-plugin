import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TripoModuleError, createTripoModule } from '../../../../runtime/tripo/index.js'
import type {
  TripoCallContext,
  TripoModuleOptions,
  TripoModuleRequestClient,
  TripoModuleTransportFactory,
  TripoRequest,
} from '../../../../runtime/tripo/index.js'
import type {
  TripoCredentialVault,
  TripoStoredCredential,
} from '../../../../runtime/tripo/credential-vault.js'
import type { TripoFilesUploader } from '../../../../runtime/tripo/inputs.js'
import { createTripoTaskStore } from '../../../../runtime/tripo/store.js'
import type { TripoTaskRecord, TripoTaskStore } from '../../../../runtime/tripo/store.js'
import type { TripoReconciler } from '../../../../runtime/tripo/reconciler.js'
import type { TripoRequestOptions } from '../../../../runtime/tripo/transport.js'

const KEY = 'tsk_live_module_lifecycle_secret_123456'
const TASK_ID = '123e4567-e89b-42d3-a456-426614174000'
const SESSION_ID = '987e6543-e21b-42d3-a456-426614174000'

class FakeClock {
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
}

function createFakeVault(counts: {
  availableCalls: number
  loadCalls: number
  saveCalls: number
  deleteCalls: number
}): TripoCredentialVault {
  let stored: TripoStoredCredential | null = null
  return {
    async available() {
      counts.availableCalls += 1
      return true
    },
    async load() {
      counts.loadCalls += 1
      return stored ? { ...stored } : null
    },
    async save(credential) {
      counts.saveCalls += 1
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
      counts.deleteCalls += 1
      if (!stored) return false
      stored = null
      return true
    },
  }
}

function createFakeFiles(counts: { uploadCalls: number }): TripoFilesUploader {
  return {
    async upload(input) {
      counts.uploadCalls += 1
      return {
        fileToken: 'file_uploaded123',
        kind: input.path.toLowerCase().endsWith('.glb') ? 'model' : 'image',
        format: input.format ?? 'png',
        size: 1,
        mode: 'multipart',
      }
    },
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

function seededRecord(workspace: string): TripoTaskRecord {
  const iso = '2026-01-02T03:04:05.000Z'
  return {
    schemaVersion: 1,
    localRef: 'hist_task',
    remoteTaskId: TASK_ID,
    capability: 'text_to_model',
    model: 'v3.5-20261108',
    requestSummary: { inputs: [] },
    externalTaskIdLabel: `text_to_model:${TASK_ID}`,
    createdAt: iso,
    updatedAt: iso,
    pollWindowStartedAt: 0,
    remoteStatus: 'queued',
    outcomeKind: 'files',
    outputDir: workspace,
    stagingDir: path.join(workspace, '.tripo-staging', 'hist_task'),
    finalDir: path.join(workspace, 'tripo-hist_tas'),
    localStatus: null,
    publication: null,
    submissionUncertain: false,
  }
}

let root: string
let workspace: string
let home: string

function context(): TripoCallContext {
  return { workspaceDir: workspace }
}

function submitRequest(): TripoRequest {
  return {
    capability: 'rig_check',
    inputs: { input: { kind: 'file_token', value: 'file_probe123' } },
  }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-module-lifecycle-'))
  workspace = path.join(root, 'workspace')
  home = path.join(root, 'profile-home')
  fs.mkdirSync(workspace)
  fs.mkdirSync(home)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('Tripo module dispose lifecycle', () => {
  it('rejects every new work entry locally after dispose with zero side effects while pure reads continue', async () => {
    const realStore = createTripoTaskStore(home)
    const seeded = seededRecord(workspace)
    await realStore.write(seeded)
    let storeWrites = 0
    const store = {
      profileHome: realStore.profileHome,
      tasksDir: realStore.tasksDir,
      read: (ref: string) => realStore.read(ref),
      list: () => realStore.list(),
      remove: (ref: string) => realStore.remove(ref),
      write: async (record: TripoTaskRecord) => {
        storeWrites += 1
        return realStore.write(record)
      },
    } as unknown as TripoTaskStore
    const vaultCounts = {
      availableCalls: 0,
      loadCalls: 0,
      saveCalls: 0,
      deleteCalls: 0,
    }
    const fileCounts = { uploadCalls: 0 }
    let transportCalls = 0
    let factoryCalls = 0
    const transportFactory = vi.fn((credential: { region: 'ov' | 'cn'; apiKey: string }) => {
      factoryCalls += 1
      expect(credential.apiKey).toBe(KEY)
      const client: TripoModuleRequestClient = {
        async requestJson<T = unknown>(_options: TripoRequestOptions): Promise<T> {
          transportCalls += 1
          throw new Error('disposed module must not reach transport')
        },
      }
      return client
    }) as unknown as TripoModuleTransportFactory
    const clock = new FakeClock()
    const options: TripoModuleOptions = {
      home,
      env: { TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' },
      vault: createFakeVault(vaultCounts),
      store,
      files: createFakeFiles(fileCounts),
      transportFactory,
      clock,
      random: () => 0.5,
    }
    const module = createTripoModule(options)
    await module.start()
    expect(clock.pendingCount()).toBe(1)
    await module.connections.state()
    const baseline = {
      storeWrites,
      vault: { ...vaultCounts },
      files: { ...fileCounts },
      factoryCalls,
      transportCalls,
      records: (await realStore.list()).records.length,
      timers: clock.pendingCount(),
    }

    await Promise.all([module.dispose(), module.dispose()])
    expect(clock.pendingCount()).toBe(0)
    await module.dispose()

    const rejected: Array<[string, () => Promise<unknown>]> = [
      ['submit', () => module.submit(submitRequest(), context())],
      ['task.refresh', () => module.task('hist_task', { refresh: true })],
      ['wait', () => module.wait('hist_task', 10)],
      ['queryTasks', () => module.queryTasks([TASK_ID])],
      ['account.balance', () => module.account.balance()],
      [
        'account.usage',
        () =>
          module.account.usage({
            startTime: '2026-10-01T00:00:00Z',
            endTime: '2026-11-01T00:00:00Z',
          }),
      ],
      [
        'files.upload',
        () =>
          module.files.upload({
            path: path.join(workspace, 'missing.png'),
            workspaceDir: workspace,
          }),
      ],
      [
        'maskSessions.open',
        () =>
          module.maskSessions.open(
            { image: { kind: 'url', value: 'https://example.com/source.png' } },
            context(),
          ),
      ],
      [
        'maskSessions.send',
        () => module.maskSessions.send(SESSION_ID, { content: 'blocked' }, context()),
      ],
      ['maskSessions.get', () => module.maskSessions.get(SESSION_ID)],
      [
        'maskSessions.finish',
        () => module.maskSessions.finish(SESSION_ID, { maskVersion: 1 }, context()),
      ],
      [
        'connections.connect',
        () => module.connections.connect({ region: 'ov', apiKey: 'candidate-key-value' }),
      ],
      ['connections.disconnect', () => module.connections.disconnect('conn-1')],
    ]
    for (const [operation, invoke] of rejected) {
      const error = await rejectError(invoke())
      expect(error.code, operation).toBe('tripo_invalid_configuration')
      expect(error.retryable, operation).toBe(false)
      expect(error.details, operation).toMatchObject({ state: 'disposed' })
      expect(typeof (error.details as Record<string, unknown>).operation, operation).toBe('string')
    }

    // Pure synchronous reads and local history remain available.
    const catalog = await module.catalog()
    expect(catalog.operations).toHaveLength(30)
    const prepared = await module.prepare(
      {
        capability: 'text_to_model',
        model: 'v3.5-20261108',
        inputs: { prompt: { kind: 'text', value: 'cat' } },
      },
      context(),
    )
    expect(prepared.capability).toBe('text_to_model')
    const localTasks = await module.tasks()
    expect(localTasks.map((view) => view.ref)).toEqual(['hist_task'])
    const localTask = await module.task('hist_task')
    expect(localTask.ref).toBe('hist_task')
    const explicitLocal = await module.task('hist_task', { refresh: false })
    expect(explicitLocal.ref).toBe('hist_task')
    const connections = await module.connections.state()
    expect(connections.connections).toHaveLength(1)

    expect(storeWrites).toBe(baseline.storeWrites)
    expect(vaultCounts).toEqual(baseline.vault)
    expect(fileCounts).toEqual(baseline.files)
    expect(factoryCalls).toBe(baseline.factoryCalls)
    expect(transportCalls).toBe(baseline.transportCalls)
    expect((await realStore.list()).records).toHaveLength(baseline.records)
    expect(clock.pendingCount()).toBe(0)

    // start after dispose never wakes the module or starts a timer.
    await module.start()
    expect(clock.pendingCount()).toBe(0)
    expect(factoryCalls).toBe(baseline.factoryCalls)
    expect(transportCalls).toBe(baseline.transportCalls)
  })

  it('lets an admitted direct account read settle naturally across dispose without waiting or waking work', async () => {
    const realStore = createTripoTaskStore(home)
    await realStore.write(seededRecord(workspace))
    let storeWrites = 0
    const store = {
      profileHome: realStore.profileHome,
      tasksDir: realStore.tasksDir,
      read: (ref: string) => realStore.read(ref),
      list: () => realStore.list(),
      remove: (ref: string) => realStore.remove(ref),
      write: async (record: TripoTaskRecord) => {
        storeWrites += 1
        return realStore.write(record)
      },
    } as unknown as TripoTaskStore
    const vaultCounts = {
      availableCalls: 0,
      loadCalls: 0,
      saveCalls: 0,
      deleteCalls: 0,
    }
    let releaseBalance: (() => void) | undefined
    let releaseUsage: (() => void) | undefined
    let remainingReads = 0
    const transportCalls: string[] = []
    const transportFactory = vi.fn((credential: { region: 'ov' | 'cn'; apiKey: string }) => {
      expect(credential.apiKey).toBe(KEY)
      const client: TripoModuleRequestClient = {
        async requestJson<T = unknown>(options: TripoRequestOptions): Promise<T> {
          transportCalls.push(options.path)
          if (options.path === '/account/balance') {
            return await new Promise<T>((resolve) => {
              releaseBalance = () =>
                resolve({
                  balance: 123,
                  frozen: 4,
                  currency: 'USD',
                  balance_amount: '1.23',
                  frozen_amount: '0.04',
                } as T)
            })
          }
          if (options.path === '/account/usage/history') {
            return await new Promise<T>((resolve) => {
              releaseUsage = () =>
                resolve({
                  items: [],
                  has_more: false,
                  next_cursor: null,
                } as T)
            })
          }
          throw new Error(`unexpected path ${options.path}`)
        },
      }
      return client
    }) as unknown as TripoModuleTransportFactory
    const clock = new FakeClock()
    const module = createTripoModule({
      home,
      env: { TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' },
      vault: createFakeVault(vaultCounts),
      store,
      files: createFakeFiles({ uploadCalls: 0 }),
      transportFactory,
      clock,
      random: () => 0.5,
    })
    await module.start()
    expect(clock.pendingCount()).toBe(1)
    await module.connections.state()
    const baselineWrites = storeWrites
    const baselineVault = { ...vaultCounts }
    const baselineRecords = (await realStore.list()).records.length

    let balanceSettled = false
    const balancePromise = module.account.balance().finally(() => {
      balanceSettled = true
    })
    let usageSettled = false
    const usagePromise = module.account
      .usage({
        startTime: '2026-10-01T00:00:00Z',
        endTime: '2026-11-01T00:00:00Z',
      })
      .finally(() => {
        usageSettled = true
      })
    for (let i = 0; i < 20 && remainingReads < 2; i += 1) {
      remainingReads = (releaseBalance ? 1 : 0) + (releaseUsage ? 1 : 0)
      if (remainingReads < 2) await new Promise((resolve) => setImmediate(resolve))
    }
    expect(transportCalls).toEqual(['/account/balance', '/account/usage/history'])
    expect(releaseBalance).toBeTypeOf('function')
    expect(releaseUsage).toBeTypeOf('function')
    expect(balanceSettled).toBe(false)
    expect(usageSettled).toBe(false)

    let disposeSettled = false
    const disposePromise = Promise.all([module.dispose(), module.dispose()]).then(() => {
      disposeSettled = true
    })
    for (let i = 0; i < 10 && !disposeSettled; i += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(disposeSettled).toBe(true)
    await disposePromise
    expect(balanceSettled).toBe(false)
    expect(usageSettled).toBe(false)
    expect(clock.pendingCount()).toBe(0)

    releaseBalance?.()
    releaseUsage?.()
    const balance = await balancePromise
    expect(balance).toEqual({
      balance: 123,
      frozen: 4,
      currency: 'USD',
      balanceAmount: '1.23',
      frozenAmount: '0.04',
    })
    const usagePage = await usagePromise
    expect(usagePage).toEqual({ items: [], hasMore: false })
    expect(balanceSettled).toBe(true)
    expect(usageSettled).toBe(true)
    expect(clock.pendingCount()).toBe(0)
    expect(storeWrites).toBe(baselineWrites)
    expect(vaultCounts).toEqual(baselineVault)
    expect((await realStore.list()).records).toHaveLength(baselineRecords)
    expect(transportCalls).toEqual(['/account/balance', '/account/usage/history'])

    // New direct reads after dispose stay local invalid_configuration with zero HTTP.
    const balanceError = await rejectError(module.account.balance())
    expect(balanceError.code).toBe('tripo_invalid_configuration')
    expect(balanceError.retryable).toBe(false)
    expect(balanceError.details).toMatchObject({ state: 'disposed' })
    const usageError = await rejectError(
      module.account.usage({
        startTime: '2026-10-01T00:00:00Z',
        endTime: '2026-11-01T00:00:00Z',
      }),
    )
    expect(usageError.code).toBe('tripo_invalid_configuration')
    expect(usageError.retryable).toBe(false)
    expect(usageError.details).toMatchObject({ state: 'disposed' })
    expect(transportCalls).toEqual(['/account/balance', '/account/usage/history'])
    expect(storeWrites).toBe(baselineWrites)
    expect(vaultCounts).toEqual(baselineVault)
    expect(clock.pendingCount()).toBe(0)

    await module.dispose()
    await module.start()
    expect(clock.pendingCount()).toBe(0)
    expect(transportCalls).toEqual(['/account/balance', '/account/usage/history'])
  })

  it('marks disposed synchronously on entry before awaiting an in-flight dispose', async () => {
    let releaseDispose: (() => void) | undefined
    const disposeGate = new Promise<void>((resolve) => {
      releaseDispose = resolve
    })
    let disposeCalls = 0
    const reconciler = {
      async start() {},
      wake() {},
      async getTask() {
        throw new Error('not used')
      },
      async wait() {
        throw new Error('not used')
      },
      async dispose() {
        disposeCalls += 1
        await disposeGate
      },
    } as unknown as TripoReconciler
    const store = createTripoTaskStore(home)
    const module = createTripoModule({
      home,
      env: { TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' },
      vault: createFakeVault({
        availableCalls: 0,
        loadCalls: 0,
        saveCalls: 0,
        deleteCalls: 0,
      }),
      store,
      files: createFakeFiles({ uploadCalls: 0 }),
      transportFactory: (() => {
        throw new Error('dispose guard must not resolve a transport')
      }) as unknown as TripoModuleTransportFactory,
      clock: new FakeClock(),
      reconciler,
    })
    const firstDispose = module.dispose()
    const secondDispose = module.dispose()
    const blocked = await rejectError(module.submit(submitRequest(), context()))
    expect(blocked.code).toBe('tripo_invalid_configuration')
    expect(blocked.retryable).toBe(false)
    expect(blocked.details).toMatchObject({ state: 'disposed' })
    expect((await store.list()).records).toEqual([])
    releaseDispose?.()
    await Promise.all([firstDispose, secondDispose])
    expect(disposeCalls).toBe(1)
  })
})
