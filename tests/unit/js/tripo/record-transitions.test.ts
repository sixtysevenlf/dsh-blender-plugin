import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  hasStoredDelivery,
  observationAcceptedOf,
  observationIssuedOf,
  reduceTaskRecord,
  reserveObservationTicket,
} from '../../../../runtime/tripo/record-transitions.js'
import type { TripoRecordEvent } from '../../../../runtime/tripo/record-transitions.js'
import type { TripoTaskRecord } from '../../../../runtime/tripo/store.js'
import { taskRecordToView } from '../../../../runtime/tripo/tasks-views.js'

const LOCAL_REF = 'trp_transition_abc'
const REMOTE_ID = '123e4567-e89b-42d3-a456-426614174000'
const SHA_A = 'a'.repeat(64)
const SHA_B = 'b'.repeat(64)
const WORKSPACE = path.join('C:', 'workspace', 'tripo')

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    for (const key of Object.keys(obj)) deepFreeze(obj[key])
    Object.freeze(value)
  }
  return value
}

function makeRecord(overrides: Partial<TripoTaskRecord> = {}): TripoTaskRecord {
  return {
    schemaVersion: 1,
    localRef: LOCAL_REF,
    remoteTaskId: REMOTE_ID,
    capability: 'text_to_model',
    model: 'v3.5-20261108',
    requestSummary: {
      inputs: [{ field: 'prompt', kind: 'text', summary: 'text(12 chars)' }],
      params: { texture: false },
    },
    externalTaskIdLabel: `text_to_model:${REMOTE_ID}`,
    createdAt: '2026-12-23T00:00:00.000Z',
    updatedAt: '2026-12-23T00:01:00.000Z',
    pollWindowStartedAt: 1700000000000,
    remoteStatus: 'running',
    progress: 25,
    creditsConsumed: 10,
    costAmount: '0.10',
    currency: 'USD',
    outcomeKind: 'files',
    inlineData: { note: 'inline' },
    outputDir: path.join(WORKSPACE, 'out'),
    stagingDir: path.join(WORKSPACE, '.tripo-staging', LOCAL_REF),
    finalDir: path.join(WORKSPACE, 'tripo-transiti'),
    localStatus: null,
    publication: null,
    submissionUncertain: false,
    ...overrides,
  }
}

function frozen(record: TripoTaskRecord): TripoTaskRecord {
  return deepFreeze(structuredClone(record)) as TripoTaskRecord
}

const TARGET_DIR = path.join(WORKSPACE, 'tripo-target')

function storedRecord(overrides: Partial<TripoTaskRecord> = {}): TripoTaskRecord {
  return makeRecord({
    remoteStatus: 'success',
    progress: 100,
    localStatus: 'stored',
    publication: {
      state: 'stored',
      targetDir: TARGET_DIR,
      expected: [
        { role: 'model', relativePath: 'model.glb', bytes: 10, sha256: SHA_A },
        { role: 'rendered_image', relativePath: 'rendered.png', bytes: 20, sha256: SHA_B },
      ],
    },
    ...overrides,
  })
}

