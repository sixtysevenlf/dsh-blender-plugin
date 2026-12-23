import fs from 'node:fs'
import { TripoModuleError } from './errors.js'
import type {
  TripoTaskPublication,
  TripoTaskPublicationExpected,
  TripoTaskRecord,
  TripoTaskStore,
} from './store.js'
import {
  isRecord,
  isoTime,
  verifyExpectedFiles,
  chooseUniqueTargetDir,
  downloadFailure,
  storedRecordFailure,
  storedRecord,
  markDownloadFailed,
} from './download-artifacts.js'
import type { TripoRecoveryOptions } from './download-artifacts.js'

export function publishingRecord(
  record: TripoTaskRecord,
  targetDir: string,
  expected: TripoTaskPublicationExpected[],
  now: number,
): TripoTaskRecord {
  return {
    ...record,
    publication: { state: 'publishing', targetDir, expected },
    localStatus: 'pending_download',
    updatedAt: isoTime(now),
  }
}

export async function publishStaging(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  stagingDir: string,
  baseTargetDir: string,
  expected: TripoTaskPublicationExpected[],
  nowFn: () => number,
): Promise<TripoTaskRecord> {
  let targetDir = baseTargetDir
  if (fs.existsSync(targetDir)) {
    // Never overwrite an externally occupied target directory.
    targetDir = chooseUniqueTargetDir(targetDir)
  }
  let publishing = publishingRecord(record, targetDir, expected, nowFn())
  try {
    publishing = await store.write(publishing)
  } catch {
    throw downloadFailure('Unable to persist the publication transaction record', {
      reason: 'publication_record',
    })
  }
  let renamed = false
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      fs.renameSync(stagingDir, targetDir)
      renamed = true
      break
    } catch {
      if (fs.existsSync(targetDir)) {
        // External/race occupant appeared: preserve it and pick a new unique target.
        targetDir = chooseUniqueTargetDir(targetDir)
        const nextPublishing = publishingRecord(publishing, targetDir, expected, nowFn())
        try {
          publishing = await store.write(nextPublishing)
        } catch {
          throw downloadFailure('Unable to persist a replacement publication target', {
            reason: 'publication_record',
          })
        }
        continue
      }
      throw downloadFailure('Tripo staging could not be renamed into the target directory', {
        reason: 'rename',
      })
    }
  }
  if (!renamed) {
    throw downloadFailure('Tripo staging could not be renamed into the target directory', {
      reason: 'rename',
    })
  }
  const stored = storedRecord(publishing, publishing.publication!, nowFn())
  try {
    return await store.write(stored)
  } catch {
    throw storedRecordFailure(record.localRef)
  }
}

export interface RecoveryOutcome {
  kind: 'stored' | 'failed' | 'redownload'
  targetDir?: string
}

export async function storeUnchangedPublication(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  publication: TripoTaskPublication,
  targetDir: string,
  nowFn: () => number,
): Promise<RecoveryOutcome> {
  const stored = storedRecord(record, publication, nowFn())
  try {
    await store.write(stored)
  } catch {
    throw storedRecordFailure(record.localRef)
  }
  return { kind: 'stored', targetDir }
}

export async function recoverOccupiedTargetPublication(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  publication: TripoTaskPublication,
  stagingDir: string,
  expected: TripoTaskPublicationExpected[],
  targetDir: string,
  nowFn: () => number,
): Promise<RecoveryOutcome> {
  // Foreign/mismatched target: preserve it. Only our complete staging can be published to a new target.
  if (!verifyExpectedFiles(stagingDir, expected)) {
    await markDownloadFailed(
      store,
      record,
      'Tripo publication target is occupied and staging is no longer complete',
      'target_occupied_staging_invalid',
      nowFn(),
    )
    return { kind: 'failed' }
  }
  const newTarget = chooseUniqueTargetDir(targetDir)
  let publishing = publishingRecord(record, newTarget, expected, nowFn())
  try {
    publishing = await store.write(publishing)
  } catch {
    throw downloadFailure('Unable to persist the replacement publication target', {
      reason: 'publication_record',
    })
  }
  try {
    fs.renameSync(stagingDir, newTarget)
  } catch {
    throw downloadFailure('Tripo staging could not be renamed into the replacement target', {
      reason: 'rename',
    })
  }
  const stored = storedRecord(publishing, publishing.publication!, nowFn())
  try {
    await store.write(stored)
  } catch {
    throw storedRecordFailure(record.localRef)
  }
  return { kind: 'stored', targetDir: newTarget }
}

export async function recoverMissingTargetPublication(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  publication: TripoTaskPublication,
  stagingDir: string,
  expected: TripoTaskPublicationExpected[],
  targetDir: string,
  nowFn: () => number,
): Promise<RecoveryOutcome> {
  // targetDir is missing: retry publication from complete staging without network.
  if (!verifyExpectedFiles(stagingDir, expected)) {
    await markDownloadFailed(
      store,
      record,
      'Tripo staging is missing or corrupt and must be downloaded again',
      'staging_corrupt',
      nowFn(),
    )
    return { kind: 'failed' }
  }
  try {
    fs.renameSync(stagingDir, targetDir)
  } catch {
    await markDownloadFailed(
      store,
      record,
      'Tripo staging could not be renamed into the missing target directory',
      'rename',
      nowFn(),
    )
    return { kind: 'failed' }
  }
  const stored = storedRecord(record, publication, nowFn())
  try {
    await store.write(stored)
  } catch {
    throw storedRecordFailure(record.localRef)
  }
  return { kind: 'stored', targetDir }
}

export async function recoverRecordPublication(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  nowFn: () => number,
): Promise<RecoveryOutcome> {
  const publication = record.publication
  if (!publication || publication.state !== 'publishing') {
    if (publication?.state === 'stored' && record.localStatus === 'stored') {
      return { kind: 'stored' }
    }
    return { kind: 'redownload' }
  }
  const expected = publication.expected
  const targetDir = publication.targetDir
  const stagingDir = record.stagingDir
  if (fs.existsSync(targetDir)) {
    if (verifyExpectedFiles(targetDir, expected)) {
      return storeUnchangedPublication(store, record, publication, targetDir, nowFn)
    }
    return recoverOccupiedTargetPublication(
      store,
      record,
      publication,
      stagingDir,
      expected,
      targetDir,
      nowFn,
    )
  }
  return recoverMissingTargetPublication(
    store,
    record,
    publication,
    stagingDir,
    expected,
    targetDir,
    nowFn,
  )
}

/** Startup recovery for publishing records; never downloads or deletes foreign dirs. */
export async function recoverTripoPublications(
  store: TripoTaskStore,
  options: TripoRecoveryOptions = {},
): Promise<void> {
  const nowFn = options.now ?? Date.now
  let records: TripoTaskRecord[]
  try {
    records = (await store.list()).records
  } catch {
    return
  }
  for (const record of records) {
    if (record.publication?.state !== 'publishing') continue
    try {
      await recoverRecordPublication(store, record, nowFn)
    } catch (error) {
      // Stored-record write failures stay publishing for a later recovery pass.
      if (
        error instanceof TripoModuleError &&
        isRecord(error.details) &&
        error.details.stage === 'record-stored'
      ) {
        continue
      }
    }
  }
}
