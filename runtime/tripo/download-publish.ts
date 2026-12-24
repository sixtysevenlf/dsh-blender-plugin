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
  verifyExpectedFiles,
  chooseUniqueTargetDir,
  downloadFailure,
  storedRecordFailure,
  markDownloadFailed,
  commitRecordEvent,
} from './download-artifacts.js'
import type { TripoRecoveryOptions } from './download-artifacts.js'
import { hasStoredDelivery } from './record-transitions.js'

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
  let publishing: TripoTaskRecord
  try {
    const created = await commitRecordEvent(store, record.localRef, {
      type: 'publication-publishing',
      targetDir,
      expected,
      now: nowFn(),
    })
    if (!created.changed || !created.record) {
      if (created.record && hasStoredDelivery(created.record)) return created.record
      throw downloadFailure('Unable to persist the publication transaction record', {
        reason: 'publication_record',
        publicationTarget: targetDir,
      })
    }
    publishing = created.record
  } catch {
    throw downloadFailure('Unable to persist the publication transaction record', {
      reason: 'publication_record',
      publicationTarget: targetDir,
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
        const previousTarget = targetDir
        targetDir = chooseUniqueTargetDir(targetDir)
        try {
          const retarget = await commitRecordEvent(store, record.localRef, {
            type: 'publication-retarget',
            fromTargetDir: previousTarget,
            targetDir,
            expected,
            now: nowFn(),
          })
          if (!retarget.changed || !retarget.record) {
            if (retarget.record && hasStoredDelivery(retarget.record)) return retarget.record
            throw downloadFailure('Unable to persist a replacement publication target', {
              reason: 'publication_record',
              publicationTarget: previousTarget,
            })
          }
          publishing = retarget.record
        } catch {
          throw downloadFailure('Unable to persist a replacement publication target', {
            reason: 'publication_record',
            publicationTarget: previousTarget,
          })
        }
        continue
      }
      throw downloadFailure('Tripo staging could not be renamed into the target directory', {
        reason: 'rename',
        publicationTarget: targetDir,
      })
    }
  }
  if (!renamed) {
    throw downloadFailure('Tripo staging could not be renamed into the target directory', {
      reason: 'rename',
      publicationTarget: targetDir,
    })
  }
  try {
    const stored = await commitRecordEvent(store, record.localRef, {
      type: 'publication-stored',
      targetDir,
      now: nowFn(),
    })
    if (!stored.changed) {
      if (stored.record && hasStoredDelivery(stored.record)) return stored.record
      throw storedRecordFailure(record.localRef)
    }
    if (!stored.record) throw storedRecordFailure(record.localRef)
    return stored.record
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
  _publication: TripoTaskPublication,
  targetDir: string,
  nowFn: () => number,
): Promise<RecoveryOutcome> {
  try {
    const stored = await commitRecordEvent(store, record.localRef, {
      type: 'publication-stored',
      targetDir,
      now: nowFn(),
    })
    if (!stored.changed) {
      if (stored.record && hasStoredDelivery(stored.record)) {
        return { kind: 'stored', targetDir: stored.record.publication?.targetDir ?? targetDir }
      }
      throw storedRecordFailure(record.localRef)
    }
    return { kind: 'stored', targetDir }
  } catch (error) {
    if (
      error instanceof TripoModuleError &&
      isRecord(error.details) &&
      error.details.stage === 'record-stored'
    ) {
      throw error
    }
    throw storedRecordFailure(record.localRef)
  }
}

export async function recoverOccupiedTargetPublication(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  _publication: TripoTaskPublication,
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
      { fromPublicationTarget: targetDir },
    )
    return { kind: 'failed' }
  }
  const newTarget = chooseUniqueTargetDir(targetDir)
  try {
    const retarget = await commitRecordEvent(store, record.localRef, {
      type: 'publication-retarget',
      fromTargetDir: targetDir,
      targetDir: newTarget,
      expected,
      now: nowFn(),
    })
    if (!retarget.changed || !retarget.record) {
      if (retarget.record && hasStoredDelivery(retarget.record)) {
        return { kind: 'stored', targetDir: retarget.record.publication?.targetDir ?? newTarget }
      }
      throw downloadFailure('Unable to persist the replacement publication target', {
        reason: 'publication_record',
      })
    }
  } catch (error) {
    if (
      error instanceof TripoModuleError &&
      isRecord(error.details) &&
      error.details.reason === 'publication_record'
    ) {
      throw error
    }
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
  try {
    const stored = await commitRecordEvent(store, record.localRef, {
      type: 'publication-stored',
      targetDir: newTarget,
      now: nowFn(),
    })
    if (!stored.changed) {
      if (stored.record && hasStoredDelivery(stored.record)) {
        return { kind: 'stored', targetDir: stored.record.publication?.targetDir ?? newTarget }
      }
      throw storedRecordFailure(record.localRef)
    }
  } catch (error) {
    if (
      error instanceof TripoModuleError &&
      isRecord(error.details) &&
      error.details.stage === 'record-stored'
    ) {
      throw error
    }
    throw storedRecordFailure(record.localRef)
  }
  return { kind: 'stored', targetDir: newTarget }
}

export async function recoverMissingTargetPublication(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  _publication: TripoTaskPublication,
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
      { fromPublicationTarget: targetDir },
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
      { fromPublicationTarget: targetDir },
    )
    return { kind: 'failed' }
  }
  try {
    const stored = await commitRecordEvent(store, record.localRef, {
      type: 'publication-stored',
      targetDir,
      now: nowFn(),
    })
    if (!stored.changed) {
      if (stored.record && hasStoredDelivery(stored.record)) {
        return { kind: 'stored', targetDir }
      }
      throw storedRecordFailure(record.localRef)
    }
  } catch (error) {
    if (
      error instanceof TripoModuleError &&
      isRecord(error.details) &&
      error.details.stage === 'record-stored'
    ) {
      throw error
    }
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
