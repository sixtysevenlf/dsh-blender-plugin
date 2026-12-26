import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { deriveLedger } from '../../../../src/modeling/tasks/reducer.js'
import {
  createTaskLedgerService,
  LedgerServiceError,
  type CreateTaskInput,
  type LedgerCaller,
  type ReportProgressInput,
  type TaskLedgerService,
} from '../../../../src/modeling/tasks/service.js'
import { openLedgerStore, type LedgerStore } from '../../../../src/modeling/tasks/store.js'
import type {
  AcceptanceVersion,
  Actor,
  EvidenceRecord,
  TaskEvent,
} from '../../../../src/modeling/tasks/types.js'

const roots: string[] = []
const stores: LedgerStore[] = []
const mainActor: Actor = { id: 'main-1', role: 'main' }
const subActor: Actor = { id: 'sub-1', role: 'sub' }
const mainCaller: LedgerCaller = { id: 'main-1', role: 'main' }
const subCaller: LedgerCaller = { id: 'sub-1', role: 'sub', parentId: 'main-1' }

function setup(): { store: LedgerStore; service: TaskLedgerService } {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-tasks-roles-'))
  roots.push(dir)
  const store = openLedgerStore(path.join(dir, 'ledger.db'))
  stores.push(store)
  return { store, service: createTaskLedgerService(store) }
}

function acceptance(version: number, criteria: string[] = ['水密闭合']): AcceptanceVersion {
  return {
    version,
    criteria,
    source: version === 1 ? 'user-request' : 'main-decision',
    reason: version === 1 ? '用户交付要求' : '按新条件重验',
    parentVersion: version === 1 ? null : version - 1,
  }
}

function evidence(id: string, acceptanceVersion = 1): EvidenceRecord {
  return {
    id,
    kind: 'observation',
    ref: 'asset://scene/mesh',
    digest: 'sha256:abc123',
    resources: [],
    ruleVersion: 'rules-v1',
    acceptanceVersion,
  }
}

function create(
  service: TaskLedgerService,
  taskId: string,
  parentTaskId: string | null = null,
  order = 0,
): void {
  service.createTask(mainCaller, {
    taskId,
    parentTaskId,
    order,
    title: '任务 ' + taskId,
    required: true,
    acceptance: acceptance(1),
  })
}

function setupAssignedTask(): { store: LedgerStore; service: TaskLedgerService } {
  const ctx = setup()
  create(ctx.service, 'car')
  ctx.service.assign(mainCaller, { taskId: 'car', assignee: subActor })
  return ctx
}

