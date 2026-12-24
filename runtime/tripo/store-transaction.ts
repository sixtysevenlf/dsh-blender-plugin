// Per-localRef serialized short transactions for persisted Tripo task records.
// Mutators are synchronous pure decisions over the latest committed record; the
// store owns file I/O and delivers commit notifications only after queue release.
import { invalidRequest, TripoModuleError } from './errors.js'
import { validateLocalRef } from './store-record.js'
import type { TripoTaskRecord } from './store-record.js'

export type TripoTaskTransactionChange = (
  latest: TripoTaskRecord | null,
) => TripoTaskRecord | null | undefined

export interface TripoTaskCommit {
  localRef: string
  record: TripoTaskRecord
}

export type TripoTaskCommitListener = (commit: TripoTaskCommit) => void

function reentrantTransactionError(localRef: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_invalid_request',
    message: 'Task record transaction mutator must not re-enter the same localRef transaction',
    retryable: false,
    details: { field: 'record', localRef, reason: 'reentrant_transaction' },
  })
}

export class TaskRecordTransactionCoordinator {
  private readonly tails = new Map<string, Promise<void>>()
  private readonly activeMutations = new Set<string>()
  private readonly listeners = new Set<TripoTaskCommitListener>()
  private readonly readRecord: (localRef: string) => Promise<TripoTaskRecord | null>
  private readonly writeRecord: (record: TripoTaskRecord) => Promise<TripoTaskRecord>

  constructor(
    readRecord: (localRef: string) => Promise<TripoTaskRecord | null>,
    writeRecord: (record: TripoTaskRecord) => Promise<TripoTaskRecord>,
  ) {
    this.readRecord = readRecord
    this.writeRecord = writeRecord
  }

  subscribe(listener: TripoTaskCommitListener): () => void {
    if (typeof listener !== 'function') {
      throw invalidRequest('listener', 'commit listener must be a function')
    }
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  pendingKeys(): string[] {
    return [...this.tails.keys()].sort()
  }

  async transact(
    localRef: string,
    change: TripoTaskTransactionChange,
  ): Promise<TripoTaskRecord | null> {
    const safe = validateLocalRef(localRef)
    if (typeof change !== 'function') {
      throw invalidRequest('change', 'transaction change must be a function')
    }
    if (this.activeMutations.has(safe)) throw reentrantTransactionError(safe)
    const previous = this.tails.get(safe) ?? Promise.resolve()
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(() => gate)
    this.tails.set(safe, tail)
    let committed: TripoTaskRecord | null = null
    let wrote = false
    try {
      await previous
      if (this.activeMutations.has(safe)) throw reentrantTransactionError(safe)
      const latest = await this.readRecord(safe)
      let next: TripoTaskRecord | null | undefined
      this.activeMutations.add(safe)
      try {
        next = change(latest)
        if (
          next !== null &&
          next !== undefined &&
          typeof (next as unknown as PromiseLike<unknown>).then === 'function'
        ) {
          throw invalidRequest('change', 'transaction change must be synchronous')
        }
      } finally {
        this.activeMutations.delete(safe)
      }
      if (next === null || next === undefined) {
        committed = latest
      } else {
        if (next.localRef !== safe) {
          throw invalidRequest('localRef', 'transaction change must keep the same localRef')
        }
        committed = await this.writeRecord(next)
        wrote = true
      }
    } finally {
      release()
      if (this.tails.get(safe) === tail) this.tails.delete(safe)
    }
    if (wrote && committed) this.notify({ localRef: safe, record: committed })
    return committed
  }

  private notify(commit: TripoTaskCommit): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(commit)
      } catch {
        // Observer failures never undo or break an already committed transaction.
      }
    }
  }
}
