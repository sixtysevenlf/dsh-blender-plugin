import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTripoTaskStore } from '../../../../runtime/tripo/store.js'
import type { TripoTaskRecord } from '../../../../runtime/tripo/store.js'
import { TripoModuleError } from '../../../../runtime/tripo/errors.js'

const LOCAL_REF = 'trp_tx_abc123'
const OTHER_REF = 'trp_tx_other456'
const SHA_A = 'a'.repeat(64)

let home: string
let workspace: string

function makeRecord(overrides: Partial<TripoTaskRecord> = {}): TripoTaskRecord {
  return {
    schemaVersion: 1,
    localRef: LOCAL_REF,
    remoteTaskId: '123e4567-e89b-42d3-a456-426614174000',
    capability: 'text_to_model',
    model: 'v3.5-20261108',
    createdAt: '2026-12-23T00:00:00.000Z',
    updatedAt: '2026-12-23T00:01:00.000Z',
    pollWindowStartedAt: 1700000000000,
    remoteStatus: 'running',
    progress: 5,
    creditsConsumed: 10,
    outputDir: path.join(workspace, 'out'),
    stagingDir: path.join(workspace, '.tripo-staging', overrides.localRef ?? LOCAL_REF),
    finalDir: path.join(workspace, `tripo-${(overrides.localRef ?? LOCAL_REF).slice(0, 8)}`),
    localStatus: null,
    publication: null,
    ...overrides,
  }
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-store-transaction-'))
  workspace = path.join(home, 'workspace')
  fs.mkdirSync(workspace)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

describe('Tripo task store transactions', () => {
  it('serializes same-key transactions against the latest committed record and preserves fields', async () => {
    const store = createTripoTaskStore(home)
    await store.write(makeRecord())

    const increments = Array.from({ length: 5 }, () =>
      store.transact(LOCAL_REF, (latest) => ({
        ...latest!,
        progress: (latest!.progress ?? 0) + 1,
      })),
    )
    await Promise.all(increments)
    expect((await store.read(LOCAL_REF))?.progress).toBe(10)

    const first = store.transact(LOCAL_REF, (latest) => ({
      ...latest!,
      progress: 50,
    }))
    const secondBaseline: { record: TripoTaskRecord | null } = { record: null }
    const second = store.transact(LOCAL_REF, (latest) => {
      secondBaseline.record = latest
      return {
        ...latest!,
        localStatus: 'stored',
        publication: {
          state: 'stored',
          targetDir: path.join(workspace, 'tripo-target'),
          expected: [{ role: 'model', relativePath: 'model.glb', bytes: 1, sha256: SHA_A }],
        },
      }
    })
    await Promise.all([first, second])
    expect(secondBaseline.record?.progress).toBe(50)
    const final = await store.read(LOCAL_REF)
    expect(final?.progress).toBe(50)
    expect(final?.localStatus).toBe('stored')
    expect(final?.publication?.state).toBe('stored')
  })

  it('does not serialize different keys behind a blocked read on another key', async () => {
    const store = createTripoTaskStore(home)
    await store.write(makeRecord())
    await store.write(makeRecord({ localRef: OTHER_REF, capability: 'rig_model' }))

    let releaseBlockedRead!: () => void
    const blockedRead = new Promise<void>((resolve) => {
      releaseBlockedRead = resolve
    })
    const originalRead = store.read.bind(store)
    const readSpy = vi.spyOn(store, 'read').mockImplementation(async (ref: string) => {
      if (ref === LOCAL_REF) await blockedRead
      return originalRead(ref)
    })

    const blocked = store.transact(LOCAL_REF, (latest) => ({
      ...latest!,
      progress: 77,
    }))
    let blockedSettled = false
    void blocked.then(() => {
      blockedSettled = true
    })
    await Promise.resolve()
    expect(blockedSettled).toBe(false)

    const other = await Promise.race([
      store.transact(OTHER_REF, (latest) => ({ ...latest!, progress: 88 })),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('other key transaction blocked')), 200),
      ),
    ])
    expect(other?.progress).toBe(88)
    expect(blockedSettled).toBe(false)
    readSpy.mockRestore()
    releaseBlockedRead()
    const blockedResult = await blocked
    expect(blockedResult?.progress).toBe(77)
  })

  it('rejects mutator and persistence failures without changing disk and releases the queue', async () => {
    const store = createTripoTaskStore(home)
    await store.write(makeRecord())
    const sentinel = new Error('mutator exploded')
    await expect(
      store.transact(LOCAL_REF, () => {
        throw sentinel
      }),
    ).rejects.toBe(sentinel)
    expect((await store.read(LOCAL_REF))?.progress).toBe(5)

    const writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    const writeError = await store
      .transact(LOCAL_REF, (latest) => ({
        ...latest!,
        progress: 99,
      }))
      .catch((error: unknown) => error)
    expect(writeError).toBeInstanceOf(TripoModuleError)
    expect((writeError as TripoModuleError).message).toBe('Unable to persist task record')
    expect(writeSpy).toHaveBeenCalledTimes(1)
    writeSpy.mockRestore()
    expect((await store.read(LOCAL_REF))?.progress).toBe(5)
    const leftover = fs
      .readdirSync(store.tasksDir)
      .filter((name) => name.endsWith('.tmp') || name.startsWith('.'))
    expect(leftover).toEqual([])

    const next = await store.transact(LOCAL_REF, (latest) => ({ ...latest!, progress: 33 }))
    expect(next?.progress).toBe(33)
    expect((await store.read(LOCAL_REF))?.progress).toBe(33)
  })

  it('rejects same-key reentrant transactions synchronously and asynchronous mutators', async () => {
    const store = createTripoTaskStore(home)
    await store.write(makeRecord())
    let inner: Promise<unknown> | undefined
    const outer = await store.transact(LOCAL_REF, (latest) => {
      inner = store.transact(LOCAL_REF, (innerLatest) => innerLatest)
      return { ...latest!, progress: 12 }
    })
    expect(outer?.progress).toBe(12)
    const innerError = await inner!.catch((error: unknown) => error)
    expect(innerError).toBeInstanceOf(TripoModuleError)
    expect((innerError as TripoModuleError).details).toMatchObject({
      field: 'record',
      localRef: LOCAL_REF,
      reason: 'reentrant_transaction',
    })
    expect((await store.read(LOCAL_REF))?.progress).toBe(12)

    const asyncError = await store
      .transact(LOCAL_REF, (async (latest: TripoTaskRecord | null) => latest) as never)
      .catch((error: unknown) => error)
    expect(asyncError).toBeInstanceOf(TripoModuleError)
    expect((asyncError as TripoModuleError).details).toMatchObject({
      field: 'change',
    })
  })

  it('notifies subscribers only after commit and queue release, isolates listener errors, and unsubscribes', async () => {
    const store = createTripoTaskStore(home)
    await store.write(makeRecord())
    const events: Array<{ localRef: string; progress?: number; seenOnDisk?: number }> = []
    const unsubscribeThrower = store.subscribe(() => {
      throw new Error('observer failure')
    })
    let followUp: Promise<TripoTaskRecord | null> | undefined
    const unsubscribe = store.subscribe((commit) => {
      events.push({
        localRef: commit.localRef,
        progress: commit.record.progress,
      })
      if (!followUp) {
        followUp = store.transact(LOCAL_REF, (latest) => ({ ...latest!, creditsConsumed: 55 }))
      }
    })
    const committed = await store.transact(LOCAL_REF, (latest) => ({
      ...latest!,
      progress: 42,
    }))
    expect(committed?.progress).toBe(42)
    expect(events).toEqual([{ localRef: LOCAL_REF, progress: 42 }])
    const followed = await followUp!
    expect(followed?.creditsConsumed).toBe(55)
    expect(events.map((event) => event.progress)).toEqual([42, 42])

    await store.transact(LOCAL_REF, () => null)
    expect(events).toHaveLength(2)

    unsubscribeThrower()
    unsubscribe()
    await store.transact(LOCAL_REF, (latest) => ({ ...latest!, progress: 43 }))
    expect(events).toHaveLength(2)

    expect(store.pendingTransactionKeys()).toEqual([])
  })

  it('drains per-key queue entries after success and failure', async () => {
    const store = createTripoTaskStore(home)
    await store.write(makeRecord())
    await store.write(makeRecord({ localRef: OTHER_REF, capability: 'rig_model' }))
    expect(store.pendingTransactionKeys()).toEqual([])
    await store.transact(LOCAL_REF, (latest) => ({ ...latest!, progress: 1 }))
    expect(store.pendingTransactionKeys()).toEqual([])
    await store
      .transact(LOCAL_REF, () => {
        throw new Error('fail')
      })
      .catch(() => undefined)
    expect(store.pendingTransactionKeys()).toEqual([])
    const concurrent = Promise.all([
      store.transact(LOCAL_REF, (latest) => ({ ...latest!, progress: 2 })),
      store.transact(OTHER_REF, (latest) => ({ ...latest!, progress: 3 })),
    ])
    await concurrent
    expect(store.pendingTransactionKeys()).toEqual([])
  })
})