describe('Tripo task record observation tickets', () => {
  it('reserves monotonic tickets from missing metadata without mutating the input', () => {
    const latest = frozen(makeRecord())
    const first = reserveObservationTicket(latest)
    expect(first.seq).toBe(1)
    expect(first.record).not.toBe(latest)
    expect(first.record.observationIssued).toBe(1)
    expect(first.record.observationAccepted).toBeUndefined()
    expect(observationIssuedOf(latest)).toBe(0)
    expect(observationAcceptedOf(latest)).toBe(0)
    expect(latest.observationIssued).toBeUndefined()

    const withAccepted = frozen(makeRecord({ observationIssued: 2, observationAccepted: 5 }))
    const second = reserveObservationTicket(withAccepted)
    expect(second.seq).toBe(6)
    expect(second.record.observationAccepted).toBe(5)
    expect(second.record.observationIssued).toBe(6)
  })

  it('rejects stale/duplicate tickets without touching fields or local errors', () => {
    const latest = frozen(
      makeRecord({
        observationIssued: 4,
        observationAccepted: 3,
        remoteStatus: 'running',
        progress: 40,
        error: {
          code: 'tripo_download_failed',
          message: 'local failure',
          retryable: true,
        },
      }),
    )
    const stale = reduceTaskRecord(latest, {
      type: 'remote-observation',
      seq: 3,
      remoteStatus: 'success',
      progress: 100,
      creditsConsumed: 99,
      now: 1000,
    })
    expect(stale.changed).toBe(false)
    expect(stale.accepted).toBe(false)
    expect(stale.record).toBe(latest)
    expect(stale.record.error?.code).toBe('tripo_download_failed')
    expect(stale.record.localStatus).toBeNull()

    const accepted = reduceTaskRecord(latest, {
      type: 'remote-observation',
      seq: 4,
      remoteStatus: 'running',
      progress: 55,
      creditsConsumed: 12,
      now: 2000,
    })
    expect(accepted.changed).toBe(true)
    expect(accepted.accepted).toBe(true)
    expect(accepted.record.observationAccepted).toBe(4)
    expect(accepted.record.progress).toBe(55)
    expect(accepted.record.creditsConsumed).toBe(12)
    expect(accepted.record.error?.code).toBe('tripo_download_failed')

    const duplicate = reduceTaskRecord(accepted.record, {
      type: 'remote-observation',
      seq: 4,
      remoteStatus: 'success',
      progress: 100,
      now: 3000,
    })
    expect(duplicate.changed).toBe(false)
    expect(duplicate.record.remoteStatus).toBe('running')
  })

  it('allows sequence holes and accepts a later strictly newer ticket', () => {
    const latest = frozen(makeRecord({ observationAccepted: 2, observationIssued: 5 }))
    for (const seq of [1, 2]) {
      const rejected = reduceTaskRecord(latest, {
        type: 'remote-observation',
        seq,
        remoteStatus: 'success',
        now: 100,
      })
      expect(rejected.changed).toBe(false)
    }
    const accepted = reduceTaskRecord(latest, {
      type: 'remote-observation',
      seq: 6,
      remoteStatus: 'success',
      now: 100,
    })
    expect(accepted.changed).toBe(true)
    expect(accepted.record.observationAccepted).toBe(6)
    expect(accepted.record.remoteStatus).toBe('success')
  })
})