function expectServiceError(run: () => unknown, code: string): LedgerServiceError {
  let caught: unknown
  try {
    run()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(LedgerServiceError)
  const error = caught as LedgerServiceError
  expect(error.code).toBe(code)
  return error
}

type Ctx = { store: LedgerStore; service: TaskLedgerService }
function expectRejected(ctx: Ctx, run: () => void, audit: Record<string, unknown>): void {
  const before = ctx.service.read()
  expectServiceError(run, 'not-assigned')
  const after = ctx.service.read()
  expect(after.events.slice(0, -1)).toEqual(before.events)
  expect(ctx.store.read()).toEqual(after.events)
  const appended = after.events[after.events.length - 1]
  expect(appended).toMatchObject({ type: 'attempt/rejected', taskId: 'car', ...audit })
  expect(appended).toMatchObject({ reason: expect.stringMatching(/\S/) })
  expect(after.tasks.car).toEqual({ ...before.tasks.car, history: after.tasks.car.history })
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

describe('任务账本角色与范围门', () => {
  it('main 可以创建、指派、记录完成、重开并修订验收版本', () => {
    const { store, service } = setup()
    create(service, 'car')
    let ledger = service.read()
    expect(ledger.tasks.car).toMatchObject({
      id: 'car',
      title: '任务 car',
      required: true,
      assignee: null,
      blocked: false,
      needsRecovery: false,
      done: false,
    })
    expect(ledger.tasks.car.acceptance.version).toBe(1)
    expect(ledger.roots).toEqual(['car'])
    expect(ledger).toEqual(deriveLedger(store.read()))

    service.assign(mainCaller, { taskId: 'car', assignee: subActor })
    service.reportProgress(subCaller, { taskId: 'car', note: '完成大形', percent: 40 })
    service.submitEvidence(subCaller, { taskId: 'car', evidence: evidence('ev-1', 1) })
    ledger = service.read()
    expect(ledger.tasks.car.assignee).toEqual(subActor)
    expect(ledger.tasks.car.progress).toMatchObject({ note: '完成大形', percent: 40 })
    expect(ledger.tasks.car.evidence.map((item) => item.id)).toEqual(['ev-1'])
    expect(ledger.tasks.car.done).toBe(false)

    service.recordCompletion(mainCaller, {
      taskId: 'car',
      acceptanceVersion: 1,
      evidenceIds: ['ev-1'],
    })
    ledger = service.read()
    expect(ledger.tasks.car.done).toBe(true)
    expect(ledger.tasks.car.completion).toMatchObject({
      acceptanceVersion: 1,
      evidenceIds: ['ev-1'],
      actor: mainActor,
    })

    service.reopen(mainCaller, { taskId: 'car', reason: '发现缝隙需返工' })
    ledger = service.read()
    expect(ledger.tasks.car.done).toBe(false)
    expect(ledger.tasks.car.staleDone).toBe(true)
    expect(ledger.tasks.car.staleReasons).toContain('reopened')
    expect(ledger.tasks.car.completion).not.toBeNull()

    service.reviseAcceptance(mainCaller, {
      taskId: 'car',
      acceptance: acceptance(2, ['水密闭合', '无穿插']),
    })
    ledger = service.read()
    expect(ledger.tasks.car.acceptance).toMatchObject({
      version: 2,
      parentVersion: 1,
      source: 'main-decision',
    })
    expect(ledger.tasks.car.acceptanceHistory.map((item) => item.version)).toEqual([1, 2])
    expect(ledger.tasks.car.evidence[0]).toMatchObject({
      fresh: false,
      staleReasons: ['acceptance-version'],
    })
    expect(ledger.tasks.car.done).toBe(false)
    expect(store.read().some((event) => event.type === 'attempt/rejected')).toBe(false)
  })

  it('sub 在已指派节点可提交进度、证据、阻塞与恢复且不自动完成', () => {
    const { service } = setupAssignedTask()
    service.reportProgress(subCaller, { taskId: 'car', note: '推进中', percent: 60 })
    service.submitEvidence(subCaller, { taskId: 'car', evidence: evidence('ev-sub', 1) })
    service.reportBlocked(subCaller, { taskId: 'car', reason: '等待参考图', dependsOn: [] })
    let task = service.read().tasks.car
    expect(task.progress).toMatchObject({ note: '推进中', percent: 60, actor: subActor })
    expect(task.evidence).toHaveLength(1)
    expect(task.blocked).toBe(true)
    expect(task.done).toBe(false)
    expect(task.completion).toBeNull()

    service.reportNeedsRecovery(subCaller, { taskId: 'car', reason: '资源需恢复' })
    task = service.read().tasks.car
    expect(task.needsRecovery).toBe(true)
    expect(task.done).toBe(false)

    service.reportProgress(mainCaller, { taskId: 'car', note: '主控补充' })
    const after = service.read().tasks.car
    expect(after.progress).toMatchObject({ note: '主控补充', actor: mainActor })
    expect(after.history.some((event) => event.type === 'attempt/rejected')).toBe(false)
  })

  it('sub 发起 main 专属操作被拒并各自追加一条审计事件', () => {
    const { service } = setupAssignedTask()
    const attempts: Array<[string, () => void]> = [
      [
        'recordCompletion',
        () =>
          service.recordCompletion(subCaller, {
            taskId: 'car',
            acceptanceVersion: 1,
            evidenceIds: ['ev-1'],
          }),
      ],
      [
        'reviseAcceptance',
        () => service.reviseAcceptance(subCaller, { taskId: 'car', acceptance: acceptance(2) }),
      ],
      ['assign', () => service.assign(subCaller, { taskId: 'car', assignee: mainActor })],
      ['reopen', () => service.reopen(subCaller, { taskId: 'car', reason: 'sub 重开' })],
    ]
    for (const [attempted, run] of attempts) {
      const before = service.read()
      expectServiceError(run, 'forbidden')
      const after = service.read()
      expect(after.events).toHaveLength(before.events.length + 1)
      const audit = after.events[after.events.length - 1] as Extract<
        TaskEvent,
        { type: 'attempt/rejected' }
      >
      expect(audit).toMatchObject({
        type: 'attempt/rejected',
        taskId: 'car',
        attempted,
        actor: subActor,
      })
      expect(audit.reason.length).toBeGreaterThan(0)
      expect(after.tasks.car.done).toBe(before.tasks.car.done)
      expect(after.tasks.car.assignee).toEqual(before.tasks.car.assignee)
      expect(after.tasks.car.progress).toEqual(before.tasks.car.progress)
      expect(after.tasks.car.acceptance).toEqual(before.tasks.car.acceptance)
      expect(after.tasks.car.completion).toEqual(before.tasks.car.completion)
    }
    expect(service.read().tasks.car.done).toBe(false)
    expect(service.read().tasks.car.acceptance.version).toBe(1)
    expect(
      service.read().tasks.car.history.filter((event) => event.type === 'attempt/rejected'),
    ).toHaveLength(4)
  })

  it('sub 写未指派节点被拒并追加审计事件，sub 不能创建任务', () => {
    const { service } = setupAssignedTask()
    create(service, 'wheel', null, 1)
    const before = service.read()
    expectServiceError(
      () => service.reportProgress(subCaller, { taskId: 'wheel', note: '越权' }),
      'not-assigned',
    )
    expectServiceError(
      () => service.submitEvidence(subCaller, { taskId: 'wheel', evidence: evidence('ev-x', 1) }),
      'not-assigned',
    )
    expectServiceError(
      () =>
        service.createTask(subCaller, {
          taskId: 'truck',
          order: 2,
          title: '卡车',
          required: true,
          acceptance: acceptance(1),
        }),
      'forbidden',
    )
    const after = service.read()
    expect(after.events).toHaveLength(before.events.length + 3)
    const audits = after.events
      .slice(before.events.length)
      .map((event) =>
        event.type === 'attempt/rejected' ? event.taskId + ':' + event.attempted : event.type,
      )
    expect(audits).toEqual(['wheel:reportProgress', 'wheel:submitEvidence', 'car:createTask'])
    expect(after.tasks.wheel.assignee).toBeNull()
    expect(after.tasks.wheel.progress).toBeNull()
    expect(after.tasks.wheel.evidence).toEqual([])
    expect(after.tasks.car.progress).toBeNull()
    expect(after.tasks.car.done).toBe(false)
  })

  it('未知身份与父角色不匹配被拒且账本无半写', () => {
    const { store, service } = setupAssignedTask()
    const before = store.read().length
    expectServiceError(
      () =>
        service.reportProgress({ id: 'x', role: 'admin' } as unknown as LedgerCaller, {
          taskId: 'car',
          note: 'x',
        }),
      'unknown-actor',
    )
    expectServiceError(
      () => service.reportProgress({ id: '   ', role: 'main' }, { taskId: 'car', note: 'x' }),
      'unknown-actor',
    )
    expectServiceError(
      () => service.reportProgress({ id: 'sub-1', role: 'sub' }, { taskId: 'car', note: 'x' }),
      'parent-mismatch',
    )
    expectServiceError(
      () =>
        service.reportProgress(
          { id: 'sub-1', role: 'sub', parentId: 'main-x' },
          { taskId: 'car', note: 'x' },
        ),
      'parent-mismatch',
    )
    expectServiceError(
      () => service.reportProgress({ id: 'main-2', role: 'main' }, { taskId: 'car', note: 'x' }),
      'parent-mismatch',
    )
    expect(store.read()).toHaveLength(before)
    expect(service.read().tasks.car.progress).toBeNull()
  })

  it('空账本只允许 main 创建首条任务', () => {
    const { store, service } = setup()
    expectServiceError(
      () =>
        service.createTask(subCaller, {
          taskId: 'car',
          order: 0,
          title: '任务 car',
          required: true,
          acceptance: acceptance(1),
        }),
      'parent-mismatch',
    )
    expect(store.read()).toEqual([])
    create(service, 'car')
    expect(service.read().tasks.car.title).toBe('任务 car')
    expect(store.read()).toHaveLength(1)
  })

  it('载荷携带身份字段被拒且不写任何事件', () => {
    const { store, service } = setupAssignedTask()
    const before = store.read().length
    const keys = ['actor', 'caller', 'agentId', 'agent_id', 'role', 'parentId', 'parent_id']
    for (const key of keys) {
      const payload: Record<string, unknown> = { taskId: 'car', note: '越权', [key]: 'forged' }
      expectServiceError(
        () => service.reportProgress(mainCaller, payload as unknown as ReportProgressInput),
        'identity-in-payload',
      )
    }
    const forgedCreate: Record<string, unknown> = {
      taskId: 'truck',
      parentId: 'car',
      order: 1,
      title: '卡车',
      required: true,
      acceptance: acceptance(1),
    }
    expectServiceError(
      () => service.createTask(mainCaller, forgedCreate as unknown as CreateTaskInput),
      'identity-in-payload',
    )
    expect(store.read()).toHaveLength(before)
    expect(service.read().tasks.car.progress).toBeNull()
  })

  it('审计事件进入节点历史且不改变 done、指派与进度', () => {
    const { service } = setupAssignedTask()
    service.reportProgress(subCaller, { taskId: 'car', note: '完成大形', percent: 100 })
    service.submitEvidence(subCaller, { taskId: 'car', evidence: evidence('ev-1', 1) })
    service.recordCompletion(mainCaller, {
      taskId: 'car',
      acceptanceVersion: 1,
      evidenceIds: ['ev-1'],
    })
    const before = service.read().tasks.car
    expect(before.done).toBe(true)
    expectServiceError(
      () =>
        service.recordCompletion(subCaller, {
          taskId: 'car',
          acceptanceVersion: 1,
          evidenceIds: ['ev-1'],
        }),
      'forbidden',
    )
    const after = service.read().tasks.car
    expect(after.history).toHaveLength(before.history.length + 1)
    const audit = after.history[after.history.length - 1] as Extract<
      TaskEvent,
      { type: 'attempt/rejected' }
    >
    expect(audit).toMatchObject({
      type: 'attempt/rejected',
      taskId: 'car',
      attempted: 'recordCompletion',
      actor: subActor,
    })
    expect(after.history.slice(0, -1).map((event) => event.seq)).toEqual(
      before.history.map((event) => event.seq),
    )
    expect(after.done).toBe(before.done)
    expect(after.staleDone).toBe(before.staleDone)
    expect(after.assignee).toEqual(before.assignee)
    expect(after.progress).toEqual(before.progress)
    expect(after.acceptance).toEqual(before.acceptance)
    expect(after.evidence).toEqual(before.evidence)
    expect(after.completion).toEqual(before.completion)
  })

  it('服务对象只暴露规定的十个方法，没有删除或改写入口', () => {
    const { service } = setup()
    expect(Object.keys(service).sort()).toEqual([
      'assign',
      'createTask',
      'read',
      'recordCompletion',
      'reopen',
      'reportBlocked',
      'reportNeedsRecovery',
      'reportProgress',
      'reviseAcceptance',
      'submitEvidence',
    ])
    for (const name of Object.keys(service)) {
      expect(typeof (service as unknown as Record<string, unknown>)[name]).toBe('function')
    }
    const forbidden = [
      'delete',
      'remove',
      'deleteTask',
      'rewrite',
      'truncate',
      'update',
      'referenceDecision',
    ]
    for (const name of forbidden) {
      expect(Object.hasOwn(service, name)).toBe(false)
    }
  })

  it('目标节点缺失、父节点缺失或成环时拒绝且不写事件', () => {
    const { store, service } = setup()
    create(service, 'car')
    create(service, 'wheel', 'car', 1)
    const before = store.read().length
    expectServiceError(
      () => service.reportProgress(mainCaller, { taskId: 'missing', note: 'x' }),
      'task-not-found',
    )
    expectServiceError(
      () => service.assign(mainCaller, { taskId: 'missing', assignee: subActor }),
      'task-not-found',
    )
    expectServiceError(
      () => service.reviseAcceptance(mainCaller, { taskId: 'missing', acceptance: acceptance(2) }),
      'task-not-found',
    )
    expectServiceError(
      () => service.submitEvidence(mainCaller, { taskId: 'missing', evidence: evidence('ev', 1) }),
      'task-not-found',
    )
    expectServiceError(
      () => service.reportBlocked(mainCaller, { taskId: 'missing', reason: 'x', dependsOn: [] }),
      'task-not-found',
    )
    expectServiceError(
      () => service.reportNeedsRecovery(mainCaller, { taskId: 'missing', reason: 'x' }),
      'task-not-found',
    )
    expectServiceError(
      () =>
        service.recordCompletion(mainCaller, {
          taskId: 'missing',
          acceptanceVersion: 1,
          evidenceIds: ['ev'],
        }),
      'task-not-found',
    )
    expectServiceError(
      () => service.reopen(mainCaller, { taskId: 'missing', reason: 'x' }),
      'task-not-found',
    )
    expectServiceError(
      () => service.reportProgress(subCaller, { taskId: 'missing', note: 'x' }),
      'task-not-found',
    )
    expectServiceError(
      () =>
        service.createTask(mainCaller, {
          taskId: 'truck',
          parentTaskId: 'missing',
          order: 2,
          title: '卡车',
          required: true,
          acceptance: acceptance(1),
        }),
      'parent-not-found',
    )
    expectServiceError(
      () =>
        service.createTask(mainCaller, {
          taskId: 'wheel',
          order: 2,
          title: '重复',
          required: true,
          acceptance: acceptance(1),
        }),
      'task-exists',
    )
    expectServiceError(
      () =>
        service.createTask(mainCaller, {
          taskId: 'car',
          parentTaskId: 'wheel',
          order: 2,
          title: '成环',
          required: true,
          acceptance: acceptance(1),
        }),
      'cycle',
    )
    expectServiceError(
      () => service.reviseAcceptance(mainCaller, { taskId: 'car', acceptance: acceptance(3) }),
      'invalid-acceptance',
    )
    expect(store.read()).toHaveLength(before)
  })

  it('audits a sub create attempt on the parent task or the first root', () => {
    const first = setupAssignedTask()
    const before = first.store.read().length
    expectServiceError(
      () =>
        first.service.createTask(subCaller, {
          taskId: 'wheel',
          parentTaskId: 'car',
          order: 1,
          title: '车轮',
          required: true,
          acceptance: acceptance(1),
        }),
      'forbidden',
    )
    const events = first.store.read()
    expect(events).toHaveLength(before + 1)
    expect(events[events.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId: 'car',
      attempted: 'createTask',
      actor: subActor,
    })
    expect(first.service.read().tasks.wheel).toBeUndefined()

    const second = setupAssignedTask()
    expectServiceError(
      () =>
        second.service.createTask(subCaller, {
          taskId: 'extra',
          order: 2,
          title: '额外',
          required: false,
          acceptance: acceptance(1),
        }),
      'forbidden',
    )
    const tail = second.store.read()
    expect(tail[tail.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId: 'car',
      attempted: 'createTask',
    })
  })

  it('角色与 id 缺一不可：同 id 但角色不匹配的指派不授权 sub，合法改派后才可写', () => {
    const { store, service } = setupAssignedTask()
    const taskId = 'car'
    const mismatchedAssignee: Actor = { id: 'sub-1', role: 'main' }
    service.assign(mainCaller, { taskId, assignee: mismatchedAssignee })
    const otherSubCaller: LedgerCaller = { id: 'sub-2', role: 'sub', parentId: 'main-1' }
    const svc = service
    const sub = subCaller
    const attempts: Array<[string, () => void]> = [
      ['reportProgress', () => svc.reportProgress(sub, { taskId, note: 'x' })],
      ['submitEvidence', () => svc.submitEvidence(sub, { taskId, evidence: evidence('x') })],
      ['reportBlocked', () => svc.reportBlocked(sub, { taskId, reason: 'x', dependsOn: [] })],
      ['reportNeedsRecovery', () => svc.reportNeedsRecovery(sub, { taskId, reason: 'x' })],
    ]
    for (const [attempted, run] of attempts) {
      expectRejected({ store, service }, run, { attempted, actor: subActor })
    }
    expect(store.read().filter((event) => event.type === 'attempt/rejected')).toHaveLength(4)
    service.assign(mainCaller, { taskId, assignee: subActor })
    expectRejected(
      { store, service },
      () => svc.reportProgress(otherSubCaller, { taskId, note: 'x' }),
      {
        attempted: 'reportProgress',
        actor: { id: 'sub-2', role: 'sub' },
      },
    )
    svc.reportProgress(sub, { taskId, note: '合法推进', percent: 30 })
    svc.submitEvidence(sub, { taskId, evidence: evidence('ev-legal') })
    svc.reportBlocked(sub, { taskId, reason: '等待参考图', dependsOn: [] })
    svc.reportNeedsRecovery(sub, { taskId, reason: '资源需恢复' })
    const task = service.read().tasks[taskId]
    expect(task.assignee).toEqual(subActor)
    expect(task.progress).toMatchObject({ note: '合法推进', percent: 30, actor: subActor })
    expect(task.evidence.map((item) => item.id)).toEqual(['ev-legal'])
    expect(task).toMatchObject({ blocked: true, needsRecovery: true })
    expect(task).toMatchObject({ done: false, completion: null })
    expect(task.history.filter((event) => event.type === 'attempt/rejected')).toHaveLength(5)
  })

  it('main 以全空白理由修订验收被拒且不产生新版本，非空理由才入账', () => {
    const { store, service } = setupAssignedTask()
    const taskId = 'car'
    const beforeEvents = store.read()
    const beforeTask = service.read().tasks[taskId]
    const revise = (reason: string) =>
      service.reviseAcceptance(mainCaller, { taskId, acceptance: { ...acceptance(2), reason } })
    for (const reason of ['', '   ', '\t\n ']) {
      expectServiceError(() => revise(reason), 'invalid-acceptance')
      expect(store.read()).toEqual(beforeEvents)
    }
    expect(service.read().tasks[taskId]).toEqual(beforeTask)
    const newReason = '按新条件重验'
    const next = { ...acceptance(2, ['水密闭合', '无穿插']), reason: newReason }
    service.reviseAcceptance(mainCaller, { taskId, acceptance: next })
    const afterEvents = store.read()
    expect(afterEvents.slice(0, -1)).toEqual(beforeEvents)
    const last = afterEvents[afterEvents.length - 1]
    expect(last).toMatchObject({ type: 'acceptance/revised', taskId })
    expect(last).toMatchObject({ acceptance: { version: 2, reason: newReason } })
    const revised = service.read().tasks[taskId]
    expect(revised.acceptance).toMatchObject({ version: 2, parentVersion: 1, reason: newReason })
    expect(revised.acceptanceHistory.map(({ version, reason }) => [version, reason])).toEqual([
      [1, '用户交付要求'],
      [2, newReason],
    ])
  })

  it('main 以全空白理由重开被拒且不产生重开，非空理由才入账', () => {
    const { store, service } = setupAssignedTask()
    const taskId = 'car'
    service.reportProgress(subCaller, { taskId, note: '完成大形', percent: 100 })
    service.submitEvidence(subCaller, { taskId, evidence: evidence('ev-1', 1) })
    service.recordCompletion(mainCaller, { taskId, acceptanceVersion: 1, evidenceIds: ['ev-1'] })
    const beforeEvents = store.read()
    const completed = service.read().tasks[taskId]
    expect(completed).toMatchObject({ done: true, completion: { acceptanceVersion: 1 } })
    for (const reason of ['', '   ', '\t\n ']) {
      expectServiceError(() => service.reopen(mainCaller, { taskId, reason }), 'invalid-input')
      expect(store.read()).toEqual(beforeEvents)
    }
    expect(service.read().tasks[taskId]).toEqual(completed)
    const reopenReason = '资源已更新需重验'
    service.reopen(mainCaller, { taskId, reason: reopenReason })
    const afterEvents = store.read()
    expect(afterEvents.slice(0, -1)).toEqual(beforeEvents)
    const last = afterEvents[afterEvents.length - 1]
    expect(last).toMatchObject({ type: 'task/reopened', taskId })
    expect(last).toMatchObject({ reason: reopenReason, actor: mainActor })
    const reopened = service.read().tasks[taskId]
    expect(reopened).toMatchObject({ done: false, staleDone: true })
    expect(reopened.completion).toEqual(completed.completion)
    expect(reopened.staleReasons).toContain('reopened')
    expect(reopened.evidence).toHaveLength(1)
    expect(reopened.history.filter((event) => event.type === 'task/reopened')).toHaveLength(1)
  })
})