const TASK_WRITE_EXCEPTIONS = new Set<string>()

function scanTaskWriteViolations(source: string, file: string): string[] {
  if (file === 'store.ts' || file === 'store-transaction.ts') return []
  const violations: string[] = []
  const lines = source.split(/\r?\n/)
  const patterns = [/\.write\s*\(/g, /\[\s*['"]write['"]\s*\]\s*\(/g]
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    for (const pattern of patterns) {
      pattern.lastIndex = 0
      if (pattern.test(line)) violations.push(`${file}:${index + 1}: ${line.trim()}`)
    }
  }
  return violations
}

function walkTsFiles(root: string): string[] {
  const files: string[] = []
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const absolute = path.join(root, entry.name)
    if (entry.isDirectory()) files.push(...walkTsFiles(absolute))
    else if (entry.name.endsWith('.ts')) files.push(absolute)
  }
  return files
}

describe('Tripo production task write guard', () => {
  it('requires every production task writer outside the store to use transact with zero exceptions', () => {
    expect([...TASK_WRITE_EXCEPTIONS]).toEqual([])
    const root = path.resolve(process.cwd(), 'runtime/tripo')
    const violations: string[] = []
    for (const absolute of walkTsFiles(root)) {
      const relative = path.relative(root, absolute).split(path.sep).join('/')
      const source = fs.readFileSync(absolute, 'utf8')
      violations.push(...scanTaskWriteViolations(source, relative))
    }
    expect(violations).toEqual([])
    expect(scanTaskWriteViolations('await store.write(record)\n', 'fixture-writer.ts')).toEqual([
      'fixture-writer.ts:1: await store.write(record)',
    ])
    expect(
      scanTaskWriteViolations("await (store as any)['write'](next)\n", 'fixture-writer.ts'),
    ).toEqual(["fixture-writer.ts:1: await (store as any)['write'](next)"])
  })
})
