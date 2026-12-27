import path from 'node:path'
import { invalidRequest } from './errors.js'
import type { TripoTaskRecord, TripoTaskStore } from './store.js'
import { isoTime, taskNotFoundError } from './tasks-support.js'
import type { TripoLocalStatus, TripoPollPausedReason, TripoTaskView } from './types.js'

export function taskRecordToView(record: TripoTaskRecord): TripoTaskView {
  const submissionUncertain =
    record.submissionUncertain === true || record.localStatus === 'submission_uncertain'
  const localStatus: TripoLocalStatus | null =
    record.localStatus === 'submission_uncertain'
      ? null
      : (record.localStatus as TripoLocalStatus | null)
  const view: TripoTaskView = {
    ref: record.localRef,
    localRef: record.localRef,
    capability: record.capability,
    submissionUncertain,
    remoteStatus: record.remoteStatus ?? null,
    localStatus,
    createdAt: record.createdAt ?? isoTime(0),
    updatedAt: record.updatedAt ?? record.createdAt ?? isoTime(0),
  }
  if (record.remoteTaskId !== undefined) view.remoteTaskId = record.remoteTaskId
  if (record.model !== undefined) view.model = record.model
  if (record.externalTaskIdLabel !== undefined) {
    view.externalTaskIdLabel = record.externalTaskIdLabel
  }
  if (record.rawRemoteStatus !== undefined) view.rawRemoteStatus = record.rawRemoteStatus
  if (record.progress !== undefined) view.progress = record.progress
  if (record.pollPausedReason !== undefined) {
    view.pollPausedReason = record.pollPausedReason as TripoPollPausedReason
  }
  if (record.creditsConsumed !== undefined) view.creditsConsumed = record.creditsConsumed
  if (record.costAmount !== undefined) view.costAmount = record.costAmount
  if (record.currency !== undefined) view.currency = record.currency
  if (record.error !== undefined) view.error = record.error
  const resultAvailable = record.remoteStatus === 'success'
  const artifacts =
    resultAvailable && record.publication?.state === 'stored'
      ? record.publication.expected.map((expected) => ({
          role: expected.role,
          path: path.resolve(record.publication!.targetDir, expected.relativePath),
          bytes: expected.bytes,
          sha256: expected.sha256,
        }))
      : undefined
  const inlineData = resultAvailable ? record.inlineData : undefined
  const hasResult = resultAvailable && (inlineData !== undefined || artifacts !== undefined)
  if (hasResult) {
    view.result = {
      outcomeKind: record.outcomeKind ?? (artifacts ? 'files' : 'data'),
      ...(artifacts && artifacts.length > 0 ? { artifacts } : {}),
      ...(inlineData !== undefined ? { data: inlineData } : {}),
    }
  }
  return view
}

function taskUpdatedAtMs(record: TripoTaskRecord): number {
  const raw = record.updatedAt ?? record.createdAt
  if (typeof raw !== 'string') return 0
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? ms : 0
}

export async function listTaskViews(store: TripoTaskStore): Promise<TripoTaskView[]> {
  const scan = await store.list()
  return scan.records
    .map((record, index) => ({ record, index }))
    .sort((left, right) => {
      const byTime = taskUpdatedAtMs(right.record) - taskUpdatedAtMs(left.record)
      return byTime !== 0 ? byTime : left.index - right.index
    })
    .map(({ record }) => taskRecordToView(record))
}

export async function findTaskRecordByRef(
  store: TripoTaskStore,
  ref: string,
): Promise<TripoTaskRecord | null> {
  if (typeof ref !== 'string' || ref.trim().length === 0) {
    throw invalidRequest('ref', 'ref must be a non-empty string')
  }
  const direct = await store.read(ref)
  if (direct) return direct
  const scan = await store.list()
  const matches = scan.records.filter((record) => record.remoteTaskId === ref)
  if (matches.length === 0) return null
  if (matches.length > 1) {
    throw invalidRequest('ref', 'ref matches multiple local task records', {
      count: matches.length,
    })
  }
  return matches[0]
}

export async function getTaskViewByRef(store: TripoTaskStore, ref: string): Promise<TripoTaskView> {
  const record = await findTaskRecordByRef(store, ref)
  if (!record) throw taskNotFoundError(ref)
  return taskRecordToView(record)
}
