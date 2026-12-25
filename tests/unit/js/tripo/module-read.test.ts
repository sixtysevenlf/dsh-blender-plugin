import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as tripoIndex from '../../../../runtime/tripo/index.js'
import { TripoModuleError, createTripoModule } from '../../../../runtime/tripo/index.js'
import type {
  TripoBatchTasksView,
  TripoBalanceView,
  TripoCallContext,
  TripoCatalogView,
  TripoModule,
  TripoModuleOptions,
  TripoModuleRequestClient,
  TripoModuleTransportFactory,
  TripoPreparedView,
  TripoRequest,
  TripoUsagePage,
  TripoUsageQuery,
} from '../../../../runtime/tripo/index.js'
import type {
  TripoCredentialVault,
  TripoStoredCredential,
} from '../../../../runtime/tripo/credential-vault.js'
import type { TripoRequestOptions } from '../../../../runtime/tripo/transport.js'
import { createTripoTaskStore } from '../../../../runtime/tripo/store.js'
import type { TripoTaskRecord, TripoTaskStore } from '../../../../runtime/tripo/store.js'
import type { TripoRegion } from '../../../../runtime/tripo/types.js'

const KEY = 'nonsecret-module-read-key-123456'
const ID_1 = '123e4567-e89b-42d3-a456-426614174000'
const ID_2 = '987e6543-e21b-42d3-a456-426614174000'
const ID_3 = '11111111-2222-4333-8444-555555555555'

interface FakeVaultState {
  vault: TripoCredentialVault
  availableCalls: number
  loadCalls: number
  saveCalls: number
  deleteCalls: number
  stored: TripoStoredCredential | null
}

function createFakeVault(): FakeVaultState {
  let stored: TripoStoredCredential | null = null
  const state: FakeVaultState = {
    availableCalls: 0,
    loadCalls: 0,
    saveCalls: 0,
    deleteCalls: 0,
    stored: null,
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
        state.saveCalls += 1
        stored = {
          version: 1,
          id: credential.id,
          region: credential.region,
          apiKey: credential.apiKey,
          ...(credential.label !== undefined ? { label: credential.label } : {}),
        }
        state.stored = stored
        return { ...stored }
      },
      async delete() {
        state.deleteCalls += 1
        if (stored === null) return false
        stored = null
        state.stored = null
        return true
      },
    },
  }
  return state
}

interface RecordedCall {
  credential: { region: TripoRegion; apiKey: string }
  options: TripoRequestOptions
}

type Handler = (
  options: TripoRequestOptions,
  credential: { region: TripoRegion; apiKey: string },
) => unknown | Promise<unknown>

function makeHarness(
  options: {
    env?: Record<string, string | undefined>
    vault?: FakeVaultState
    handler?: Handler
    store?: TripoTaskStore
  } = {},
): {
  module: TripoModule
  calls: RecordedCall[]
  factoryMock: ReturnType<typeof vi.fn>
  vault: FakeVaultState
} {
  const calls: RecordedCall[] = []
  const vault = options.vault ?? createFakeVault()
  const handler: Handler =
    options.handler ??
    (() => ({
      balance: 100,
      frozen: 0,
      currency: 'USD',
      balance_amount: '1.00',
      frozen_amount: '0.00',
    }))
  const factoryMock = vi.fn(
    (credential: { region: TripoRegion; apiKey: string }): TripoModuleRequestClient => ({
      async requestJson<T = unknown>(requestOptions: TripoRequestOptions): Promise<T> {
        calls.push({ credential: { ...credential }, options: requestOptions })
        const result = await handler(requestOptions, credential)
        return result as T
      },
    }),
  )
  const module = createTripoModule({
    home,
    env: options.env ?? { TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' },
    vault: vault.vault,
    ...(options.store ? { store: options.store } : {}),
    transportFactory: factoryMock as unknown as TripoModuleTransportFactory,
  })
  return { module, calls, factoryMock, vault }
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
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-module-read-'))
  home = path.join(workspace, 'profile-home')
  fs.mkdirSync(home)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(workspace, { recursive: true, force: true })
})

