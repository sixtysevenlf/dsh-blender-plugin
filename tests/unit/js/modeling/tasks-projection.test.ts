import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildProjectionSnapshot,
  classifyProjectionUpdate,
  decodeProjectionCursor,
  encodeProjectionCursor,
  shouldAcceptProjectionUpdate,
  type ProjectionCursor,
  type TaskProjectionScope,
  type TaskProjectionSnapshot,
} from '../../../../src/modeling/tasks/projection.js'
import {
  LedgerPathError,
  isValidLedgerHome,
  resolveLedgerFile as resolveLedgerFileFromPath,
} from '../../../../src/modeling/tasks/ledger-path.js'
import {
  readLedgerEventsReadOnly,
  readTaskProjection,
  resolveLedgerFile,
  type TaskProjectionReadResult,
} from '../../../../src/modeling/tasks/read-api.js'
import type { RevisionProvider } from '../../../../src/modeling/tasks/freshness.js'
import { deriveServiceLedger } from '../../../../src/modeling/tasks/rollup.js'
import {
  createTaskLedgerService,
  type LedgerCaller,
} from '../../../../src/modeling/tasks/service.js'
import { openLedgerStore, type LedgerStore } from '../../../../src/modeling/tasks/store.js'
import type {
  AcceptanceVersion,
  EvidenceRecord,
  ResourceKind,
  ResourceStamp,
  TaskRequirements,
} from '../../../../src/modeling/tasks/types.js'

const PROFILE = 'web'
const ROOT_ID = 'root-session-1'
const RESOURCE_ID = '11111111-1111-4111-8111-111111111111'
const mainCaller: LedgerCaller = { id: 'main-1', role: 'main' }
const subId = 'sub-1'
const subCaller: LedgerCaller = { id: subId, role: 'sub', parentId: 'main-1' }

const roots: string[] = []
const stores: LedgerStore[] = []

function tempHome(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-tasks-projection-'))
  roots.push(dir)
  return dir
}

function openAt(file: string): LedgerStore {
  mkdirSync(path.dirname(file), { recursive: true })
  const store = openLedgerStore(file)
  stores.push(store)
  return store
}

function expectedLedgerFile(home: string, profile: string, rootId: string): string {
  const digest = createHash('sha256')
    .update('dsh-modeling-tasks-v1\0' + profile + '\0' + rootId)
    .digest('hex')
  return path.join(path.resolve(home), 'modeling', 'tasks', 'ledger-' + digest + '.db')
}

function scope(overrides: Partial<TaskProjectionScope> = {}): TaskProjectionScope {
  return { profile: PROFILE, sessionId: ROOT_ID, rootId: ROOT_ID, ...overrides }
}

function acceptance(
  version: number,
  criteria: string[] = ['水密闭合'],
  requirements?: TaskRequirements,
): AcceptanceVersion {
  return {
    version,
    criteria,
    source: version === 1 ? 'user-request' : 'main-decision',
    reason: version === 1 ? '用户交付要求' : '按新条件重验',
    parentVersion: version === 1 ? null : version - 1,
    ...(requirements === undefined ? {} : { requirements }),
  }
}

function evidence(
  id: string,
  ref = 'asset:scene:wheel',
  resources: ResourceStamp[] = [],
): EvidenceRecord {
  return {
    id,
    kind: 'observation',
    ref,
    digest: 'a'.repeat(64),
    resources,
    ruleVersion: 'rules-v1',
    acceptanceVersion: 1,
    coverage: 'complete',
  }
}

interface MutableProvider {
  provider: RevisionProvider
  archive(taskId: string, record: EvidenceRecord): void
  setRule(taskId: string, kind: string, version: string): void
  setResource(resourceId: string, revision: number, kind?: ResourceKind, generation?: number): void
}

function mutableProvider(): MutableProvider {
  const archives = new Map<string, EvidenceRecord>()
  const rules = new Map<string, string>()
  const resources = new Map<string, ResourceStamp>()
  const provider: RevisionProvider = {
    resolveEvidence: (taskId, evidenceId) => archives.get(taskId + '/' + evidenceId),
    currentResource: (resourceId) => resources.get(resourceId),
    currentRuleVersion: (taskId, kind) => rules.get(taskId + '/' + kind),
  }
  return {
    provider,
    archive: (taskId, record) => {
      archives.set(taskId + '/' + record.id, record)
    },
    setRule: (taskId, kind, version) => {
      rules.set(taskId + '/' + kind, version)
    },
    setResource: (resourceId, revision, kind = 'mesh', generation = 1) => {
      resources.set(resourceId, { resourceId, revision, kind, generation })
    },
  }
}

function setupCompletedWheel(home: string, provider: MutableProvider): { file: string } {
  const file = resolveLedgerFile(home, PROFILE, ROOT_ID)
  const store = openAt(file)
  const service = createTaskLedgerService(store, provider.provider)
  service.createTask(mainCaller, {
    taskId: 'wheel',
    parentTaskId: null,
    order: 0,
    title: '建模车轮',
    required: true,
    acceptance: acceptance(1),
  })
  service.assign(mainCaller, { taskId: 'wheel', assignee: { id: subId, role: 'sub' } })
  const record = evidence('ev-1', 'asset:scene:wheel', [
    { resourceId: RESOURCE_ID, revision: 1, kind: 'mesh', generation: 1 },
  ])
  provider.archive('wheel', record)
  provider.setRule('wheel', 'observation', 'rules-v1')
  provider.setResource(RESOURCE_ID, 1)
  service.submitEvidence(subCaller, { taskId: 'wheel', evidence: record })
  service.recordCompletion(mainCaller, {
    taskId: 'wheel',
    acceptanceVersion: 1,
    evidenceIds: ['ev-1'],
  })
  store.close()
  return { file }
}

function expectOk(result: TaskProjectionReadResult): {
  snapshot: TaskProjectionSnapshot
  unchanged: boolean
} {
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error('unexpected projection failure: ' + result.code)
  return { snapshot: result.snapshot, unchanged: result.unchanged }
}

function expectFailure(result: TaskProjectionReadResult, code: string, home?: string): void {
  expect(result.ok).toBe(false)
  if (result.ok) throw new Error('expected failure ' + code)
  expect(result.code).toBe(code)
  expect(result.message.length).toBeGreaterThan(0)
  expect(result.message).not.toContain('.db')
  if (home !== undefined) {
    expect(result.message).not.toContain(home)
    expect(JSON.stringify(result)).not.toContain(home)
  }
}