describe('Tripo task record remote field ownership and monotonicity', () => {
  it('keeps local/identity fields intact while merging accepted remote fields', () => {
    const latest = frozen(
      makeRecord({
        localStatus: 'pending_download',
        pollPausedReason: 'active_timeout',
        publication: {
          state: 'publishing',
          targetDir: TARGET_DIR,
          expected: [{ role: 'model', relativePath: 'model.glb', bytes: 10, sha256: SHA_A }],
        },
        outcomeKind: 'files-and-data',
        inlineData: { printable: true },
      }),
    )
    const result = reduceTaskRecord(latest, {
      type: 'remote-observation',
      seq: 1,
      remoteStatus: 'running',
      progress: 60,
      creditsConsumed: 20,
      costAmount: '0.20',
      currency: 'USD',
      now: 5000,
    })
    expect(result.record).not.toBe(latest)
    expect(result.record.remoteStatus).toBe('running')
    expect(result.record.progress).toBe(60)
    expect(result.record.creditsConsumed).toBe(20)
    expect(result.record.publication).toEqual(latest.publication)
    expect(result.record.publication?.expected).toEqual(latest.publication?.expected)
    expect(result.record.inlineData).toEqual(latest.inlineData)
    expect(result.record.outcomeKind).toBe(latest.outcomeKind)
    expect(result.record.outputDir).toBe(latest.outputDir)
    expect(result.record.stagingDir).toBe(latest.stagingDir)
    expect(result.record.finalDir).toBe(latest.finalDir)
    expect(result.record.publication?.targetDir).toBe(TARGET_DIR)
    expect(result.record.remoteTaskId).toBe(latest.remoteTaskId)
    expect(result.record.externalTaskIdLabel).toBe(latest.externalTaskIdLabel)
    expect(result.record.createdAt).toBe(latest.createdAt)
    expect(result.record.localStatus).toBe('pending_download')
    expect(result.record.pollPausedReason).toBe('active_timeout')
    expect(result.record.submissionUncertain).toBe(false)
  })

  it('keeps an accepted terminal remote status sticky and progress non-regressing', () => {
    const accepted = reduceTaskRecord(frozen(makeRecord({ observationAccepted: 2 })), {
      type: 'remote-observation',
      seq: 3,
      remoteStatus: 'success',
      progress: 90,
      creditsConsumed: 30,
      costAmount: '0.30',
      currency: 'USD',
      now: 1000,
    })
    expect(accepted.record.remoteStatus).toBe('success')
    expect(accepted.record.progress).toBe(90)

    const staleState = reduceTaskRecord(accepted.record, {
      type: 'remote-observation',
      seq: 4,
      remoteStatus: 'running',
      progress: 10,
      creditsConsumed: 1,
      costAmount: '0.01',
      now: 2000,
    })
    expect(staleState.record.remoteStatus).toBe('success')
    expect(staleState.record.progress).toBe(90)
    expect(staleState.record.creditsConsumed).toBe(30)
    expect(staleState.record.costAmount).toBe('0.30')
    expect(staleState.record.observationAccepted).toBe(4)

    const failed = reduceTaskRecord(accepted.record, {
      type: 'remote-observation',
      seq: 4,
      remoteStatus: 'failed',
      progress: 20,
      error: { code: 'tripo_upstream_unavailable', message: 'boom', retryable: true },
      now: 2000,
    })
    expect(failed.record.remoteStatus).toBe('success')
    expect(failed.record.progress).toBe(90)
    expect(failed.record.error).toBeUndefined()
  })

  it('advances nonterminal progress only forward and records raw status normalization', () => {
    const start = frozen(makeRecord({ observationAccepted: 0, progress: 10 }))
    const back = reduceTaskRecord(start, {
      type: 'remote-observation',
      seq: 1,
      remoteStatus: 'running',
      progress: 5,
      now: 1000,
    })
    expect(back.record.progress).toBe(10)
    const forward = reduceTaskRecord(back.record, {
      type: 'remote-observation',
      seq: 2,
      remoteStatus: 'running',
      rawStatus: 'RUNNING',
      progress: 30,
      now: 2000,
    })
    expect(forward.record.progress).toBe(30)
    expect(forward.record.rawRemoteStatus).toBe('RUNNING')
    const failed = reduceTaskRecord(forward.record, {
      type: 'remote-observation',
      seq: 3,
      remoteStatus: 'failed',
      rawStatus: 'expired',
      error: { code: 'tripo_output_expired', message: 'expired', retryable: false },
      now: 3000,
    })
    expect(failed.record.remoteStatus).toBe('failed')
    expect(failed.record.rawRemoteStatus).toBe('expired')
    expect(failed.record.error?.code).toBe('tripo_output_expired')
  })

  it('rearms download_failed only for explicit refresh on accepted success', () => {
    const failed = frozen(
      makeRecord({
        remoteStatus: 'success',
        localStatus: 'download_failed',
        publication: null,
        error: {
          code: 'tripo_download_failed',
          message: 'network',
          retryable: true,
          details: { reason: 'network' },
        },
      }),
    )
    const automatic = reduceTaskRecord(failed, {
      type: 'remote-observation',
      seq: 1,
      remoteStatus: 'success',
      progress: 100,
      now: 1000,
    })
    expect(automatic.record.localStatus).toBe('download_failed')
    expect(automatic.record.error?.code).toBe('tripo_download_failed')
    expect(automatic.rearmDownloadFailed).toBeUndefined()

    const explicit = reduceTaskRecord(failed, {
      type: 'remote-observation',
      seq: 1,
      remoteStatus: 'success',
      progress: 100,
      explicitRefresh: true,
      now: 1000,
    })
    expect(explicit.record.localStatus).toBe('pending_download')
    expect(explicit.record.error).toBeUndefined()
    expect(explicit.rearmDownloadFailed).toBe(true)
  })
})