describe('Tripo module public facade and offline catalog/prepare', () => {
  it('exposes the public type fixture through the public module facade', async () => {
    const fixture = {
      module: null as unknown as TripoModule,
      request: {
        capability: 'text_to_model',
        model: 'v3.5-20261108',
        inputs: { prompt: { kind: 'text', value: 'cat' } },
      } as TripoRequest,
      prepare: (m: TripoModule, r: TripoRequest, c: TripoCallContext): Promise<TripoPreparedView> =>
        m.prepare(r, c),
      catalog: (m: TripoModule): Promise<TripoCatalogView> => m.catalog(),
      balance: (m: TripoModule): Promise<TripoBalanceView> => m.account.balance(),
      usage: (m: TripoModule, q: TripoUsageQuery): Promise<TripoUsagePage> => m.account.usage(q),
      batch: (m: TripoModule, refs: string[]): Promise<TripoBatchTasksView> => m.queryTasks(refs),
      errorCtor: TripoModuleError,
    }
    const { module } = makeHarness({
      handler: (requestOptions) => {
        if (requestOptions.path === '/account/usage/history') {
          return { items: [], has_more: false, next_cursor: null }
        }
        if (requestOptions.path === '/tasks/list') return { tasks: {}, missed: null }
        return {
          balance: 100,
          frozen: 0,
          currency: 'USD',
          balance_amount: '1.00',
          frozen_amount: '0.00',
        }
      },
    })
    fixture.module = module
    expect(fixture.errorCtor).toBe(TripoModuleError)
    const context: TripoCallContext = { workspaceDir: workspace }
    const prepared = await fixture.prepare(module, fixture.request, context)
    expect(prepared.capability).toBe('text_to_model')
    const catalog = await fixture.catalog(module)
    expect(catalog.operations).toHaveLength(30)
    const balance = await fixture.balance(module)
    expect(balance.currency).toBe('USD')
    const usage = await fixture.usage(module, {
      startTime: '2026-10-01T00:00:00Z',
      endTime: '2026-11-01T00:00:00Z',
    })
    expect(usage).toHaveProperty('items')
    const batch = await fixture.batch(module, [ID_1])
    expect(batch).toHaveProperty('missed')
  })

  it('serves catalog offline without credentials and returns filtered same-shape subsets', async () => {
    const factoryMock = vi.fn()
    const module = createTripoModule({
      home,
      env: {},
      transportFactory: factoryMock as unknown as TripoModuleTransportFactory,
    })
    const full = await module.catalog()
    expect(full.docsAsOf).toBe('2026-12-23')
    expect(full.sourcePath).toBeTruthy()
    expect(full.sourceSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(full.operations).toHaveLength(30)
    expect(full.capabilities).toHaveLength(20)
    expect(full.models.length).toBeGreaterThan(0)
    const textToModel = full.capabilities.find((cap) => cap.id === 'text_to_model')
    expect(textToModel).toBeTruthy()
    expect(textToModel?.inputPolicy).toBeTypeOf('object')
    expect(textToModel?.validation).toHaveProperty('rules')
    expect(textToModel?.outcome).toBeTypeOf('object')
    expect(full.operations.some((op) => op.id === 'files.presign')).toBe(true)
    expect(full.operations.some((op) => op.id === 'account.usage')).toBe(true)
    expect(factoryMock).not.toHaveBeenCalled()
    expect(listFilesRecursive(home)).toEqual([])

    const byCapability = await module.catalog({ capability: 'text_to_model' })
    expect(Object.keys(byCapability).sort()).toEqual(Object.keys(full).sort())
    expect(byCapability.capabilities.map((cap) => cap.id)).toEqual(['text_to_model'])
    expect(byCapability.operations.length).toBeGreaterThan(0)
    expect(
      byCapability.operations.every(
        (op) =>
          op.taskCapability === 'text_to_model' ||
          op.id === 'text_to_model' ||
          op.entry === 'text_to_model',
      ),
    ).toBe(true)
    expect(byCapability.models.length).toBeLessThanOrEqual(full.models.length)

    const groupName = full.operations[0].group
    const byGroup = await module.catalog({ group: groupName })
    expect(Object.keys(byGroup).sort()).toEqual(Object.keys(full).sort())
    expect(byGroup.operations.length).toBeGreaterThan(0)
    expect(byGroup.operations.every((op) => op.group === groupName)).toBe(true)
    expect(byGroup.capabilities.every((cap) => cap.id !== undefined)).toBe(true)

    const byModel = await module.catalog({ model: 'v3.5-20261108' })
    expect(Object.keys(byModel).sort()).toEqual(Object.keys(full).sort())
    expect(byModel.models.map((model) => model.id)).toEqual(['v3.5-20261108'])
  })

  it('prepares valid requests offline with non-sensitive summaries and resolved outputDir', async () => {
    const vault = createFakeVault()
    const factoryMock = vi.fn()
    const module = createTripoModule({
      home,
      env: {},
      vault: vault.vault,
      transportFactory: factoryMock as unknown as TripoModuleTransportFactory,
    })
    const prompt = 'a very private prompt that should only be summarized'
    const prepared = await module.prepare(
      {
        capability: 'text_to_model',
        model: 'v3.5-20261108',
        inputs: { prompt: { kind: 'text', value: prompt } },
        params: { texture: false },
        outputDir: 'out',
      },
      { workspaceDir: workspace },
    )
    expect(prepared.capability).toBe('text_to_model')
    expect(prepared.model).toBe('v3.5-20261108')
    expect(prepared.params).toEqual({ texture: false })
    expect(prepared.inputs).toEqual([
      { field: 'prompt', kind: 'text', summary: `text(${prompt.length} chars)` },
    ])
    expect(JSON.stringify(prepared.inputs)).not.toContain(prompt)
    expect(prepared.outputs.kind).toBe('files')
    expect(prepared.outputs.fileRoles).toContain('model')
    expect(prepared.outputDir).toBe(path.join(fs.realpathSync(workspace), 'out'))
    expect(factoryMock).not.toHaveBeenCalled()
    expect(vault.availableCalls).toBe(0)
    expect(vault.loadCalls).toBe(0)
    expect(vault.saveCalls).toBe(0)
    expect(listFilesRecursive(home)).toEqual([])
  })

  it('returns the same local validation errors from prepare and submit with zero HTTP', async () => {
    const { module, calls, factoryMock, vault } = makeHarness()
    const invalidRequests: Array<[TripoRequest, string, string]> = [
      [
        {
          capability: 'text_to_model',
          inputs: { prompt: { kind: 'text', value: 'x' } },
        },
        'tripo_invalid_request',
        'model',
      ],
      [
        {
          capability: 'text_to_model',
          model: 'made-up-model',
          inputs: { prompt: { kind: 'text', value: 'x' } },
        },
        'tripo_model_unsupported',
        'model',
      ],
      [
        {
          capability: 'text_to_model',
          model: 'v3.5-20261108',
          inputs: { prompt: { kind: 'text', value: 'x' } },
          params: { texture: 'not-a-boolean' as unknown as boolean },
        },
        'tripo_invalid_request',
        'texture',
      ],
    ]
    for (const [request, code, field] of invalidRequests) {
      const prepareError = await rejectError(module.prepare(request, { workspaceDir: workspace }))
      const submitError = await rejectError(module.submit(request, { workspaceDir: workspace }))
      expect(prepareError.code).toBe(code)
      expect(submitError.code).toBe(code)
      expect(prepareError.details).toMatchObject({ field })
      expect(submitError.details).toMatchObject({ field })
    }
    expect(calls).toEqual([])
    expect(factoryMock).not.toHaveBeenCalled()
    expect(vault.saveCalls).toBe(0)
  })
})

describe('Tripo module account balance and usage history', () => {
  it('reads balance with GET only and maps the public balance whitelist', async () => {
    const { module, calls, factoryMock } = makeHarness({
      handler: () => ({
        balance: 10000.5,
        frozen: 200,
        currency: 'USD',
        balance_amount: '100.01',
        frozen_amount: '2.00',
        credits_consumed: 999,
        ignored: 'secret',
      }),
    })
    const balance = await module.account.balance()
    expect(balance).toEqual({
      balance: 10000.5,
      frozen: 200,
      currency: 'USD',
      balanceAmount: '100.01',
      frozenAmount: '2.00',
    })
    expect(Object.keys(balance).sort()).toEqual([
      'balance',
      'balanceAmount',
      'currency',
      'frozen',
      'frozenAmount',
    ])
    expect(calls).toHaveLength(1)
    expect(calls[0].credential).toEqual({ region: 'ov', apiKey: KEY })
    expect(calls[0].options).toMatchObject({
      method: 'GET',
      path: '/account/balance',
      safetyClass: 'safe-read',
    })
    expect(calls[0].options.body).toBeUndefined()
    expect(factoryMock).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(balance)).not.toContain(KEY)
  })

  it('validates usage locally before credentials/HTTP and passes canonical snake_case query', async () => {
    const invalidQueries: Array<[unknown, string]> = [
      [null, 'query'],
      [{ startTime: '2026-10-01T00:00:00', endTime: '2026-10-02T00:00:00Z' }, 'startTime'],
      [{ startTime: '2026-13-01T00:00:00Z', endTime: '2026-10-02T00:00:00Z' }, 'startTime'],
      [{ startTime: '2026-02-30T00:00:00Z', endTime: '2026-03-02T00:00:00Z' }, 'startTime'],
      [{ startTime: '2026-10-01T00:00:00Z', endTime: '2026-10-01T00:00:00Z' }, 'endTime'],
      [{ startTime: '2026-10-02T00:00:00Z', endTime: '2026-10-01T00:00:00Z' }, 'endTime'],
      [{ startTime: '2026-09-01T00:00:00Z', endTime: '2026-10-03T00:00:00Z' }, 'endTime'],
      [
        { startTime: '2026-10-01T00:00:00Z', endTime: '2026-10-02T00:00:00Z', pageSize: 0 },
        'pageSize',
      ],
      [
        { startTime: '2026-10-01T00:00:00Z', endTime: '2026-10-02T00:00:00Z', pageSize: 101 },
        'pageSize',
      ],
      [
        { startTime: '2026-10-01T00:00:00Z', endTime: '2026-10-02T00:00:00Z', pageSize: 1.5 },
        'pageSize',
      ],
      [
        {
          startTime: '2026-10-01T00:00:00Z',
          endTime: '2026-10-02T00:00:00Z',
          pageSize: '10',
        },
        'pageSize',
      ],
      [
        { startTime: '2026-10-01T00:00:00Z', endTime: '2026-10-02T00:00:00Z', cursor: '' },
        'cursor',
      ],
      [
        { startTime: '2026-10-01T00:00:00Z', endTime: '2026-10-02T00:00:00Z', cursor: '  ' },
        'cursor',
      ],
      [
        { startTime: '2026-10-01T00:00:00Z', endTime: '2026-10-02T00:00:00Z', cursor: 123 },
        'cursor',
      ],
    ]
    for (const [query, field] of invalidQueries) {
      const fresh = makeHarness()
      const error = await rejectError(fresh.module.account.usage(query as TripoUsageQuery))
      expect(error.code).toBe('tripo_invalid_request')
      expect(error.details).toMatchObject({ field })
      expect(fresh.factoryMock).not.toHaveBeenCalled()
      expect(fresh.calls).toEqual([])
      expect(fresh.vault.availableCalls).toBe(0)
      expect(fresh.vault.loadCalls).toBe(0)
      expect(listFilesRecursive(home)).toEqual([])
    }
  })

  it('maps usage pagination and whitelists items without prompts, URLs or disk writes', async () => {
    const cursor = 'opaque-cursor==/+=?keep-as-is'
    const startTime = '2026-10-01T00:00:00Z'
    const endTime = '2026-11-01T00:00:00Z'
    const { module, calls, factoryMock } = makeHarness({
      handler: () => ({
        items: [
          {
            task_id: ID_1,
            type: 'text_to_model',
            model_version: 'v3.1-20260211',
            status: 'success',
            created_at: '2026-10-30T15:59:58.123456Z',
            completed_at: '2026-10-30T16:01:12.654321Z',
            credits_consumed: 30,
            cost_amount: '0.30',
            currency: 'USD',
            prompt: 'very secret prompt',
            input: { prompt: 'secret' },
            output: { model_url: 'https://signed.example/model.glb?X-Amz-Signature=secret' },
          },
          {
            task_id: ID_2,
            type: 'text_to_image',
            status: 'success',
            created_at: '2026-10-29T00:00:00Z',
            credits_consumed: 0,
            cost_amount: '0.00',
            currency: 'USD',
          },
        ],
        has_more: true,
        next_cursor: 'next-opaque-cursor',
        leaked_page_field: 'ignore-me',
      }),
    })
    const page = await module.account.usage({
      startTime,
      endTime,
      pageSize: 25,
      cursor,
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].options).toEqual({
      method: 'GET',
      path: '/account/usage/history',
      query: {
        start_time: startTime,
        end_time: endTime,
        page_size: 25,
        cursor,
      },
      safetyClass: 'safe-read',
    })
    expect(page).toEqual({
      items: [
        {
          taskId: ID_1,
          type: 'text_to_model',
          modelVersion: 'v3.1-20260211',
          status: 'success',
          createdAt: '2026-10-30T15:59:58.123456Z',
          completedAt: '2026-10-30T16:01:12.654321Z',
          creditsConsumed: 30,
          costAmount: '0.30',
          currency: 'USD',
        },
        {
          taskId: ID_2,
          type: 'text_to_image',
          status: 'success',
          createdAt: '2026-10-29T00:00:00Z',
          creditsConsumed: 0,
          costAmount: '0.00',
          currency: 'USD',
        },
      ],
      hasMore: true,
      nextCursor: 'next-opaque-cursor',
    })
    const serialized = JSON.stringify(page)
    expect(serialized).not.toContain('very secret prompt')
    expect(serialized).not.toContain('https://')
    expect(serialized).not.toContain('X-Amz-Signature')
    expect(serialized).not.toContain('leaked_page_field')
    expect(factoryMock).toHaveBeenCalledTimes(1)
    expect(fs.readdirSync(home)).toEqual([])
    expect(listFilesRecursive(workspace).filter((file) => !file.startsWith(home))).toEqual([])
  })

  it('defaults page_size to 100, omits absent cursor and propagates official 400 as tripo_invalid_request', async () => {
    const { module, calls } = makeHarness({
      handler: () => ({
        items: [],
        has_more: false,
        next_cursor: null,
      }),
    })
    const page = await module.account.usage({
      startTime: '2026-10-01T00:00:00Z',
      endTime: '2026-10-02T00:00:00Z',
    })
    expect(page).toEqual({ items: [], hasMore: false })
    expect(calls[0].options.query).toEqual({
      start_time: '2026-10-01T00:00:00Z',
      end_time: '2026-10-02T00:00:00Z',
      page_size: 100,
    })

    const opaque = 'legal-but-expired-cursor'
    const failing = makeHarness({
      handler: (options) => {
        expect(options.query).toMatchObject({ cursor: opaque })
        throw new TripoModuleError({
          code: 'tripo_invalid_request',
          message: `cursor rejected key ${KEY}`,
          retryable: false,
          details: { field: 'cursor', echo: KEY },
        })
      },
    })
    const error = await rejectError(
      failing.module.account.usage({
        startTime: '2026-10-01T00:00:00Z',
        endTime: '2026-10-02T00:00:00Z',
        cursor: opaque,
      }),
    )
    expect(error.code).toBe('tripo_invalid_request')
    expect(error.retryable).toBe(false)
    expect(failing.calls[0].options.query).toMatchObject({ cursor: opaque })
    expect(JSON.stringify(error)).not.toContain(KEY)
  })

  it('returns tripo_not_connected for balance without credentials and writes no files', async () => {
    const vault = createFakeVault()
    const { module, calls } = makeHarness({ env: {}, vault })
    const error = await rejectError(module.account.balance())
    expect(error.code).toBe('tripo_not_connected')
    expect(calls).toEqual([])
    expect(vault.saveCalls).toBe(0)
    expect(listFilesRecursive(home)).toEqual([])
  })
})