function expectPathError(
  run: () => unknown,
  code: string,
  forbidden: readonly string[] = [],
): LedgerPathError {
  let caught: unknown
  try {
    run()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(LedgerPathError)
  const error = caught as LedgerPathError
  expect(error.code).toBe(code)
  expect(error.message.length).toBeGreaterThan(0)
  expect(error.message).not.toContain('.db')
  const serialized = JSON.stringify({ name: error.name, code: error.code, message: error.message })
  for (const value of forbidden) {
    if (value.length === 0) continue
    expect(error.message).not.toContain(value)
    expect(serialized).not.toContain(value)
  }
  return error
}

function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...listFiles(full))
    else out.push(full)
  }
  return out
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out)
  else if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) collectStrings(item, out)
  }
  return out
}

afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.close()
    } catch {
      /* 已关闭 */
    }
  }
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe('任务只读投影：权威账本快照', () => {
  it('按 profile/root 哈希路径读取真实账本且只读请求不产生任何磁盘写入', () => {
    const home = tempHome()
    const file = resolveLedgerFile(home, PROFILE, ROOT_ID)
    expect(file).toBe(expectedLedgerFile(home, PROFILE, ROOT_ID))
    expect(resolveLedgerFile(home, 'desktop', ROOT_ID)).not.toBe(file)
    expect(resolveLedgerFile(home, PROFILE, 'root-session-2')).not.toBe(file)

    const store = openAt(file)
    const service = createTaskLedgerService(store)
    service.createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '建模整车',
      required: true,
      acceptance: acceptance(1),
    })
    service.reportProgress(mainCaller, { taskId: 'car', note: '开始建模', percent: 10 })
    const expectedEvents = store.read()
    store.close()

    const bytesBefore = readFileSync(file)
    const hashBefore = createHash('sha256').update(bytesBefore).digest('hex')
    const statBefore = statSync(file)
    const filesBefore = readdirSync(path.dirname(file)).sort()
    expect(filesBefore.some((name) => /-(wal|shm|journal)$/.test(name))).toBe(false)

    const direct = readLedgerEventsReadOnly(file)
    expect(direct.ok).toBe(true)
    if (direct.ok) expect(direct.events).toEqual(expectedEvents)

    const first = expectOk(readTaskProjection({ home, scope: scope() }))
    expect(first.snapshot.tree[0]?.title).toBe('建模整车')
    expect(first.unchanged).toBe(false)

    const second = expectOk(readTaskProjection({ home, scope: scope() }))
    expect(second.snapshot).toEqual(first.snapshot)
    expect(second.unchanged).toBe(false)

    const conditional = expectOk(
      readTaskProjection({ home, scope: scope(), cursor: first.snapshot.cursor }),
    )
    expect(conditional.unchanged).toBe(true)
    expect(conditional.snapshot).toEqual(first.snapshot)

    expect(readFileSync(file).equals(bytesBefore)).toBe(true)
    expect(createHash('sha256').update(readFileSync(file)).digest('hex')).toBe(hashBefore)
    expect(statSync(file).size).toBe(statBefore.size)
    expect(statSync(file).mtimeMs).toBe(statBefore.mtimeMs)
    expect(readdirSync(path.dirname(file)).sort()).toEqual(filesBefore)
  })

  it('快照包含树、验收摘要、状态、阻塞、证据归属、重开事件与单调游标', () => {
    const home = tempHome()
    const provider = mutableProvider()
    const file = resolveLedgerFile(home, PROFILE, ROOT_ID)
    const store = openAt(file)
    const service = createTaskLedgerService(store, provider.provider)
    const requirements: TaskRequirements = {
      goal: '建一辆汽车',
      constraints: '硬表面',
      delivery: '可交付',
      acceptance: '逐部件验收',
      parameters: '比例 1:10',
      budgets: [
        { kind: 'hard', metric: 'tokens', unit: 'k', scope: 'wheel', limit: 20, source: 'user' },
      ],
    }
    service.createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '建模整车',
      required: true,
      acceptance: acceptance(1, ['水密闭合'], requirements),
    })
    service.createTask(mainCaller, {
      taskId: 'shell',
      parentTaskId: 'car',
      order: 0,
      title: '车壳',
      required: true,
      acceptance: acceptance(1, ['外表面完整']),
    })
    service.createTask(mainCaller, {
      taskId: 'wheel',
      parentTaskId: 'car',
      order: 1,
      title: '车轮',
      required: true,
      acceptance: acceptance(1, ['轮毂与轮胎可独立验收']),
    })
    service.createTask(mainCaller, {
      taskId: 'seat',
      parentTaskId: 'car',
      order: 2,
      title: '座椅',
      required: true,
      acceptance: acceptance(1, ['软车座静态可验收']),
    })
    service.reviseAcceptance(mainCaller, {
      taskId: 'car',
      acceptance: acceptance(2, ['水密闭合', '四轮可独立验收'], requirements),
    })
    service.assign(mainCaller, { taskId: 'shell', assignee: { id: subId, role: 'sub' } })
    service.assign(mainCaller, { taskId: 'wheel', assignee: { id: subId, role: 'sub' } })
    service.assign(mainCaller, { taskId: 'seat', assignee: { id: subId, role: 'sub' } })
    service.reportProgress(mainCaller, { taskId: 'car', note: '开始拆件', percent: 10 })
    service.reportBlocked(subCaller, {
      taskId: 'shell',
      reason: '缺少材质权限',
      dependsOn: ['wheel'],
    })
    const record = evidence('ev-1', 'asset:scene:wheel', [
      { resourceId: RESOURCE_ID, revision: 1, kind: 'mesh', generation: 1 },
    ])
    provider.archive('wheel', record)
    provider.setRule('wheel', 'observation', 'rules-v1')
    provider.setResource(RESOURCE_ID, 1)
    service.submitEvidence(subCaller, { taskId: 'wheel', evidence: record })
    service.recordCompletion(mainCaller, {
      taskId: 'wheel',
      acceptanceVersion: 1,
      evidenceIds: ['ev-1'],
    })
    service.reopen(mainCaller, { taskId: 'wheel', reason: '资源已更新需重验' })
    service.reportNeedsRecovery(subCaller, { taskId: 'seat', reason: '内核提示资源需恢复' })

    const events = store.read()
    store.close()
    const { snapshot } = expectOk(
      readTaskProjection({ home, scope: scope(), provider: provider.provider }),
    )
    expect(snapshot.schemaVersion).toBe(1)
    expect(snapshot.scope).toEqual({
      profile: PROFILE,
      sessionId: ROOT_ID,
      rootId: ROOT_ID,
      taskId: null,
    })
    expect(snapshot.roots).toEqual(['car'])
    const root = snapshot.tree[0]!
    expect(root.id).toBe('car')
    expect(root.status).toBe('in_progress')
    expect(root.progress).toMatchObject({
      note: '开始拆件',
      percent: 10,
      actor: { id: 'main-1', role: 'main' },
    })
    expect(root.acceptance).toMatchObject({
      version: 2,
      source: 'main-decision',
      criteria: ['水密闭合', '四轮可独立验收'],
      historyVersions: [1, 2],
    })
    expect(root.acceptance.requirements).toMatchObject({
      goal: '建一辆汽车',
      budgets: [
        { kind: 'hard', metric: 'tokens', unit: 'k', scope: 'wheel', limit: 20, source: 'user' },
      ],
    })
    expect(root.children.map((child) => child.id)).toEqual(['shell', 'wheel', 'seat'])

    const shell = root.children[0]!
    expect(shell.status).toBe('blocked')
    expect(shell.blockers).toMatchObject({
      blocked: true,
      blockedReason: '缺少材质权限',
      dependsOn: ['wheel'],
      needsRecovery: false,
      recoveryReason: null,
    })
    expect(shell.staleReasons).toContain('blocked')

    const wheel = root.children[1]!
    expect(wheel.status).toBe('stale_done')
    expect(wheel.done).toBe(false)
    expect(wheel.staleDone).toBe(true)
    expect(wheel.staleReasons).toContain('reopened')
    expect(wheel.evidence[0]).toMatchObject({
      id: 'ev-1',
      ref: 'asset:scene:wheel',
      fresh: false,
      staleReasons: ['reopened'],
      submittedBy: { id: subId, role: 'sub' },
      acceptanceVersion: 1,
    })
    expect(wheel.completion).toMatchObject({
      acceptanceVersion: 1,
      evidenceIds: ['ev-1'],
      actor: { id: 'main-1', role: 'main' },
    })
    expect(wheel.reopened).toMatchObject({
      reason: '资源已更新需重验',
      actor: { id: 'main-1', role: 'main' },
    })

    const seat = root.children[2]!
    expect(seat.status).toBe('needs_recovery')
    expect(seat.blockers).toMatchObject({
      needsRecovery: true,
      recoveryReason: '内核提示资源需恢复',
    })
    expect(seat.staleReasons).toContain('needs-recovery')

    const reopenEvents = snapshot.events.filter((event) => event.type === 'task/reopened')
    expect(reopenEvents).toHaveLength(1)
    expect(reopenEvents[0]).toMatchObject({ taskId: 'wheel', reason: '资源已更新需重验' })
    expect(snapshot.events.map((event) => event.seq)).toEqual(events.map((event) => event.seq))
    expect(snapshot.cursor.seq).toBe(events[events.length - 1]!.seq)
    expect(snapshot.cursor.revision).toMatch(/^[0-9a-f]{64}$/)
    expect(snapshot.summary).toEqual({
      taskCount: 4,
      doneCount: 0,
      staleDoneCount: 1,
      blockedCount: 1,
      needsRecoveryCount: 1,
      reopenCount: 1,
    })
    expect(encodeProjectionCursor(snapshot.cursor)).toBe(
      'v1.' + snapshot.cursor.seq + '.' + snapshot.cursor.revision,
    )
    expect(decodeProjectionCursor(encodeProjectionCursor(snapshot.cursor))).toEqual(snapshot.cursor)
  })

  it('派生新鲜度变化推进游标且同 revision 重复读取稳定，拒绝超前游标', () => {
    const home = tempHome()
    const provider = mutableProvider()
    const { file } = setupCompletedWheel(home, provider)
    const first = expectOk(
      readTaskProjection({ home, scope: scope(), provider: provider.provider }),
    )
    expect(first.snapshot.tree[0]).toMatchObject({
      id: 'wheel',
      status: 'done',
      done: true,
      staleDone: false,
    })
    expect(first.snapshot.tree[0]!.evidence[0]).toMatchObject({ fresh: true })

    const repeat = expectOk(
      readTaskProjection({ home, scope: scope(), provider: provider.provider }),
    )
    expect(repeat.snapshot).toEqual(first.snapshot)
    expect(repeat.unchanged).toBe(false)
    const sameCursor = expectOk(
      readTaskProjection({
        home,
        scope: scope(),
        provider: provider.provider,
        cursor: first.snapshot.cursor,
      }),
    )
    expect(sameCursor.unchanged).toBe(true)
    expect(sameCursor.snapshot).toEqual(first.snapshot)

    provider.setResource(RESOURCE_ID, 2)
    const stale = expectOk(
      readTaskProjection({ home, scope: scope(), provider: provider.provider }),
    )
    expect(stale.unchanged).toBe(false)
    expect(stale.snapshot.cursor.seq).toBe(first.snapshot.cursor.seq)
    expect(stale.snapshot.cursor.revision).not.toBe(first.snapshot.cursor.revision)
    expect(stale.snapshot.tree[0]).toMatchObject({
      id: 'wheel',
      status: 'stale_done',
      done: false,
      staleDone: true,
    })
    expect(stale.snapshot.tree[0]!.staleReasons).toContain('resource-revision')
    expect(stale.snapshot.tree[0]!.evidence[0]).toMatchObject({
      fresh: false,
      staleReasons: ['resource-revision'],
    })
    expect(classifyProjectionUpdate(first.snapshot, stale.snapshot)).toBe('freshness-changed')
    expect(shouldAcceptProjectionUpdate(first.snapshot, stale.snapshot)).toBe(true)

    provider.setResource(RESOURCE_ID, 1)
    const restored = expectOk(
      readTaskProjection({ home, scope: scope(), provider: provider.provider }),
    )
    expect(restored.snapshot).toEqual(first.snapshot)
    expect(restored.snapshot.cursor).toEqual(first.snapshot.cursor)

    const writer = openAt(file)
    createTaskLedgerService(writer, provider.provider).reopen(mainCaller, {
      taskId: 'wheel',
      reason: '需要补充证据',
    })
    writer.close()
    const appended = expectOk(
      readTaskProjection({ home, scope: scope(), provider: provider.provider }),
    )
    expect(appended.snapshot.cursor.seq).toBe(first.snapshot.cursor.seq + 1)
    expect(appended.snapshot.cursor.revision).not.toBe(first.snapshot.cursor.revision)
    const conditional = expectOk(
      readTaskProjection({
        home,
        scope: scope(),
        provider: provider.provider,
        cursor: first.snapshot.cursor,
      }),
    )
    expect(conditional.unchanged).toBe(false)
    expect(conditional.snapshot.cursor).toEqual(appended.snapshot.cursor)

    const aheadCursor: ProjectionCursor = {
      version: 1,
      seq: appended.snapshot.cursor.seq + 5,
      revision: '0'.repeat(64),
    }
    const ahead = readTaskProjection({
      home,
      scope: scope(),
      provider: provider.provider,
      cursor: aheadCursor,
    })
    expectFailure(ahead, 'cursor_ahead', home)
    const malformed = readTaskProjection({
      home,
      scope: scope(),
      provider: provider.provider,
      cursor: { version: 1, seq: 0, revision: 'not-a-hash' } as ProjectionCursor,
    })
    expectFailure(malformed, 'invalid_cursor', home)
  })

  it('乱序旧快照不能覆盖新快照且跨 profile/session/root/task 的快照被拒绝', () => {
    const home = tempHome()
    const file = resolveLedgerFile(home, PROFILE, ROOT_ID)
    const store = openAt(file)
    const service = createTaskLedgerService(store)
    service.createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '建模整车',
      required: true,
      acceptance: acceptance(1),
    })
    store.close()
    const older = expectOk(readTaskProjection({ home, scope: scope() })).snapshot
    const writer = openAt(file)
    const laterService = createTaskLedgerService(writer)
    laterService.createTask(mainCaller, {
      taskId: 'shell',
      parentTaskId: 'car',
      order: 0,
      title: '车壳',
      required: true,
      acceptance: acceptance(1),
    })
    laterService.reportProgress(mainCaller, { taskId: 'car', note: '开始拆件', percent: 20 })
    writer.close()
    const newer = expectOk(readTaskProjection({ home, scope: scope() })).snapshot
    expect(newer.cursor.seq).toBeGreaterThan(older.cursor.seq)

    expect(classifyProjectionUpdate(newer, older)).toBe('stale')
    expect(shouldAcceptProjectionUpdate(newer, older)).toBe(false)
    expect(classifyProjectionUpdate(older, newer)).toBe('newer')
    expect(shouldAcceptProjectionUpdate(older, newer)).toBe(true)
    expect(classifyProjectionUpdate(older, older)).toBe('same')
    expect(shouldAcceptProjectionUpdate(older, older)).toBe(false)
    expect(classifyProjectionUpdate(null, older)).toBe('initial')
    expect(shouldAcceptProjectionUpdate(null, older)).toBe(true)

    let view: TaskProjectionSnapshot | null = null
    for (const incoming of [newer, older]) {
      if (shouldAcceptProjectionUpdate(view, incoming)) view = incoming
    }
    expect(view).toEqual(newer)

    const eventsRead = readLedgerEventsReadOnly(file)
    expect(eventsRead.ok).toBe(true)
    if (!eventsRead.ok) throw new Error('expected readable ledger')
    const derived = deriveServiceLedger(eventsRead.events)
    const desktop = buildProjectionSnapshot(derived, {
      profile: 'desktop',
      sessionId: ROOT_ID,
      rootId: ROOT_ID,
    })
    const otherSession = buildProjectionSnapshot(derived, {
      profile: PROFILE,
      sessionId: 'root-session-2',
      rootId: 'root-session-2',
    })
    const otherTask = buildProjectionSnapshot(derived, {
      profile: PROFILE,
      sessionId: ROOT_ID,
      rootId: ROOT_ID,
      taskId: 'car',
    })
    expect(classifyProjectionUpdate(newer, desktop)).toBe('scope-mismatch')
    expect(shouldAcceptProjectionUpdate(newer, desktop)).toBe(false)
    expect(classifyProjectionUpdate(newer, otherSession)).toBe('scope-mismatch')
    expect(classifyProjectionUpdate(newer, otherTask)).toBe('scope-mismatch')
  })

  it('不存在、已删除、损坏、旧 schema 与待写 WAL 的账本明确不可用而不报空成功', () => {
    const missingHome = tempHome()
    expectFailure(
      readTaskProjection({ home: missingHome, scope: scope() }),
      'ledger_missing',
      missingHome,
    )

    const deletedHome = tempHome()
    const deletedFile = resolveLedgerFile(deletedHome, PROFILE, ROOT_ID)
    const deletedStore = openAt(deletedFile)
    createTaskLedgerService(deletedStore).createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '建模整车',
      required: true,
      acceptance: acceptance(1),
    })
    deletedStore.close()
    rmSync(deletedFile)
    expectFailure(
      readTaskProjection({ home: deletedHome, scope: scope() }),
      'ledger_missing',
      deletedHome,
    )
    const deletedDirect = readLedgerEventsReadOnly(deletedFile)
    expect(deletedDirect).toMatchObject({ ok: false, code: 'ledger_missing' })
    expect(JSON.stringify(deletedDirect)).not.toContain(deletedHome)

    const corruptHome = tempHome()
    const corruptFile = resolveLedgerFile(corruptHome, PROFILE, ROOT_ID)
    mkdirSync(path.dirname(corruptFile), { recursive: true })
    writeFileSync(corruptFile, 'not a sqlite database')
    expectFailure(
      readTaskProjection({ home: corruptHome, scope: scope() }),
      'ledger_unavailable',
      corruptHome,
    )
    expect(readLedgerEventsReadOnly(corruptFile)).toMatchObject({
      ok: false,
      code: 'ledger_unavailable',
    })

    const emptyHome = tempHome()
    const emptyFile = resolveLedgerFile(emptyHome, PROFILE, ROOT_ID)
    const emptyStore = openAt(emptyFile)
    emptyStore.close()
    const empty = expectOk(readTaskProjection({ home: emptyHome, scope: scope() }))
    expect(empty.snapshot.roots).toEqual([])
    expect(empty.snapshot.tree).toEqual([])
    expect(empty.snapshot.events).toEqual([])
    expect(empty.snapshot.cursor.seq).toBe(-1)
    expect(empty.snapshot.cursor.revision).toMatch(/^[0-9a-f]{64}$/)
    const emptyDirect = readLedgerEventsReadOnly(emptyFile)
    expect(emptyDirect).toEqual({ ok: true, events: [] })

    const oldHome = tempHome()
    const oldFile = resolveLedgerFile(oldHome, PROFILE, ROOT_ID)
    mkdirSync(path.dirname(oldFile), { recursive: true })
    const legacy = new DatabaseSync(oldFile)
    legacy.exec('CREATE TABLE ledger_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    legacy.exec("INSERT INTO ledger_meta (key, value) VALUES ('schema_version', '1')")
    legacy.exec(
      'CREATE TABLE events (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, at INTEGER NOT NULL, type TEXT NOT NULL, task_id TEXT, payload TEXT NOT NULL)',
    )
    legacy.close()
    const oldBytes = readFileSync(oldFile)
    expectFailure(
      readTaskProjection({ home: oldHome, scope: scope() }),
      'schema_unsupported',
      oldHome,
    )
    expect(readLedgerEventsReadOnly(oldFile)).toMatchObject({
      ok: false,
      code: 'schema_unsupported',
    })
    expect(readFileSync(oldFile).equals(oldBytes)).toBe(true)
    expect(readdirSync(path.dirname(oldFile))).toEqual([path.basename(oldFile)])

    const walHome = tempHome()
    const walFile = resolveLedgerFile(walHome, PROFILE, ROOT_ID)
    const walStore = openAt(walFile)
    createTaskLedgerService(walStore).createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '建模整车',
      required: true,
      acceptance: acceptance(1),
    })
    const walPath = walFile + '-wal'
    expect(statSync(walPath).size).toBeGreaterThan(0)
    expectFailure(readTaskProjection({ home: walHome, scope: scope() }), 'ledger_busy', walHome)
    expect(readLedgerEventsReadOnly(walFile)).toMatchObject({ ok: false, code: 'ledger_busy' })
    walStore.close()
    const afterCheckpoint = expectOk(readTaskProjection({ home: walHome, scope: scope() }))
    expect(afterCheckpoint.snapshot.tree[0]?.title).toBe('建模整车')
    expect(readdirSync(path.dirname(walFile)).some((name) => /-(wal|shm)$/.test(name))).toBe(false)

    const taskHome = tempHome()
    const taskFile = resolveLedgerFile(taskHome, PROFILE, ROOT_ID)
    const taskStore = openAt(taskFile)
    createTaskLedgerService(taskStore).createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '建模整车',
      required: true,
      acceptance: acceptance(1),
    })
    taskStore.close()
    expectFailure(
      readTaskProjection({ home: taskHome, scope: scope({ taskId: 'ghost' }) }),
      'task_not_found',
      taskHome,
    )
    const scoped = expectOk(readTaskProjection({ home: taskHome, scope: scope({ taskId: 'car' }) }))
    expect(scoped.snapshot.scope.taskId).toBe('car')
  })

  it('拒绝非法与跨 profile/session/root 的读取范围', () => {
    const home = tempHome()
    const file = resolveLedgerFile(home, PROFILE, ROOT_ID)
    const store = openAt(file)
    createTaskLedgerService(store).createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '建模整车',
      required: true,
      acceptance: acceptance(1),
    })
    store.close()
    expectFailure(
      readTaskProjection({
        home,
        scope: { profile: 'mobile', sessionId: ROOT_ID, rootId: ROOT_ID },
      }),
      'scope_forbidden',
      home,
    )
    expectFailure(
      readTaskProjection({ home, scope: scope({ sessionId: 'other-session' }) }),
      'scope_forbidden',
      home,
    )
    expectFailure(
      readTaskProjection({
        home,
        scope: scope({ sessionId: 'unknown-session', rootId: 'unknown-session' }),
      }),
      'scope_forbidden',
      home,
    )
    expectFailure(
      readTaskProjection({ home, scope: scope({ sessionId: '', rootId: '' }) }),
      'scope_forbidden',
      home,
    )
    expectFailure(readTaskProjection({ home: 'relative-home', scope: scope() }), 'invalid_request')
    expectFailure(
      readTaskProjection({
        home,
        scope: { profile: 'desktop', sessionId: ROOT_ID, rootId: ROOT_ID },
      }),
      'ledger_missing',
      home,
    )
    expectFailure(
      readTaskProjection({
        home,
        scope: { profile: PROFILE, sessionId: 'root-session-2', rootId: 'root-session-2' },
      }),
      'ledger_missing',
      home,
    )
    const ok = expectOk(readTaskProjection({ home, scope: scope() }))
    expect(ok.snapshot.tree[0]?.id).toBe('car')
  })

  it('序列化快照去除密钥、绝对路径与大附件内容而保留普通 URL', () => {
    const home = tempHome()
    const file = resolveLedgerFile(home, PROFILE, ROOT_ID)
    const store = openAt(file)
    const service = createTaskLedgerService(store)
    const sensitiveSub: LedgerCaller = {
      id: 'C:\\Users\\alice\\agents\\sub',
      role: 'sub',
      parentId: 'main-1',
    }
    service.createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '修复 C:\\Users\\alice\\my model\\secret.blend 与 /home/alice/project/file name.blend',
      required: true,
      acceptance: {
        version: 1,
        criteria: ['导出到 D:\\builds\\out\\final.blend', 'secret=topsecretvalue 必须保密'],
        source: 'user-request',
        reason:
          '用户位于 https://user:pass@example.com/api?api_key=SECRET123&token=TOKEN456&x-amz-signature=SIG789',
        parentVersion: null,
      },
    })
    service.assign(mainCaller, { taskId: 'car', assignee: { id: sensitiveSub.id, role: 'sub' } })
    service.reportProgress(sensitiveSub, {
      taskId: 'car',
      note: '使用 sk-live-1234567890abcdef 与 Bearer abcdefghijklmnop 调用 https://user:pass@example.com/api?api_key=SECRET123&token=TOKEN456&x-amz-signature=SIG789；保留普通 URL https://example.com/docs 与 asset://scene/wheel 及 40% 进度；读取 \\\\fileserver\\share\\secret\\a.blend 与 file:///C:/Users/alice/private/ref.png?token=REFTOKEN',
      percent: 40,
    })
    service.reportBlocked(sensitiveSub, {
      taskId: 'car',
      reason: '缺少权限 secret=blockedsecret 文件 \\\\fileserver\\share\\blocked.blend',
      dependsOn: ['C:\\Users\\alice\\dep\\wheel.blend'],
    })
    const record = evidence('ev-sensitive', 'data:image/png;base64,' + 'A'.repeat(400))
    service.submitEvidence(sensitiveSub, { taskId: 'car', evidence: record })
    store.close()

    const { snapshot } = expectOk(readTaskProjection({ home, scope: scope() }))
    const json = JSON.stringify(snapshot)
    const strings = collectStrings(snapshot)
    const forbidden = [
      'sk-live-1234567890abcdef',
      'abcdefghijklmnop',
      'SECRET123',
      'TOKEN456',
      'SIG789',
      'user:pass',
      'REFTOKEN',
      'topsecretvalue',
      'blockedsecret',
      'C:\\Users',
      'C:/Users',
      '/home/alice',
      'D:\\builds',
      'D:/builds',
      '\\\\fileserver',
      'data:image/png;base64',
      'A'.repeat(100),
      home,
    ]
    for (const value of forbidden) {
      expect(json).not.toContain(value)
      for (const text of strings) expect(text).not.toContain(value)
    }
    expect(json).toContain('[path]')
    expect(json).toContain('[secret]')
    expect(json).toContain('[attachment]')
    expect(json).toContain('https://example.com/docs')
    expect(json).toContain('asset://scene/wheel')
    expect(json).toContain('40%')
  })

  it('无 provider 读取将带资源的证据判为不可用并与权威服务派生一致', () => {
    const home = tempHome()
    const provider = mutableProvider()
    const { file } = setupCompletedWheel(home, provider)
    const { snapshot } = expectOk(readTaskProjection({ home, scope: scope() }))
    expect(snapshot.tree[0]).toMatchObject({ status: 'stale_done', staleDone: true })
    expect(snapshot.tree[0]!.staleReasons).toContain('resource-unavailable')
    const reader = openAt(file)
    const authoritative = createTaskLedgerService(reader).read()
    reader.close()
    expect(authoritative.tasks.wheel?.staleDone).toBe(true)
  })

  it('重开补证再完成周期在快照中保留历史与新鲜完成', () => {
    const home = tempHome()
    const provider = mutableProvider()
    const { file } = setupCompletedWheel(home, provider)
    const reopenWriter = openAt(file)
    createTaskLedgerService(reopenWriter, provider.provider).reopen(mainCaller, {
      taskId: 'wheel',
      reason: '资源已更新需重验',
    })
    reopenWriter.close()
    provider.setResource(RESOURCE_ID, 2)
    const reopened = expectOk(
      readTaskProjection({ home, scope: scope(), provider: provider.provider }),
    ).snapshot
    expect(reopened.tree[0]).toMatchObject({ status: 'stale_done', staleDone: true })

    const record2 = evidence('ev-2', 'asset:scene:wheel', [
      { resourceId: RESOURCE_ID, revision: 2, kind: 'mesh', generation: 1 },
    ])
    provider.archive('wheel', record2)
    const finishWriter = openAt(file)
    const finishService = createTaskLedgerService(finishWriter, provider.provider)
    finishService.submitEvidence(subCaller, { taskId: 'wheel', evidence: record2 })
    finishService.recordCompletion(mainCaller, {
      taskId: 'wheel',
      acceptanceVersion: 1,
      evidenceIds: ['ev-2'],
    })
    finishWriter.close()
    const done = expectOk(
      readTaskProjection({ home, scope: scope(), provider: provider.provider }),
    ).snapshot
    expect(done.tree[0]).toMatchObject({ status: 'done', done: true, staleDone: false })
    expect(done.tree[0]!.evidence.map((item) => [item.id, item.fresh])).toEqual([
      ['ev-1', false],
      ['ev-2', true],
    ])
    expect(done.events.filter((event) => event.type === 'task/reopened')).toHaveLength(1)
    expect(done.events.filter((event) => event.type === 'task/accepted')).toHaveLength(2)
    expect(done.summary).toMatchObject({ doneCount: 1, staleDoneCount: 0, reopenCount: 1 })
  })

  it('ledger-path 纯函数与 3.8 共用同一路径算法且无目录创建副作用', () => {
    expect(resolveLedgerFile).toBe(resolveLedgerFileFromPath)
    const parent = tempHome()
    const freshHome = path.join(parent, 'never-created-home')
    expect(existsSync(freshHome)).toBe(false)
    const file = resolveLedgerFileFromPath(freshHome, PROFILE, ROOT_ID)
    expect(file).toBe(expectedLedgerFile(freshHome, PROFILE, ROOT_ID))
    expect(resolveLedgerFile(freshHome, PROFILE, ROOT_ID)).toBe(file)
    expect(existsSync(freshHome)).toBe(false)
    expect(readdirSync(parent)).toEqual([])
    expect(path.basename(file)).toMatch(/^ledger-[0-9a-f]{64}\.db$/)
    expect(path.basename(file)).not.toContain(PROFILE)
    expect(path.basename(file)).not.toContain(ROOT_ID)
    expect(resolveLedgerFileFromPath(freshHome, PROFILE, ROOT_ID)).toBe(file)
    expect(resolveLedgerFileFromPath(freshHome, 'desktop', ROOT_ID)).not.toBe(file)
    expect(resolveLedgerFileFromPath(freshHome, PROFILE, 'root-session-2')).not.toBe(file)
    const existing = tempHome()
    expect(resolveLedgerFileFromPath(existing, PROFILE, ROOT_ID)).toBe(
      expectedLedgerFile(existing, PROFILE, ROOT_ID),
    )
    expect(existsSync(path.join(existing, 'modeling'))).toBe(false)
    expect(readdirSync(existing)).toEqual([])
    expect(isValidLedgerHome(existing)).toBe(true)
    expect(isValidLedgerHome('relative-home')).toBe(false)
    expect(isValidLedgerHome(existing + path.sep + '..' + path.sep + 'escape')).toBe(false)
    expect(isValidLedgerHome('file:///C:/tmp/home')).toBe(false)
    expect(isValidLedgerHome('')).toBe(false)
  })

  it('ledger-path 拒绝非法 profile、空或占位 rootId、非绝对与穿越 home 且不泄露原文', () => {
    const home = tempHome()
    const traversal = home + path.sep + '..' + path.sep + 'escaped-home'
    const invalidProfiles = ['', 'mobile', 'WEB', 'web/../desktop']
    for (const profile of invalidProfiles) {
      expectPathError(() => resolveLedgerFileFromPath(home, profile, ROOT_ID), 'invalid_profile', [
        profile,
        home,
        ROOT_ID,
      ])
    }
    const invalidRoots = ['', '   ', 'unknown-agent', 'unknown-session', 'bad\nroot']
    for (const rootId of invalidRoots) {
      expectPathError(() => resolveLedgerFileFromPath(home, PROFILE, rootId), 'invalid_root', [
        rootId.trim(),
        home,
        PROFILE,
      ])
    }
    expectPathError(
      () => resolveLedgerFileFromPath(home, PROFILE, 'x'.repeat(257)),
      'invalid_root',
      [home, PROFILE],
    )
    const invalidHomes = [
      '',
      'relative-home',
      'file:///C:/tmp/home',
      traversal,
      home + path.sep + 'a' + path.sep + '..' + path.sep + 'b',
      home + '\0x',
    ]
    for (const candidate of invalidHomes) {
      expectPathError(
        () => resolveLedgerFileFromPath(candidate, PROFILE, ROOT_ID),
        'invalid_home',
        [candidate, home, PROFILE, ROOT_ID],
      )
    }
    expectPathError(() => resolveLedgerFile(traversal, PROFILE, ROOT_ID), 'invalid_home', [
      traversal,
      home,
      PROFILE,
      ROOT_ID,
    ])
    const failure = readTaskProjection({ home: traversal, scope: scope() })
    expectFailure(failure, 'invalid_request', traversal)
    expect(JSON.stringify(failure)).not.toContain('escaped-home')
    const valid = resolveLedgerFileFromPath(home, PROFILE, ROOT_ID)
    expect(path.basename(valid)).not.toContain(PROFILE)
    expect(path.basename(valid)).not.toContain(ROOT_ID)
    expect(path.basename(valid)).not.toContain(path.basename(home))
  })

  it('read-api 通过 file URI 读取含特殊字符 home 的已关闭账本且不因遗留 -shm/-wal 误判', () => {
    const root = tempHome()
    const specialHome = path.join(root, 'home with space #1')
    const file = resolveLedgerFileFromPath(specialHome, PROFILE, ROOT_ID)
    const store = openAt(file)
    createTaskLedgerService(store).createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '建模整车',
      required: true,
      acceptance: acceptance(1),
    })
    const walPath = file + '-wal'
    const shmPath = file + '-shm'
    expect(statSync(walPath).size).toBeGreaterThan(0)
    expect(statSync(shmPath).size).toBeGreaterThan(0)
    const walLeftover = readFileSync(walPath)
    const shmLeftover = readFileSync(shmPath)
    store.close()
    const dir = path.dirname(file)
    expect(readdirSync(dir)).toEqual([path.basename(file)])
    const mainBytes = readFileSync(file)
    const statBefore = statSync(file)
    writeFileSync(walPath, walLeftover)
    writeFileSync(shmPath, shmLeftover)
    const filesBefore = readdirSync(dir).sort()

    const first = expectOk(readTaskProjection({ home: specialHome, scope: scope() }))
    expect(first.snapshot.tree[0]).toMatchObject({ id: 'car', title: '建模整车' })
    expect(first.snapshot.cursor.seq).toBe(0)
    expect(readFileSync(file).equals(mainBytes)).toBe(true)
    expect(statSync(file).size).toBe(statBefore.size)
    expect(statSync(file).mtimeMs).toBe(statBefore.mtimeMs)
    expect(readdirSync(dir).sort()).toEqual(filesBefore)
    expect(readFileSync(file + '-wal').equals(walLeftover)).toBe(true)
    expect(readFileSync(file + '-shm').equals(shmLeftover)).toBe(true)
    expect(
      listFiles(specialHome).some((name) => name.includes('file:') || name.includes('immutable')),
    ).toBe(false)
    const second = expectOk(
      readTaskProjection({ home: specialHome, scope: scope(), cursor: first.snapshot.cursor }),
    )
    expect(second.unchanged).toBe(true)
    expect(second.snapshot).toEqual(first.snapshot)
    const direct = readLedgerEventsReadOnly(file)
    expect(direct.ok).toBe(true)
    if (direct.ok) expect(direct.events).toHaveLength(1)
  })

  function leftoverWalHome(): { home: string; file: string; wal: Buffer; shm: Buffer } {
    const home = tempHome()
    const file = resolveLedgerFile(home, PROFILE, ROOT_ID)
    const store = openAt(file)
    const service = createTaskLedgerService(store)
    service.createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '建模整车',
      required: true,
      acceptance: acceptance(1),
    })
    const wal = readFileSync(file + '-wal')
    const shm = existsSync(file + '-shm') ? readFileSync(file + '-shm') : Buffer.alloc(0)
    store.close()
    return { home, file, wal, shm }
  }

  it('已完成 checkpoint 的同一页多帧 WAL 不误报忙且不创建旁文件', () => {
    const home = tempHome()
    const file = resolveLedgerFile(home, PROFILE, ROOT_ID)
    const store = openAt(file)
    const service = createTaskLedgerService(store)
    service.createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '建模整车',
      required: true,
      acceptance: acceptance(1),
    })
    for (let index = 1; index <= 4; index += 1) {
      service.reportProgress(mainCaller, {
        taskId: 'car',
        note: '迭代 ' + String(index),
        percent: index * 10,
      })
    }
    const walPath = file + '-wal'
    const shmPath = file + '-shm'
    const wal = readFileSync(walPath)
    const shm = readFileSync(shmPath)
    const pageSize = wal.readUInt32BE(8)
    const frameSize = 24 + pageSize
    const frameCount = (wal.length - 32) / frameSize
    const pageNumbers: number[] = []
    for (let index = 0; index < frameCount; index += 1) {
      pageNumbers.push(wal.readUInt32BE(32 + index * frameSize))
    }
    expect(new Set(pageNumbers).size).toBeLessThan(pageNumbers.length)
    const dir = path.dirname(file)
    store.close()
    expect(readdirSync(dir)).toEqual([path.basename(file)])
    writeFileSync(walPath, wal)
    writeFileSync(shmPath, shm)
    const mainBytes = readFileSync(file)
    const mainStat = statSync(file)
    const filesBefore = readdirSync(dir).sort()
    const result = expectOk(readTaskProjection({ home, scope: scope() }))
    expect(result.snapshot.tree[0]).toMatchObject({
      id: 'car',
      title: '建模整车',
      progress: { note: '迭代 4', percent: 40 },
    })
    expect(readFileSync(file).equals(mainBytes)).toBe(true)
    expect(statSync(file).size).toBe(mainStat.size)
    expect(statSync(file).mtimeMs).toBe(mainStat.mtimeMs)
    expect(readdirSync(dir).sort()).toEqual(filesBefore)
    expect(readFileSync(walPath).equals(wal)).toBe(true)
    expect(readFileSync(shmPath).equals(shm)).toBe(true)
    expect(readLedgerEventsReadOnly(file).ok).toBe(true)
  })

  it('损坏 WAL 头、截断帧、无效盐与坏帧校验和均明确不可用而不旧读成功', () => {
    const base = leftoverWalHome()
    const pageSize = base.wal.readUInt32BE(8)
    const frameSize = 24 + pageSize
    const mutations: Array<[string, (wal: Buffer) => Buffer]> = [
      [
        'bad magic',
        (wal) => {
          const copy = Buffer.from(wal)
          copy.writeUInt32BE(0xdeadbeef, 0)
          return copy
        },
      ],
      [
        'bad page size',
        (wal) => {
          const copy = Buffer.from(wal)
          copy.writeUInt32BE(1234, 8)
          return copy
        },
      ],
      [
        'bad header checksum',
        (wal) => {
          const copy = Buffer.from(wal)
          copy[24] = (copy[24] ?? 0) ^ 0xff
          return copy
        },
      ],
      ['truncated header', (wal) => wal.subarray(0, 16)],
      ['truncated frame', (wal) => wal.subarray(0, 32 + frameSize - 1)],
      [
        'invalid salt',
        (wal) => {
          const copy = Buffer.from(wal)
          copy.writeUInt32BE((wal.readUInt32BE(16) ^ 0xffffffff) >>> 0, 32 + 8)
          return copy
        },
      ],
      [
        'bad frame checksum',
        (wal) => {
          const copy = Buffer.from(wal)
          copy[32 + 24 + 10] = (copy[32 + 24 + 10] ?? 0) ^ 0xff
          return copy
        },
      ],
    ]
    for (const [name, mutate] of mutations) {
      const scenario = leftoverWalHome()
      const dir = path.dirname(scenario.file)
      writeFileSync(scenario.file + '-wal', mutate(scenario.wal))
      if (scenario.shm.length > 0) writeFileSync(scenario.file + '-shm', scenario.shm)
      const mainBefore = readFileSync(scenario.file)
      const filesBefore = readdirSync(dir).sort()
      expect(readLedgerEventsReadOnly(scenario.file), name).toMatchObject({
        ok: false,
        code: 'ledger_unavailable',
      })
      expectFailure(
        readTaskProjection({ home: scenario.home, scope: scope() }),
        'ledger_unavailable',
        scenario.home,
      )
      expect(readFileSync(scenario.file).equals(mainBefore), name).toBe(true)
      expect(readdirSync(dir).sort(), name).toEqual(filesBefore)
    }
  })

  it('未提交 WAL 写入返回忙而不读取旧主库成功', () => {
    const home = tempHome()
    const file = resolveLedgerFile(home, PROFILE, ROOT_ID)
    const store = openAt(file)
    createTaskLedgerService(store).createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '建模整车',
      required: true,
      acceptance: acceptance(1),
    })
    store.close()
    const writer = new DatabaseSync(file)
    try {
      writer.exec('PRAGMA cache_size=2')
      writer.exec('BEGIN IMMEDIATE')
      writer
        .prepare(
          'INSERT INTO events (seq, id, at, type, task_id, payload) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(1, 'ev-uncommitted', 1, 'progress/reported', 'car', 'x'.repeat(30000))
      expect(statSync(file + '-wal').size).toBeGreaterThan(32)
      expect(readLedgerEventsReadOnly(file)).toMatchObject({ ok: false, code: 'ledger_busy' })
      expectFailure(readTaskProjection({ home, scope: scope() }), 'ledger_busy', home)
    } finally {
      try {
        writer.exec('ROLLBACK')
      } catch {
        /* ignore rollback cleanup */
      }
      writer.close()
    }
  })

  it('读取期间出现并发 WAL 写入时返回忙而不返回旧快照', () => {
    const home = tempHome()
    const file = resolveLedgerFile(home, PROFILE, ROOT_ID)
    const store = openAt(file)
    createTaskLedgerService(store).createTask(mainCaller, {
      taskId: 'car',
      parentTaskId: null,
      order: 0,
      title: '建模整车',
      required: true,
      acceptance: acceptance(1),
    })
    store.close()
    let writer: LedgerStore | undefined
    let triggered = false
    const proto = DatabaseSync.prototype as any
    const originalPrepare = proto.prepare
    proto.prepare = function (this: any, ...args: any[]) {
      const statement = originalPrepare.apply(this, args)
      if (
        !triggered &&
        typeof args[0] === 'string' &&
        args[0].includes('SELECT value FROM ledger_meta')
      ) {
        triggered = true
        writer = openLedgerStore(file)
        createTaskLedgerService(writer).reportProgress(mainCaller, {
          taskId: 'car',
          note: '并发写入',
          percent: 50,
        })
      }
      return statement
    }
    try {
      const result = readTaskProjection({ home, scope: scope() })
      expect(triggered).toBe(true)
      expect(result).toMatchObject({ ok: false, code: 'ledger_busy' })
      expect(JSON.stringify(result)).not.toContain(home)
    } finally {
      proto.prepare = originalPrepare
      try {
        writer?.close()
      } catch {
        /* ignore cleanup */
      }
    }
  })
})