describe('Tripo task record local delivery monotonicity', () => {
  it('keeps stored delivery terminal against late observations and local events', () => {
    const latest = frozen(storedRecord({ observationAccepted: 2 }))
    expect(hasStoredDelivery(latest)).toBe(true)
    const remote = reduceTaskRecord(latest, {
      type: 'remote-observation',
      seq: 3,
      remoteStatus: 'failed',
      progress: 10,
      error: { code: 'tripo_upstream_unavailable', message: 'late', retryable: true },
      now: 9000,
    })
    expect(remote.record.localStatus).toBe('stored')
    expect(remote.record.publication).toEqual(latest.publication)
    expect(remote.record.inlineData).toEqual(latest.inlineData)
    expect(remote.record.outcomeKind).toBe(latest.outcomeKind)
    expect(remote.record.remoteStatus).toBe('success')
    expect(remote.record.progress).toBe(100)
    expect(remote.record.error).toBeUndefined()
    const view = taskRecordToView(remote.record)
    expect(view.localStatus).toBe('stored')
    expect(view.result?.artifacts).toHaveLength(2)
    expect(view.result?.artifacts?.[0]?.path).toBe(path.resolve(TARGET_DIR, 'model.glb'))

    const events: TripoRecordEvent[] = [
      { type: 'delivery-pending', outcomeKind: 'files', now: 1 },
      { type: 'inline-data', outcomeKind: 'files', data: { lost: true }, now: 1 },
      { type: 'inline-completed', outcomeKind: 'data', data: { lost: true }, now: 1 },
      { type: 'download-failed', message: 'late failure', reason: 'network', now: 1 },
      { type: 'expired', message: 'late expired', now: 1 },
      { type: 'publication-publishing', targetDir: TARGET_DIR, expected: [], now: 1 },
      {
        type: 'publication-stored',
        targetDir: latest.publication!.targetDir,
        now: 1,
      },
      { type: 'publication-stored', targetDir: path.join(WORKSPACE, 'other'), now: 1 },
    ]
    for (const event of events) {
      const result = reduceTaskRecord(latest, event)
      expect(result.changed, event.type).toBe(false)
      expect(result.record, event.type).toBe(latest)
    }
  })

  it('keeps completed_inline terminal with its inline result intact', () => {
    const latest = frozen(
      makeRecord({
        remoteStatus: 'success',
        progress: 100,
        localStatus: 'completed_inline',
        outcomeKind: 'data',
        inlineData: { riggable: true },
        publication: null,
        observationAccepted: 1,
      }),
    )
    const remote = reduceTaskRecord(latest, {
      type: 'remote-observation',
      seq: 2,
      remoteStatus: 'success',
      progress: 100,
      now: 1000,
    })
    expect(remote.record.localStatus).toBe('completed_inline')
    expect(remote.record.inlineData).toEqual({ riggable: true })
    expect(remote.record.publication).toBeNull()
    const view = taskRecordToView(remote.record)
    expect(view.localStatus).toBe('completed_inline')
    expect(view.result).toEqual({ outcomeKind: 'data', data: { riggable: true } })
    for (const event of [
      { type: 'delivery-pending', now: 1 },
      { type: 'inline-completed', outcomeKind: 'data', data: { other: true }, now: 1 },
      { type: 'download-failed', message: 'late', reason: 'network', now: 1 },
      { type: 'expired', message: 'late', now: 1 },
      { type: 'publication-publishing', targetDir: TARGET_DIR, expected: [], now: 1 },
      { type: 'publication-stored', targetDir: TARGET_DIR, now: 1 },
    ] as TripoRecordEvent[]) {
      const result = reduceTaskRecord(latest, event)
      expect(result.changed, event.type).toBe(false)
      expect(result.record.inlineData).toEqual({ riggable: true })
    }
  })

  it('preserves undelivered delivery transitions, including publishing conditions', () => {
    const fresh = frozen(makeRecord({ localStatus: null, publication: null }))
    const pending = reduceTaskRecord(fresh, {
      type: 'delivery-pending',
      outcomeKind: 'files',
      inlineData: { keep: true },
      now: 1000,
    })
    expect(pending.record.localStatus).toBe('pending_download')
    expect(pending.record.inlineData).toEqual({ keep: true })
    expect(pending.record.publication).toBeNull()

    const inline = reduceTaskRecord(pending.record, {
      type: 'inline-completed',
      outcomeKind: 'data',
      data: { complete: true },
      now: 2000,
    })
    expect(inline.record.localStatus).toBe('completed_inline')
    expect(inline.record.inlineData).toEqual({ complete: true })
    expect(inline.record.publication).toBeNull()

    const failed = reduceTaskRecord(pending.record, {
      type: 'download-failed',
      message: 'Tripo result download failed',
      reason: 'network',
      now: 2000,
    })
    expect(failed.record.localStatus).toBe('download_failed')
    expect(failed.record.error).toMatchObject({
      code: 'tripo_download_failed',
      retryable: true,
      details: { reason: 'network' },
    })
    expect(failed.record.publication).toBeNull()

    const expired = reduceTaskRecord(pending.record, {
      type: 'expired',
      message: 'files expired',
      data: { partial: true },
      now: 2000,
    })
    expect(expired.record.localStatus).toBe('expired')
    expect(expired.record.publication).toBeNull()
    expect(expired.record.inlineData).toEqual({ partial: true })
    expect(expired.record.error).toMatchObject({
      code: 'tripo_output_expired',
      retryable: false,
    })
    expect(reduceTaskRecord(pending.record, { type: 'delivery-pending', now: 1 }).changed).toBe(
      true,
    )

    const publishing = reduceTaskRecord(pending.record, {
      type: 'publication-publishing',
      targetDir: TARGET_DIR,
      expected: [{ role: 'model', relativePath: 'model.glb', bytes: 10, sha256: SHA_A }],
      now: 3000,
    })
    expect(publishing.record.publication).toMatchObject({
      state: 'publishing',
      targetDir: TARGET_DIR,
    })
    expect(publishing.record.localStatus).toBe('pending_download')
    expect(publishing.record.progress).toBe(25)

    const stored = reduceTaskRecord(publishing.record, {
      type: 'publication-stored',
      targetDir: TARGET_DIR,
      now: 4000,
    })
    expect(stored.record.localStatus).toBe('stored')
    expect(stored.record.publication?.state).toBe('stored')
    expect(stored.record.publication?.expected).toHaveLength(1)

    const wrongTarget = reduceTaskRecord(publishing.record, {
      type: 'publication-stored',
      targetDir: path.join(WORKSPACE, 'other-target'),
      now: 4000,
    })
    expect(wrongTarget.changed).toBe(false)
    expect(wrongTarget.record.publication?.state).toBe('publishing')
    const noPublication = reduceTaskRecord(pending.record, {
      type: 'publication-stored',
      targetDir: TARGET_DIR,
      now: 4000,
    })
    expect(noPublication.changed).toBe(false)
  })

  it('keeps expired delivery closed to stale success observations', () => {
    const latest = frozen(
      makeRecord({
        localStatus: 'expired',
        publication: null,
        error: { code: 'tripo_output_expired', message: 'gone', retryable: false },
        observationAccepted: 1,
      }),
    )
    const result = reduceTaskRecord(latest, {
      type: 'remote-observation',
      seq: 2,
      remoteStatus: 'success',
      progress: 100,
      now: 1000,
    })
    expect(result.record.localStatus).toBe('expired')
    expect(result.record.error?.code).toBe('tripo_output_expired')
    expect(result.record.publication).toBeNull()
  })

  it('is deterministic and never mutates frozen inputs', () => {
    const latest = frozen(
      makeRecord({
        localStatus: 'pending_download',
        observationIssued: 1,
      }),
    )
    const event: TripoRecordEvent = {
      type: 'remote-observation',
      seq: 2,
      remoteStatus: 'success',
      progress: 100,
      now: 1000,
    }
    const first = reduceTaskRecord(latest, event)
    const second = reduceTaskRecord(latest, event)
    expect(first).toEqual(second)
    expect(latest.progress).toBe(25)
    expect(latest.observationAccepted).toBeUndefined()
    expect(latest.localStatus).toBe('pending_download')
    const again = reduceTaskRecord(first.record, event)
    expect(again.changed).toBe(false)
    expect(again.record).toBe(first.record)
  })
})