describe('Tripo module read-only batch task query', () => {
  it('deduplicates official IDs, calls only POST /tasks/list and normalizes tasks/missed', async () => {
    const { module, calls, factoryMock } = makeHarness({
      handler: () => ({
        tasks: {
          [ID_1]: {
            task_id: ID_1,
            type: 'text_to_model',
            status: 'success',
            progress: 100,
            credits_consumed: 30,
            cost_amount: '0.30',
            currency: 'USD',
            files_expired: false,
            prompt: 'private prompt text',
            output: { model_url: 'https://secret.example/model.glb' },
          },
          [ID_2]: {
            task_id: ID_2,
            type: 'image_to_model',
            status: 'banned',
            progress: 20,
            error_code: 2010,
            error_message: `Insufficient balance ${KEY}`,
          },
        },
        missed: [ID_3],
      }),
    })
    const result = await module.queryTasks([ID_1, ID_1, ID_2])
    expect(calls).toHaveLength(1)
    expect(calls[0].credential).toEqual({ region: 'ov', apiKey: KEY })
    expect(calls[0].options).toEqual({
      method: 'POST',
      path: '/tasks/list',
      body: { task_ids: [ID_1, ID_2] },
      safetyClass: 'safe-read',
    })
    expect(factoryMock).toHaveBeenCalledTimes(1)
    expect(result.missed).toEqual([ID_3])
    expect(Object.keys(result.tasks).sort()).toEqual([ID_1, ID_2].sort())
    expect(result.tasks[ID_1]).toEqual({
      taskId: ID_1,
      rawStatus: 'success',
      normalizedStatus: 'success',
      progress: 100,
      filesExpired: false,
      creditsConsumed: 30,
      costAmount: '0.30',
      currency: 'USD',
    })
    expect(result.tasks[ID_2]).toMatchObject({
      taskId: ID_2,
      rawStatus: 'banned',
      normalizedStatus: 'failed',
      progress: 20,
    })
    expect(result.tasks[ID_2].error).toMatchObject({
      code: 'tripo_insufficient_balance',
      retryable: false,
      upstreamCode: 2010,
    })
    expect(JSON.stringify(result)).not.toContain('private prompt text')
    expect(JSON.stringify(result)).not.toContain('https://')
    expect(JSON.stringify(result)).not.toContain(KEY)
    expect(listFilesRecursive(home)).toEqual([])
  })

  it('maps legacy expired/unknown statuses and treats null/omitted missed as empty', async () => {
    const { module } = makeHarness({
      handler: () => ({
        tasks: {
          [ID_1]: { task_id: ID_1, status: 'expired', type: 'text_to_model' },
          [ID_2]: { task_id: ID_2, status: 'brand_new_status', type: 'text_to_model' },
        },
        missed: null,
      }),
    })
    const result = await module.queryTasks([ID_1, ID_2])
    expect(result.tasks[ID_1]).toMatchObject({
      rawStatus: 'expired',
      normalizedStatus: 'failed',
    })
    expect(result.tasks[ID_2]).toMatchObject({
      rawStatus: 'brand_new_status',
      normalizedStatus: 'unknown',
    })
    expect(result.missed).toEqual([])
  })

  it('validates every member, deduplicates in first-seen order, then applies the 1..100 unique limit', async () => {
    const uuidAt = (index: number): string =>
      `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, '0')}`
    const repeated = makeHarness({ handler: () => ({ tasks: {}, missed: [] }) })
    await repeated.module.queryTasks(Array.from({ length: 101 }, () => ID_1))
    expect(repeated.calls).toHaveLength(1)
    expect(repeated.calls[0].options.body).toEqual({ task_ids: [ID_1] })

    const ordered = makeHarness({ handler: () => ({ tasks: {}, missed: [] }) })
    await ordered.module.queryTasks([ID_2, ID_1, ID_2, ID_1])
    expect(ordered.calls).toHaveLength(1)
    expect(ordered.calls[0].options.body).toEqual({ task_ids: [ID_2, ID_1] })

    const boundary = makeHarness({ handler: () => ({ tasks: {}, missed: [] }) })
    const hundred = Array.from({ length: 100 }, (_, index) => uuidAt(index))
    await boundary.module.queryTasks(hundred)
    expect(boundary.calls).toHaveLength(1)
    expect(boundary.calls[0].options.body).toEqual({ task_ids: hundred })

    const rejected: Array<unknown> = [
      [ID_1, ID_1, 'not-a-task-id'],
      Array.from({ length: 101 }, (_, index) => uuidAt(index)),
    ]
    for (const refs of rejected) {
      const fresh = makeHarness()
      const error = await rejectError(fresh.module.queryTasks(refs as string[]))
      expect(error.code).toBe('tripo_invalid_request')
      expect(error.details).toMatchObject({ field: 'refs' })
      expect(fresh.factoryMock).not.toHaveBeenCalled()
      expect(fresh.calls).toEqual([])
      expect(fresh.vault.availableCalls).toBe(0)
      expect(fresh.vault.loadCalls).toBe(0)
    }
  })

  it('rejects invalid refs locally before credentials/HTTP and never probes unknown IDs', async () => {
    const invalidRefs: Array<[unknown, string]> = [
      [[], 'refs'],
      ['not-an-array', 'refs'],
      [['not-a-task-id'], 'refs'],
      [[''], 'refs'],
      [[ID_1, 42], 'refs'],
      [[ID_1, 'task_123'], 'refs'],
    ]
    const tooMany = Array.from({ length: 101 }, (_, index) => {
      const hex = (index + 1).toString(16).padStart(12, '0')
      return `00000000-0000-4000-8000-${hex}`
    })
    invalidRefs.push([tooMany, 'refs'])
    for (const [refs, field] of invalidRefs) {
      const fresh = makeHarness()
      const error = await rejectError(fresh.module.queryTasks(refs as string[]))
      expect(error.code).toBe('tripo_invalid_request')
      expect(error.details).toMatchObject({ field })
      expect(fresh.factoryMock).not.toHaveBeenCalled()
      expect(fresh.calls).toEqual([])
      expect(fresh.vault.availableCalls).toBe(0)
      expect(fresh.vault.loadCalls).toBe(0)
    }
    const missedHarness = makeHarness({
      handler: () => ({ tasks: {}, missed: [ID_2] }),
    })
    const result = await missedHarness.module.queryTasks([ID_1])
    expect(missedHarness.calls).toHaveLength(1)
    expect(result).toEqual({ tasks: {}, missed: [ID_2] })
    expect(listFilesRecursive(home)).toEqual([])
  })
})

