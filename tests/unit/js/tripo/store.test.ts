import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TRIPO_TASK_SCHEMA_VERSION,
  TripoTaskStore,
  createTripoTaskStore,
  normalizeTripoTaskRecord,
  serializeTripoTaskRecord,
} from '../../../../runtime/tripo/store.js'
import type { TripoTaskRecord, TripoTaskStoreIssue } from '../../../../runtime/tripo/store.js'
import { TripoModuleError } from '../../../../runtime/tripo/errors.js'
import type { TripoLocalStatus } from '../../../../runtime/tripo/types.js'
import { taskRecordToView } from '../../../../runtime/tripo/tasks-views.js'

const SHA_A = 'a'.repeat(64)
const SHA_B = '0123456789abcdef'.repeat(4)
const API_KEY = 'tsk_live_secret_store_test_123456'
const SIGNATURE_SECRET = 'signed-query-secret-value'
const LOCAL_REF = 'trp_abc123'
const TASK_ID = '123e4567-e89b-42d3-a456-426614174000'

let root: string
let home: string
let workspace: string

function makeRecord(overrides: Partial<TripoTaskRecord> = {}): TripoTaskRecord {
  return {
    schemaVersion: 1,
    localRef: LOCAL_REF,
    remoteTaskId: TASK_ID,
    capability: 'text_to_model',
    model: 'v3.5-20261108',
    requestSummary: {
      inputs: [{ field: 'prompt', kind: 'text', summary: 'text(12 chars)' }],
      params: { texture: false },
    },
    externalTaskIdLabel: 'external-label',
    createdAt: '2026-12-23T00:00:00.000Z',
    updatedAt: '2026-12-23T00:01:00.000Z',
    pollWindowStartedAt: 1700000000000,
    pollPausedReason: 'active_timeout',
    remoteStatus: 'running',
    rawRemoteStatus: 'running',
    progress: 42.5,
    creditsConsumed: 30,
    costAmount: '0.30',
    currency: 'USD',
    outcomeKind: 'files',
    inlineData: { printable: true },
    outputDir: path.join(workspace, 'out'),
    stagingDir: path.join(workspace, '.tripo-staging', LOCAL_REF),
    finalDir: path.join(workspace, 'tripo-abc12345'),
    localStatus: 'stored',
    publication: {
      state: 'stored',
      targetDir: path.join(workspace, 'tripo-abc12345'),
      expected: [
        { role: 'model', relativePath: 'model.glb', bytes: 123, sha256: SHA_A },
        { role: 'rendered_image', relativePath: 'rendered.png', bytes: 456, sha256: SHA_B },
      ],
    },
    error: {
      code: 'tripo_upstream_unavailable',
      message: 'temporary upstream failure',
      retryable: true,
      requestId: 'req_123',
      upstreamCode: 1008,
      details: { progress: 10 },
    },
    ...overrides,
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
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-store-'))
  home = path.join(root, 'profile-home')
  workspace = path.join(root, 'workspace')
  fs.mkdirSync(home)
  fs.mkdirSync(workspace)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('Tripo task store whitelist roundtrip and atomic persistence', () => {
  it('atomically writes and reads the full task-record whitelist under state/tripo/tasks', async () => {
    const store = createTripoTaskStore(home)
    expect(store).toBeInstanceOf(TripoTaskStore)
    const record = makeRecord()
    const written = await store.write(record)
    const expected = normalizeTripoTaskRecord(record)
    expect(written).toEqual(expected)
    expect(await store.read(LOCAL_REF)).toEqual(expected)

    const file = path.join(home, 'state', 'tripo', 'tasks', `${LOCAL_REF}.json`)
    expect(fs.existsSync(file)).toBe(true)
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
    expect(parsed.schemaVersion).toBe(TRIPO_TASK_SCHEMA_VERSION)
    expect(parsed.localRef).toBe(LOCAL_REF)
    expect(parsed.remoteTaskId).toBe(TASK_ID)
    expect(parsed.externalTaskIdLabel).toBe('external-label')
    expect(parsed.capability).toBe('text_to_model')
    expect(parsed.model).toBe('v3.5-20261108')
    expect(parsed.requestSummary).toEqual(record.requestSummary)
    expect(parsed.pollWindowStartedAt).toBe(1700000000000)
    expect(parsed.pollPausedReason).toBe('active_timeout')
    expect(parsed.remoteStatus).toBe('running')
    expect(parsed.rawRemoteStatus).toBe('running')
    expect(parsed.progress).toBe(42.5)
    expect(parsed.creditsConsumed).toBe(30)
    expect(parsed.costAmount).toBe('0.30')
    expect(parsed.currency).toBe('USD')
    expect(parsed.outcomeKind).toBe('files')
    expect(parsed.inlineData).toEqual({ printable: true })
    expect(parsed.outputDir).toBe(record.outputDir)
    expect(parsed.stagingDir).toBe(record.stagingDir)
    expect(parsed.finalDir).toBe(record.finalDir)
    expect(parsed.publication).toEqual(record.publication)
    expect(parsed.error).toEqual(record.error)
    expect(parsed.localStatus).toBe('stored')

    // Only the one record file exists under the profile home; no temp leftovers.
    expect(listFilesRecursive(home)).toEqual([file])
    expect(fs.readdirSync(path.dirname(file)).filter((name) => name.includes('.tmp'))).toEqual([])

    // Atomic replacement preserves one file and updates content.
    await store.write(makeRecord({ progress: 99, localStatus: 'pending_download' }))
    const updated = await store.read(LOCAL_REF)
    expect(updated?.progress).toBe(99)
    expect(updated?.localStatus).toBe('pending_download')
    expect(listFilesRecursive(home)).toEqual([file])
  })

  it('roundtrips publication states and submission_uncertain/stored/completed_inline/download_failed statuses', async () => {
    const store = createTripoTaskStore(home)
    const statuses: Array<TripoTaskRecord['localStatus']> = [
      'submission_uncertain',
      'stored',
      'completed_inline',
      'download_failed',
    ]
    for (const [index, status] of statuses.entries()) {
      const localRef = `trp_status_${index}`
      const publication =
        status === 'stored'
          ? {
              state: 'stored' as const,
              targetDir: path.join(workspace, 'target'),
              expected: [{ role: 'model', relativePath: 'model.glb', bytes: 10, sha256: SHA_A }],
            }
          : status === 'download_failed'
            ? {
                state: 'publishing' as const,
                targetDir: path.join(workspace, 'target'),
                expected: [{ role: 'model', relativePath: 'model.glb', bytes: 10, sha256: SHA_A }],
              }
            : null
      const record = makeRecord({
        localRef,
        localStatus: status,
        publication,
        submissionUncertain: status === 'submission_uncertain',
        remoteStatus: status === 'submission_uncertain' ? null : 'success',
        remoteTaskId: status === 'submission_uncertain' ? undefined : TASK_ID,
      })
      const written = await store.write(record)
      const loaded = await store.read(localRef)
      expect(written.localStatus).toBe(status)
      expect(loaded).toEqual(written)
      expect(loaded?.publication).toEqual(publication)
      if (status === 'submission_uncertain') {
        expect(loaded?.submissionUncertain).toBe(true)
      }
    }
    const scan = await store.list()
    expect(scan.errors).toEqual([])
    expect(scan.records).toHaveLength(statuses.length)
  })

  it('sanitizes/drops forbidden fields, secrets and signed URL signatures from stored JSON', async () => {
    const store = createTripoTaskStore(home)
    const record = {
      ...makeRecord({
        requestSummary: {
          inputs: [{ field: 'prompt', kind: 'text', summary: 'text(4 chars)' }],
          apiKey: API_KEY,
          authorization: 'Bearer should-not-persist',
          url: `https://storage.example/file?X-Amz-Signature=${SIGNATURE_SECRET}`,
          note: `key=${API_KEY}`,
        },
        error: {
          code: 'tripo_auth_invalid',
          message: `Authorization: Bearer raw-bearer-secret ${API_KEY}`,
          retryable: false,
          details: {
            echo: API_KEY,
            headers: { Authorization: 'Bearer nested' },
            signature: `https://x.example/a?X-Amz-Signature=${SIGNATURE_SECRET}`,
          },
        },
      }),
      apiKey: API_KEY,
      authorization: `Bearer ${API_KEY}`,
      signedUrl: `https://storage.example/file?X-Amz-Signature=${SIGNATURE_SECRET}`,
      prompt: 'raw user prompt must not persist',
    } as unknown as TripoTaskRecord
    await store.write(record)
    const file = path.join(home, 'state', 'tripo', 'tasks', `${LOCAL_REF}.json`)
    const raw = fs.readFileSync(file, 'utf8')
    expect(raw).not.toContain(API_KEY)
    expect(raw).not.toContain(SIGNATURE_SECRET)
    expect(raw).not.toContain('should-not-persist')
    expect(raw).not.toContain('raw-bearer-secret')
    expect(raw).not.toContain('raw user prompt must not persist')
    expect(raw).not.toContain('"apiKey"')
    expect(raw).not.toContain('"authorization"')
    expect(raw).not.toContain('"signedUrl"')
    const parsed = JSON.parse(raw) as Record<string, unknown>
    expect(parsed.apiKey).toBeUndefined()
    expect(parsed.authorization).toBeUndefined()
    expect(parsed.signedUrl).toBeUndefined()
    expect(parsed.prompt).toBeUndefined()
    const loaded = await store.read(LOCAL_REF)
    expect(loaded).toBeTruthy()
    expect(JSON.stringify(loaded)).not.toContain(API_KEY)
    expect(JSON.stringify(loaded)).not.toContain(SIGNATURE_SECRET)
  })

  it('rejects bad publication and bad record shapes with named fields without writing files', async () => {
    const store = createTripoTaskStore(home)
    const basePublication = {
      state: 'publishing' as const,
      targetDir: path.join(workspace, 'target'),
      expected: [{ role: 'model', relativePath: 'model.glb', bytes: 10, sha256: SHA_A }],
    }
    const badPublications: Array<[unknown, string]> = [
      [{ ...basePublication, state: 'unknown' }, 'publication.state'],
      [{ ...basePublication, targetDir: '' }, 'publication.targetDir'],
      [{ ...basePublication, expected: [] }, 'publication.expected'],
      [
        {
          ...basePublication,
          expected: [{ role: '', relativePath: 'a', bytes: 1, sha256: SHA_A }],
        },
        'publication.expected[0].role',
      ],
      [
        {
          ...basePublication,
          expected: [{ role: 'model', relativePath: '../escape', bytes: 1, sha256: SHA_A }],
        },
        'publication.expected[0].relativePath',
      ],
      [
        {
          ...basePublication,
          expected: [{ role: 'model', relativePath: '/abs/path', bytes: 1, sha256: SHA_A }],
        },
        'publication.expected[0].relativePath',
      ],
      [
        {
          ...basePublication,
          expected: [{ role: 'model', relativePath: 'C:\\abs\\path', bytes: 1, sha256: SHA_A }],
        },
        'publication.expected[0].relativePath',
      ],
      [
        {
          ...basePublication,
          expected: [{ role: 'model', relativePath: 'a/../b', bytes: 1, sha256: SHA_A }],
        },
        'publication.expected[0].relativePath',
      ],
      [
        {
          ...basePublication,
          expected: [{ role: 'model', relativePath: 'model.glb', bytes: 0, sha256: SHA_A }],
        },
        'publication.expected[0].bytes',
      ],
      [
        {
          ...basePublication,
          expected: [{ role: 'model', relativePath: 'model.glb', bytes: -1, sha256: SHA_A }],
        },
        'publication.expected[0].bytes',
      ],
      [
        {
          ...basePublication,
          expected: [{ role: 'model', relativePath: 'model.glb', bytes: 1.5, sha256: SHA_A }],
        },
        'publication.expected[0].bytes',
      ],
      [
        {
          ...basePublication,
          expected: [{ role: 'model', relativePath: 'model.glb', bytes: '10', sha256: SHA_A }],
        },
        'publication.expected[0].bytes',
      ],
      [
        {
          ...basePublication,
          expected: [
            { role: 'model', relativePath: 'model.glb', bytes: 10, sha256: 'a'.repeat(63) },
          ],
        },
        'publication.expected[0].sha256',
      ],
      [
        {
          ...basePublication,
          expected: [
            { role: 'model', relativePath: 'model.glb', bytes: 10, sha256: 'A'.repeat(64) },
          ],
        },
        'publication.expected[0].sha256',
      ],
      [
        {
          ...basePublication,
          expected: [
            { role: 'model', relativePath: 'model.glb', bytes: 10, sha256: 'z'.repeat(64) },
          ],
        },
        'publication.expected[0].sha256',
      ],
    ]
    for (const [publication, field] of badPublications) {
      const record = makeRecord({
        localRef: 'trp_bad_pub',
        publication: publication as TripoTaskRecord['publication'],
      })
      const error = await rejectError(store.write(record))
      expect(error.code).toBe('tripo_invalid_request')
      expect(error.details).toMatchObject({ field })
    }
    const badRecords: Array<[Partial<TripoTaskRecord> & Record<string, unknown>, string]> = [
      [{ localRef: '../escape' }, 'localRef'],
      [{ localRef: 'a/b' }, 'localRef'],
      [{ capability: 'not_real' as TripoTaskRecord['capability'] }, 'capability'],
      [{ outputDir: '' }, 'outputDir'],
      [{ stagingDir: '' }, 'stagingDir'],
      [{ finalDir: '' }, 'finalDir'],
      [{ localStatus: 'bogus' as unknown as TripoLocalStatus }, 'localStatus'],
      [{ pollWindowStartedAt: -1 as unknown as number }, 'pollWindowStartedAt'],
      [{ pollPausedReason: 'bogus' as TripoTaskRecord['pollPausedReason'] }, 'pollPausedReason'],
      [{ outcomeKind: 'bogus' as TripoTaskRecord['outcomeKind'] }, 'outcomeKind'],
      [{ schemaVersion: 2 as unknown as 1 }, 'schemaVersion'],
    ]
    for (const [overrides, field] of badRecords) {
      const error = await rejectError(store.write(makeRecord(overrides)))
      expect(error.code).toBe('tripo_invalid_request')
      expect(error.details).toMatchObject({ field })
    }
    expect(listFilesRecursive(home)).toEqual([])
    expect(fs.existsSync(store.tasksDir)).toBe(false)
  })

  it('serializes exactly the whitelist keys and never stores model copies in the profile home', async () => {
    const store = createTripoTaskStore(home)
    const modelFile = path.join(workspace, 'model.glb')
    fs.writeFileSync(modelFile, 'model-bytes-must-not-be-copied')
    const record = makeRecord({
      requestSummary: {
        inputs: [{ field: 'input', kind: 'file', summary: 'file(glb, 30 bytes)' }],
      },
    })
    await store.write(record)
    const recordFile = path.join(home, 'state', 'tripo', 'tasks', `${LOCAL_REF}.json`)
    const keys = Object.keys(JSON.parse(fs.readFileSync(recordFile, 'utf8')) as object).sort()
    expect(keys).toEqual(
      [
        'capability',
        'costAmount',
        'createdAt',
        'creditsConsumed',
        'currency',
        'error',
        'externalTaskIdLabel',
        'finalDir',
        'inlineData',
        'localRef',
        'localStatus',
        'model',
        'outcomeKind',
        'outputDir',
        'publication',
        'pollPausedReason',
        'pollWindowStartedAt',
        'progress',
        'rawRemoteStatus',
        'remoteStatus',
        'remoteTaskId',
        'requestSummary',
        'schemaVersion',
        'stagingDir',
        'updatedAt',
      ].sort(),
    )
    expect(fs.readFileSync(modelFile, 'utf8')).toBe('model-bytes-must-not-be-copied')
    expect(listFilesRecursive(home)).toEqual([recordFile])
    const serialized = serializeTripoTaskRecord(record)
    expect(serialized).not.toContain('model-bytes-must-not-be-copied')
  })
})

describe('Tripo task store corruption isolation and missing entries', () => {
  it('reports a corrupt file without damaging other records or overwriting the corrupt file', async () => {
    const store = createTripoTaskStore(home)
    await store.write(makeRecord({ localRef: 'trp_valid_a', finalDir: path.join(workspace, 'a') }))
    await store.write(makeRecord({ localRef: 'trp_valid_b', finalDir: path.join(workspace, 'b') }))
    const tasksDir = store.tasksDir
    const corruptJson = path.join(tasksDir, 'trp_corrupt_json.json')
    const badShape = path.join(tasksDir, 'trp_bad_shape.json')
    const wrongRef = path.join(tasksDir, 'trp_wrong_ref.json')
    const extraField = path.join(tasksDir, 'trp_extra_field.json')
    const invalidName = path.join(tasksDir, 'bad name.json')
    const corruptBytes = '{"localRef":"trp_corrupt_json",'
    fs.writeFileSync(corruptJson, corruptBytes)
    fs.writeFileSync(badShape, JSON.stringify({ schemaVersion: 1, localRef: 'trp_bad_shape' }))
    fs.writeFileSync(
      wrongRef,
      JSON.stringify({ ...makeRecord({ localRef: 'trp_valid_a' }), localRef: 'trp_someone_else' }),
    )
    fs.writeFileSync(
      extraField,
      JSON.stringify({ ...makeRecord({ localRef: 'trp_extra_field' }), unknown: 'x' }),
    )
    fs.writeFileSync(invalidName, JSON.stringify(makeRecord({ localRef: 'trp_extra_field' })))
    fs.writeFileSync(path.join(tasksDir, '.trp_temp.tmp'), 'partial')
    fs.writeFileSync(path.join(tasksDir, 'notes.txt'), 'not a record')

    const scan = await store.list()
    expect(scan.records.map((record) => record.localRef).sort()).toEqual([
      'trp_valid_a',
      'trp_valid_b',
    ])
    const errorFiles = scan.errors.map((issue: TripoTaskStoreIssue) => issue.file).sort()
    expect(errorFiles).toEqual(
      [
        'bad name.json',
        'trp_bad_shape.json',
        'trp_corrupt_json.json',
        'trp_extra_field.json',
        'trp_wrong_ref.json',
      ].sort(),
    )
    for (const issue of scan.errors) {
      expect(issue.error).toBeInstanceOf(TripoModuleError)
      expect(issue.error.code).toBe('tripo_invalid_request')
    }
    // Corrupt files are left byte-for-byte untouched and valid records still load.
    expect(fs.readFileSync(corruptJson, 'utf8')).toBe(corruptBytes)
    expect((await store.read('trp_valid_a'))?.localRef).toBe('trp_valid_a')
    expect((await store.read('trp_valid_b'))?.localRef).toBe('trp_valid_b')
    const readError = await rejectError(store.read('trp_corrupt_json'))
    expect(readError.code).toBe('tripo_invalid_request')
    expect(fs.readFileSync(corruptJson, 'utf8')).toBe(corruptBytes)
    // Missing entries are null; missing directory lists empty without creating it.
    expect(await store.read('trp_missing')).toBeNull()
    expect(fs.existsSync(path.join(home, 'state'))).toBe(true)
  })

  it('handles a missing task directory as empty without creating unrelated roots', async () => {
    const store = createTripoTaskStore(home)
    expect(await store.list()).toEqual({ records: [], errors: [] })
    expect(await store.read('trp_missing')).toBeNull()
    expect(await store.remove('trp_missing')).toBe(false)
    expect(listFilesRecursive(home)).toEqual([])
  })
})

describe('Tripo task store internal observation metadata', () => {
  it('roundtrips optional observation counters, accepts legacy records, and hides them from public views', async () => {
    const store = createTripoTaskStore(home)
    const legacy = makeRecord({ localRef: 'trp_legacy_obs' })
    delete legacy.observationIssued
    delete legacy.observationAccepted
    const writtenLegacy = await store.write(legacy)
    expect(writtenLegacy.observationIssued).toBeUndefined()
    expect(writtenLegacy.observationAccepted).toBeUndefined()
    const loadedLegacy = await store.read('trp_legacy_obs')
    expect(loadedLegacy?.observationIssued).toBeUndefined()
    expect(loadedLegacy?.observationAccepted).toBeUndefined()
    const legacyView = taskRecordToView(loadedLegacy!)
    expect(JSON.stringify(legacyView)).not.toContain('observation')

    const withMetadata = makeRecord({
      localRef: 'trp_obs_meta',
      observationIssued: 7,
      observationAccepted: 4,
    })
    const written = await store.write(withMetadata)
    expect(written.observationIssued).toBe(7)
    expect(written.observationAccepted).toBe(4)
    const loaded = await store.read('trp_obs_meta')
    expect(loaded?.observationIssued).toBe(7)
    expect(loaded?.observationAccepted).toBe(4)
    const view = taskRecordToView(loaded!)
    expect(Object.keys(view)).not.toContain('observationIssued')
    expect(Object.keys(view)).not.toContain('observationAccepted')
    expect(JSON.stringify(view)).not.toContain('observationIssued')
    expect(JSON.stringify(view)).not.toContain('observationAccepted')
  })

  it('rejects malformed observation counters by field', async () => {
    const store = createTripoTaskStore(home)
    for (const [field, value] of [
      ['observationIssued', -1],
      ['observationIssued', 1.5],
      ['observationAccepted', Number.NaN],
      ['observationAccepted', '2'],
    ] as Array<[string, unknown]>) {
      const record = makeRecord({ localRef: 'trp_bad_obs' }) as unknown as Record<string, unknown>
      record[field] = value
      const error = await rejectError(store.write(record as unknown as TripoTaskRecord))
      expect(error.code).toBe('tripo_invalid_request')
      expect(error.details).toMatchObject({ field })
    }
  })
})
