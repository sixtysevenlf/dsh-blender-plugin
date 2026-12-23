import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createTripoTaskStore,
  normalizeTripoTaskRecord,
  taskRecordErrorData,
} from '../../../../runtime/tripo/store.js'
import { TripoModuleError } from '../../../../runtime/tripo/errors.js'
import type { TripoTaskRecord, TripoTaskStoreIssue } from '../../../../runtime/tripo/store.js'

const LOCAL_REF = 'trp_abc123'

let home: string
let workspace: string

function baseRecord(): TripoTaskRecord {
  return {
    schemaVersion: 1,
    localRef: LOCAL_REF,
    capability: 'text_to_model',
    model: 'v3.5-20261108',
    outputDir: path.join(workspace, 'out'),
    stagingDir: path.join(workspace, '.tripo-staging', LOCAL_REF),
    finalDir: path.join(workspace, 'tripo-abc12345'),
    localStatus: 'stored',
  } as unknown as TripoTaskRecord
}

function expectField(overrides: Record<string, unknown>, field: string): void {
  let error: unknown
  try {
    normalizeTripoTaskRecord({ ...baseRecord(), ...overrides })
  } catch (caught) {
    error = caught
  }
  expect(error).toBeInstanceOf(TripoModuleError)
  expect((error as TripoModuleError).code).toBe('tripo_invalid_request')
  expect((error as TripoModuleError).details).toMatchObject({ field })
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
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-store-regression-'))
  workspace = path.join(home, 'workspace')
  fs.mkdirSync(workspace)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

describe('Tripo task store defensive validation and persistence failures', () => {
  it('rejects non-JSON, non-finite and malformed nested record shapes by field', () => {
    expectField({ inlineData: Infinity }, 'inlineData')
    expectField({ requestSummary: { nested: () => undefined } }, 'requestSummary')
    expectField(
      {
        publication: {
          state: 'publishing',
          targetDir: path.join(workspace, 'target'),
          expected: [null],
        },
      },
      'publication.expected[0]',
    )
    expectField({ publication: 'not-an-object' }, 'publication')
    expectField({ error: { code: '   ', message: 'bad', retryable: false } }, 'error.code')
    expectField(
      { error: { code: 'tripo_invalid_request', message: 42, retryable: false } },
      'error.message',
    )
    expectField(
      { error: { code: 'tripo_invalid_request', message: 'bad', retryable: 'yes' } },
      'error.retryable',
    )
    expectField(
      {
        error: {
          code: 'tripo_invalid_request',
          message: 'bad',
          retryable: false,
          requestId: 42,
        },
      },
      'error.requestId',
    )
    expectField(
      {
        error: {
          code: 'tripo_invalid_request',
          message: 'bad',
          retryable: false,
          upstreamCode: {},
        },
      },
      'error.upstreamCode',
    )
    expectField(
      {
        error: {
          code: 'tripo_invalid_request',
          message: 'bad',
          retryable: false,
          upstreamCode: Number.NaN,
        },
      },
      'error.upstreamCode',
    )
  })

  it('rejects malformed identity, polling, cost and outcome fields by field', () => {
    expectField({ remoteTaskId: '' }, 'remoteTaskId')
    expectField({ externalTaskIdLabel: 42 }, 'externalTaskIdLabel')
    expectField({ createdAt: 42 }, 'createdAt')
    expectField({ updatedAt: 42 }, 'updatedAt')
    expectField({ remoteStatus: 'bogus' }, 'remoteStatus')
    expectField({ rawRemoteStatus: 42 }, 'rawRemoteStatus')
    expectField({ progress: Number.NaN }, 'progress')
    expectField({ creditsConsumed: Number.POSITIVE_INFINITY }, 'creditsConsumed')
    expectField({ costAmount: 3 }, 'costAmount')
    expectField({ currency: 3 }, 'currency')
    expectField({ submissionUncertain: 'yes' }, 'submissionUncertain')
  })

  it('rejects empty profile homes, corrupt read/list failures and non-ENOENT remove errors', async () => {
    expect(() => createTripoTaskStore('   ')).toThrowError(TripoModuleError)
    try {
      createTripoTaskStore('')
    } catch (error) {
      expect((error as TripoModuleError).details).toMatchObject({ field: 'profileHome' })
    }

    const store = createTripoTaskStore(home)
    await store.write(baseRecord())
    const recordFile = path.join(home, 'state', 'tripo', 'tasks', `${LOCAL_REF}.json`)

    const readSpy = vi.spyOn(fs, 'readFileSync').mockImplementation(() => {
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
    })
    const readError = await rejectError(store.read(LOCAL_REF))
    expect(readError.message).toContain('unreadable file')
    readSpy.mockRestore()

    const listSpy = vi.spyOn(fs, 'readdirSync').mockImplementation(() => {
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
    })
    const listError = await rejectError(store.list())
    expect(listError.message).toBe('Unable to read task store')
    listSpy.mockRestore()

    const removeSpy = vi.spyOn(fs, 'unlinkSync').mockImplementation(() => {
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
    })
    const removeError = await rejectError(store.remove(LOCAL_REF))
    expect(removeError.message).toBe('Unable to remove task record')
    removeSpy.mockRestore()
    expect(fs.existsSync(recordFile)).toBe(true)

    const issue: TripoTaskStoreIssue = {
      file: path.basename(recordFile),
      localRef: LOCAL_REF,
      error: new TripoModuleError({ code: 'tripo_invalid_request', message: 'corrupt' }),
    }
    expect(taskRecordErrorData(issue)).toMatchObject({
      code: 'tripo_invalid_request',
      message: 'corrupt',
      retryable: false,
    })
  })

  it('cleans temporary files and maps write failures to a record persistence error', async () => {
    const store = createTripoTaskStore(home)
    const writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    const writeError = await rejectError(store.write(baseRecord()))
    expect(writeError).toMatchObject({
      code: 'tripo_invalid_request',
      message: 'Unable to persist task record',
      retryable: false,
      details: { field: 'record', localRef: LOCAL_REF },
    })
    writeSpy.mockRestore()

    const sentinel = new TripoModuleError({
      code: 'tripo_invalid_request',
      message: 'rename rejected',
    })
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw sentinel
    })
    await expect(store.write(baseRecord())).rejects.toBe(sentinel)
    renameSpy.mockRestore()

    const leftover = fs
      .readdirSync(store.tasksDir)
      .filter((name) => name.endsWith('.tmp') || name.startsWith('.'))
    expect(leftover).toEqual([])
    expect(fs.readdirSync(store.tasksDir).filter((name) => name.endsWith('.json'))).toEqual([])
  })
})