describe('Tripo facade export surface', () => {
  it('does not export internal mutable services and freezes the public method surface', () => {
    const exported = Object.keys(tripoIndex).sort()
    expect(exported).toContain('createTripoModule')
    expect(exported).toContain('TripoModuleError')
    for (const internal of [
      'createTripoConnections',
      'createTripoTransport',
      'createOsKeyringVault',
      'createTripoFiles',
      'TripoConnections',
      'TripoTransport',
      'OsKeyringVault',
      'TripoFilesService',
    ]) {
      expect(exported).not.toContain(internal)
    }
    const { module } = makeHarness()
    expect(Object.isFrozen(module)).toBe(true)
    expect(Object.keys(module).sort()).toEqual([
      'account',
      'catalog',
      'connections',
      'dispose',
      'files',
      'maskSessions',
      'prepare',
      'queryTasks',
      'start',
      'submit',
      'task',
      'tasks',
      'wait',
    ])
    for (const internal of ['vault', 'transport', 'store', 'reconciler', 'credentials']) {
      expect(Object.prototype.hasOwnProperty.call(module, internal)).toBe(false)
    }
  })
})

describe('Tripo local task listing order contract', () => {
  function listRecord(
    localRef: string,
    updatedAt: string,
    overrides: Partial<TripoTaskRecord> = {},
  ): TripoTaskRecord {
    return {
      schemaVersion: 1,
      localRef,
      capability: 'text_to_model',
      createdAt: updatedAt,
      updatedAt,
      pollWindowStartedAt: 0,
      remoteStatus: 'queued',
      outcomeKind: 'files',
      outputDir: workspace,
      stagingDir: path.join(workspace, '.tripo-staging', localRef),
      finalDir: path.join(workspace, `tripo-${localRef.slice(0, 8)}`),
      localStatus: null,
      publication: null,
      ...overrides,
    }
  }

  it('sorts tasks by updatedAt descending stably and applies active/limit filters after sorting', async () => {
    const store = createTripoTaskStore(home)
    await store.write(listRecord('a_old', '2026-01-01T00:00:00.000Z', { remoteStatus: 'running' }))
    await store.write(
      listRecord('b_new', '2026-03-01T00:00:00.000Z', {
        remoteStatus: 'success',
        localStatus: 'stored',
      }),
    )
    await store.write(listRecord('c_mid', '2026-02-02T00:00:00.000Z', { remoteStatus: 'queued' }))
    await store.write(listRecord('d_mid', '2026-02-01T00:00:00.000Z', { remoteStatus: 'running' }))
    await store.write(listRecord('e_mid', '2026-02-01T00:00:00.000Z', { remoteStatus: 'running' }))
    const { module } = makeHarness({ store })
    const latest = await module.tasks({ limit: 1 })
    expect(latest.map((view) => view.ref)).toEqual(['b_new'])
    const all = await module.tasks()
    expect(all.map((view) => view.ref)).toEqual(['b_new', 'c_mid', 'd_mid', 'e_mid', 'a_old'])
    const activeLimited = await module.tasks({ active: true, limit: 2 })
    expect(activeLimited.map((view) => view.ref)).toEqual(['c_mid', 'd_mid'])
    const activeAll = await module.tasks({ active: true })
    expect(activeAll.map((view) => view.ref)).toEqual(['c_mid', 'd_mid', 'e_mid', 'a_old'])
    expect(await module.tasks({ limit: 0 })).toEqual([])
  })
})

// Keep module options referenced for compile-time verification in tests.
const _moduleOptionsTypeCheck: TripoModuleOptions | undefined = undefined
void _moduleOptionsTypeCheck
