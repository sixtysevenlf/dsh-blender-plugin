import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createTaskLedgerService,
  LedgerServiceError,
} from '../../../../src/modeling/tasks/service.js'
import { openLedgerStore } from '../../../../src/modeling/tasks/store.js'
import type {
  AcceptanceVersion,
  EvidenceRecord,
  ResourceStamp,
} from '../../../../src/modeling/tasks/types.js'

const FROZEN_AT = 1_760_000_000_000
const main = { id: 'main-1', role: 'main' } as const
const subActor = { id: 'sub-1', role: 'sub' } as const
const sub = { id: 'sub-1', role: 'sub', parentId: 'main-1' } as const
const METHODS =
  'assign createTask read recordCompletion reopen reportBlocked reportNeedsRecovery reportProgress reviseAcceptance submitEvidence'
const ALLOWED = new Set(
  'acceptance-version resource-revision resource-unavailable rule-version evidence-missing coverage-incomplete reopened blocked needs-recovery children-not-fresh not-completed'.split(
    ' ',
  ),
)

interface ProviderState {
  archive: Map<string, EvidenceRecord>
  resources: Map<string, ResourceStamp>
  rules: Map<string, string>
}
interface RecoveryProof {
  taskId: string
  failureEventId: string
  receiptId: string
}
type RecoveryVerifier = (taskId: string, failureEventId: string) => RecoveryProof | undefined
interface Ctx {
  store: ReturnType<typeof openLedgerStore>
  svc: ReturnType<typeof createTaskLedgerService>
  state: ProviderState
}
type CompletionError = LedgerServiceError & {
  blockers: Array<{ taskId: string; reasons: string[] }>
}

const rid = (n: number) => n.toString(16).padStart(8, '0') + '-0000-4000-8000-000000000000'
const sha = (ch: string) => ch.repeat(64)
const NODES = [
  ['car', null, true],
  ['chassis', 'car', true],
  ['hood', 'chassis', true],
  ['trunk', 'chassis', true],
  ['trim', 'car', false],
  ['stripe', 'trim', true],
] as const
type NodeId = (typeof NODES)[number][0]
const R = Object.fromEntries(NODES.map(([n], i) => [n, rid(i + 1)])) as Record<NodeId, string>
const ev = (taskId: string) => 'ev-' + taskId

const stores: Array<ReturnType<typeof openLedgerStore>> = []
const archiveKey = (taskId: string, evidenceId: string) => taskId + ':' + evidenceId
const ruleKey = (taskId: string, kind: string) => taskId + ':' + kind

function setup(onResource?: (id: string) => void, verifiedRecovery?: RecoveryVerifier): Ctx {
  const store = openLedgerStore(':memory:')
  stores.push(store)
  const state: ProviderState = { archive: new Map(), resources: new Map(), rules: new Map() }
  const provider = {
    resolveEvidence: (taskId: string, id: string) => state.archive.get(archiveKey(taskId, id)),
    currentResource: (id: string) => {
      onResource?.(id)
      return state.resources.get(id)
    },
    currentRuleVersion: (taskId: string, kind: string) => state.rules.get(ruleKey(taskId, kind)),
    ...(verifiedRecovery ? { verifiedRecovery } : {}),
  }
  return { store, svc: createTaskLedgerService(store, provider), state }
}

const acceptance = (version: number): AcceptanceVersion => ({
  version,
  criteria: ['水密闭合'],
  source: version === 1 ? 'user-request' : 'main-decision',
  reason: version === 1 ? '用户交付要求' : '按新条件重验',
  parentVersion: version === 1 ? null : version - 1,
})

function tree(onResource?: (id: string) => void, verifiedRecovery?: RecoveryVerifier): Ctx {
  const ctx = setup(onResource, verifiedRecovery)
  NODES.forEach(([taskId, parentTaskId, required], order) => {
    ctx.svc.createTask(main, {
      taskId,
      parentTaskId,
      order,
      title: taskId,
      required,
      acceptance: acceptance(1),
    })
    ctx.state.rules.set(ruleKey(taskId, 'observation'), 'rv1')
  })
  return ctx
}

const S = (id: string, revision: number, kind: ResourceStamp['kind'] = 'mesh', generation = 0) =>
  ({ resourceId: id, revision, kind, generation }) as ResourceStamp
const BASE = { kind: 'observation', digest: sha('a'), ruleVersion: 'rv1', coverage: 'complete' }
const E = (id: string, resources: ResourceStamp[], o: Partial<EvidenceRecord> = {}) =>
  ({ ...BASE, id, ref: 'obs:' + id, acceptanceVersion: 1, resources, ...o }) as EvidenceRecord

function give(ctx: Ctx, taskId: NodeId, id = ev(taskId), o: Partial<EvidenceRecord> = {}) {
  const stamp = S(R[taskId], 1)
  ctx.state.resources.set(R[taskId], stamp)
  const record = E(id, [stamp], o)
  ctx.state.archive.set(archiveKey(taskId, record.id), record)
  ctx.svc.submitEvidence(main, { taskId, evidence: record })
  return record
}

function provide(ctx: Ctx, ...nodes: NodeId[]): void {
  for (const node of nodes) give(ctx, node)
}

function complete(ctx: Ctx, taskId: NodeId, evidenceIds: string[], acceptanceVersion = 1): void {
  ctx.svc.recordCompletion(main, { taskId, acceptanceVersion, evidenceIds })
}

function completedTree(verifiedRecovery?: RecoveryVerifier): Ctx {
  const ctx = tree(undefined, verifiedRecovery)
  provide(ctx, 'car', 'chassis', 'hood', 'trunk', 'trim', 'stripe')
  complete(ctx, 'hood', [ev('hood')])
  complete(ctx, 'trunk', [ev('trunk')])
  complete(ctx, 'chassis', [ev('chassis')])
  complete(ctx, 'car', [ev('car')])
  return ctx
}

function captureError(run: () => void): unknown {
  try {
    run()
  } catch (error) {
    return error
  }
  return undefined
}

function lastNeedsRecoveryId(ctx: Ctx): string {
  const event = ctx.store.read().at(-1)
  expect(event).toBeDefined()
  expect(event).toMatchObject({ type: 'task/needs-recovery' })
  if (!event || event.type !== 'task/needs-recovery') {
    throw new Error('missing task/needs-recovery event')
  }
  return event.id
}

function expectRejection(ctx: Ctx, run: () => void): LedgerServiceError {
  const before = ctx.store.read()
  const caught = captureError(run)
  expect(caught).toBeInstanceOf(LedgerServiceError)
  expect(ctx.store.read()).toEqual(before)
  return caught as LedgerServiceError
}

function rejectCompletion(
  ctx: Ctx,
  run: () => void,
  expected: Array<[string, string]>,
): CompletionError {
  const error = expectRejection(ctx, run) as CompletionError
  expect(Array.isArray(error.blockers), 'blockers must be an array').toBe(true)
  for (const blocker of error.blockers) {
    expect(blocker.reasons.length).toBeGreaterThan(0)
    for (const reason of blocker.reasons) expect(ALLOWED.has(reason), reason).toBe(true)
  }
  for (const [taskId, reason] of expected) {
    const found = error.blockers.find((blocker) => blocker.taskId === taskId)
    expect(found, taskId + ' in ' + JSON.stringify(error.blockers)).toBeDefined()
    expect(found?.reasons).toContain(reason)
  }
  return error
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(FROZEN_AT)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const store of stores.splice(0)) store.close()
})

describe('递归父任务汇总、阻塞与恢复状态约束', () => {
  it('自身缺证据、旧验收版本与错卡完成被拒并指出问题节点和原因', () => {
    let ctx = tree()
    provide(ctx, 'hood', 'trunk', 'chassis')
    complete(ctx, 'hood', [ev('hood')])
    complete(ctx, 'trunk', [ev('trunk')])
    complete(ctx, 'chassis', [ev('chassis')])
    rejectCompletion(ctx, () => complete(ctx, 'car', [ev('car')]), [['car', 'evidence-missing']])

    ctx = tree()
    give(ctx, 'hood')
    ctx.svc.reviseAcceptance(main, { taskId: 'hood', acceptance: acceptance(2) })
    rejectCompletion(ctx, () => complete(ctx, 'hood', [ev('hood')], 2), [
      ['hood', 'acceptance-version'],
    ])

    ctx = tree()
    provide(ctx, 'hood', 'trunk')
    rejectCompletion(ctx, () => complete(ctx, 'hood', [ev('trunk')]), [
      ['hood', 'evidence-missing'],
    ])
  })

  it('未完成必需叶子或仅部分必需子卡完成时父级被拒并指向具体节点', () => {
    const ctx = tree()
    provide(ctx, 'car', 'chassis', 'hood', 'trunk')
    complete(ctx, 'hood', [ev('hood')])
    let error = rejectCompletion(ctx, () => complete(ctx, 'chassis', [ev('chassis')]), [
      ['chassis', 'children-not-fresh'],
      ['trunk', 'not-completed'],
    ])
    expect(error.blockers.map((blocker) => blocker.taskId)).not.toContain('hood')
    error = rejectCompletion(ctx, () => complete(ctx, 'car', [ev('car')]), [
      ['car', 'children-not-fresh'],
      ['trunk', 'not-completed'],
    ])
    expect(error.blockers.map((blocker) => blocker.taskId)).not.toContain('hood')
  })

  it('blocked 与 needs-recovery 即使已有完成历史和有效证据也不放行', () => {
    const blocked = completedTree()
    expect(blocked.svc.read().tasks.car).toMatchObject({ done: true, staleDone: false })
    blocked.svc.reportBlocked(main, { taskId: 'hood', reason: '缺引用', dependsOn: ['trunk'] })
    let ledger = blocked.svc.read()
    expect(ledger.tasks.hood).toMatchObject({ done: false, staleDone: true })
    expect(ledger.tasks.hood.completion).not.toBeNull()
    expect(ledger.tasks.hood.evidence[0]).toMatchObject({ fresh: true })
    rejectCompletion(blocked, () => complete(blocked, 'hood', [ev('hood')]), [['hood', 'blocked']])
    rejectCompletion(blocked, () => complete(blocked, 'chassis', [ev('chassis')]), [
      ['chassis', 'children-not-fresh'],
      ['hood', 'blocked'],
    ])

    const pending = completedTree()
    pending.svc.reportNeedsRecovery(main, { taskId: 'hood', reason: '拓扑损坏' })
    ledger = pending.svc.read()
    expect(ledger.tasks.hood).toMatchObject({ done: false, staleDone: true, needsRecovery: true })
    expect(ledger.tasks.hood.completion).not.toBeNull()
    expect(ledger.tasks.hood.evidence[0]).toMatchObject({ fresh: true })
    rejectCompletion(pending, () => complete(pending, 'chassis', [ev('chassis')]), [
      ['chassis', 'children-not-fresh'],
      ['hood', 'needs-recovery'],
    ])
    pending.svc.reportProgress(main, { taskId: 'hood', note: '继续修复' })
    rejectCompletion(pending, () => complete(pending, 'hood', [ev('hood')]), [
      ['hood', 'needs-recovery'],
    ])
    give(pending, 'hood', 'ev-hood-2', { digest: sha('b') })
    rejectCompletion(pending, () => complete(pending, 'hood', ['ev-hood-2']), [
      ['hood', 'needs-recovery'],
    ])
    expect(pending.svc.read().tasks.hood.needsRecovery).toBe(true)
  })

  it('递归汇总、重开失效、补证恢复以及可选分支自身约束', () => {
    const ctx = tree()
    provide(ctx, 'car', 'chassis', 'hood', 'trunk', 'trim')
    complete(ctx, 'hood', [ev('hood')])
    complete(ctx, 'trunk', [ev('trunk')])
    complete(ctx, 'chassis', [ev('chassis')])
    complete(ctx, 'car', [ev('car')])
    let ledger = ctx.svc.read()
    expect(ledger.tasks.car).toMatchObject({ done: true, staleDone: false })
    expect(ledger.tasks.trim).toMatchObject({ done: false })
    rejectCompletion(ctx, () => complete(ctx, 'trim', [ev('trim')]), [
      ['trim', 'children-not-fresh'],
      ['stripe', 'not-completed'],
    ])
    rejectCompletion(ctx, () => complete(ctx, 'stripe', [ev('trim')]), [
      ['stripe', 'evidence-missing'],
    ])
    give(ctx, 'stripe')
    complete(ctx, 'stripe', [ev('stripe')])
    complete(ctx, 'trim', [ev('trim')])
    ledger = ctx.svc.read()
    expect(ledger.tasks.trim).toMatchObject({ done: true })
    expect(ledger.tasks.car).toMatchObject({ done: true })

    const before = ctx.store.read()
    ctx.svc.reopen(main, { taskId: 'hood', reason: '需补证' })
    ledger = ctx.svc.read()
    expect(ledger.tasks.hood).toMatchObject({ done: false, staleDone: true })
    expect(ledger.tasks.hood.completion).not.toBeNull()
    expect(ledger.tasks.hood.evidence[0].staleReasons).toContain('reopened')
    expect(ledger.tasks.chassis).toMatchObject({ done: false, staleDone: true })
    expect(ledger.tasks.chassis.staleReasons).toContain('children-not-fresh')
    expect(ledger.tasks.car).toMatchObject({ done: false, staleDone: true })
    expect(ledger.tasks.car.staleReasons).toContain('children-not-fresh')
    expect(ledger.tasks.trim).toMatchObject({ done: true })
    expect(ctx.store.read().slice(0, before.length)).toEqual(before)

    rejectCompletion(ctx, () => complete(ctx, 'hood', [ev('hood')]), [['hood', 'reopened']])
    rejectCompletion(ctx, () => complete(ctx, 'chassis', [ev('chassis')]), [
      ['chassis', 'children-not-fresh'],
      ['hood', 'reopened'],
    ])
    rejectCompletion(ctx, () => complete(ctx, 'car', [ev('car')]), [
      ['car', 'children-not-fresh'],
      ['hood', 'reopened'],
    ])

    give(ctx, 'hood', 'ev-hood-2', { digest: sha('b') })
    ledger = ctx.svc.read()
    expect(ledger.tasks.hood).toMatchObject({ done: false, staleDone: true })
    expect(ledger.tasks.hood.evidence.find((e) => e.id === 'ev-hood-2')?.fresh).toBe(true)
    rejectCompletion(ctx, () => complete(ctx, 'chassis', [ev('chassis')]), [
      ['chassis', 'children-not-fresh'],
      ['hood', 'reopened'],
    ])
    complete(ctx, 'hood', ['ev-hood-2'])
    complete(ctx, 'chassis', [ev('chassis')])
    complete(ctx, 'car', [ev('car')])
    ledger = ctx.svc.read()
    expect(ledger.tasks.hood).toMatchObject({ done: true, staleDone: false })
    expect(ledger.tasks.chassis).toMatchObject({ done: true, staleDone: false })
    expect(ledger.tasks.car).toMatchObject({ done: true, staleDone: false })
    const events = ctx.store.read()
    expect(events.filter((e) => e.type === 'task/accepted' && e.taskId === 'hood')).toHaveLength(2)
    expect(events.filter((e) => e.type === 'task/reopened')).toMatchObject([{ reason: '需补证' }])
    const submitted = events.filter((e) => e.type === 'evidence/submitted')
    expect(submitted.some((e) => e.evidence.id === 'ev-hood')).toBe(true)
    expect(submitted.some((e) => e.evidence.id === 'ev-hood-2')).toBe(true)
  })

  it('仅 provider 更新或移除深层必需资源时父级完成前重新取证并拒绝', () => {
    const modes: Array<[string, (ctx: Ctx) => void]> = [
      ['resource-revision', (ctx) => ctx.state.resources.set(R.hood, S(R.hood, 2))],
      ['resource-unavailable', (ctx) => ctx.state.resources.delete(R.hood)],
    ]
    for (const [reason, mutate] of modes) {
      const ctx = completedTree()
      expect(ctx.svc.read().tasks.car, reason).toMatchObject({ done: true, staleDone: false })
      const before = ctx.store.read()
      mutate(ctx)
      rejectCompletion(ctx, () => complete(ctx, 'car', [ev('car')]), [
        ['car', 'children-not-fresh'],
        ['hood', reason],
      ])
      rejectCompletion(ctx, () => complete(ctx, 'chassis', [ev('chassis')]), [
        ['chassis', 'children-not-fresh'],
        ['hood', reason],
      ])
      expect(ctx.store.read()).toEqual(before)
    }
  })

  it('直接服务入口拒绝无独立证明提交与改验收后旧证，未指派 sub 留审计且方法表不变', () => {
    const ctx = tree()
    expect(Object.keys(ctx.svc).sort().join(' ')).toBe(METHODS)
    const unproven = E(ev('hood'), [S(R.hood, 1)])
    ctx.state.resources.set(R.hood, S(R.hood, 1))
    expectRejection(ctx, () => ctx.svc.submitEvidence(main, { taskId: 'hood', evidence: unproven }))
    const tampered = E(ev('hood'), [S(R.hood, 1)])
    ctx.state.archive.set(archiveKey('hood', tampered.id), { ...tampered, digest: sha('f') })
    expectRejection(ctx, () => ctx.svc.submitEvidence(main, { taskId: 'hood', evidence: tampered }))

    give(ctx, 'hood')
    ctx.svc.reviseAcceptance(main, { taskId: 'hood', acceptance: acceptance(2) })
    rejectCompletion(ctx, () => complete(ctx, 'hood', [ev('hood')], 2), [
      ['hood', 'acceptance-version'],
    ])
    const oldVersion = E('ev-old', [S(R.hood, 1)], { acceptanceVersion: 1 })
    ctx.state.archive.set(archiveKey('hood', oldVersion.id), oldVersion)
    expectRejection(ctx, () =>
      ctx.svc.submitEvidence(main, { taskId: 'hood', evidence: oldVersion }),
    )

    const audited = tree()
    const subEvidence = E(ev('hood'), [S(R.hood, 1)])
    audited.state.resources.set(R.hood, S(R.hood, 1))
    audited.state.archive.set(archiveKey('hood', subEvidence.id), subEvidence)
    const before = audited.store.read()
    const subError = captureError(() =>
      audited.svc.submitEvidence(sub, { taskId: 'hood', evidence: subEvidence }),
    )
    expect(subError).toBeInstanceOf(LedgerServiceError)
    expect((subError as LedgerServiceError).code).toBe('not-assigned')
    const after = audited.store.read()
    expect(after).toHaveLength(before.length + 1)
    expect(after.slice(0, -1)).toEqual(before)
    expect(after[after.length - 1]).toMatchObject({
      type: 'attempt/rejected',
      taskId: 'hood',
      attempted: 'submitEvidence',
      actor: subActor,
    })
    expect(audited.svc.read().tasks.hood.evidence).toEqual([])
  })

  it('事务开始前被同库改派的旧 sub 证据提交被拒并留审计', () => {
    const ctx = tree()
    ctx.svc.assign(main, { taskId: 'hood', assignee: subActor })
    const otherSub = { id: 'sub-2', role: 'sub' } as const
    const otherMain = createTaskLedgerService(ctx.store)
    const record = E(ev('hood'), [S(R.hood, 1)])
    ctx.state.resources.set(R.hood, S(R.hood, 1))
    ctx.state.archive.set(archiveKey('hood', record.id), record)
    const original = ctx.store.transaction.bind(ctx.store)
    const spy = vi.spyOn(ctx.store, 'transaction').mockImplementationOnce((run) => {
      otherMain.assign(main, { taskId: 'hood', assignee: otherSub })
      return original(run)
    })
    const error = captureError(() =>
      ctx.svc.submitEvidence(sub, { taskId: 'hood', evidence: record }),
    )
    expect(spy).toHaveBeenCalledTimes(1)
    expect(error).toBeInstanceOf(LedgerServiceError)
    expect((error as LedgerServiceError).code).toBe('not-assigned')
    const events = ctx.store.read()
    expect(events.some((event) => event.type === 'evidence/submitted')).toBe(false)
    expect(ctx.svc.read().tasks.hood.assignee).toEqual(otherSub)
    expect(events.at(-1)).toMatchObject({
      type: 'attempt/rejected',
      taskId: 'hood',
      attempted: 'submitEvidence',
      actor: subActor,
    })
  })

  it('完成事务内 provider 回调改写 evidenceIds 时落账仍使用原快照', () => {
    let target: string[] | null = null
    const ctx = tree(() => {
      if (target) target[0] = 'ev-mutated'
    })
    give(ctx, 'hood')
    target = [ev('hood')]
    complete(ctx, 'hood', target)
    expect(target[0]).toBe('ev-mutated')
    const accepted = ctx.store.read().filter((event) => event.type === 'task/accepted')
    expect(accepted).toHaveLength(1)
    expect(accepted).toMatchObject([
      { taskId: 'hood', acceptanceVersion: 1, evidenceIds: [ev('hood')] },
    ])
    expect(ctx.svc.read().tasks.hood).toMatchObject({ done: true, staleDone: false })
  })

  it('无 provider 读取把完整资源证据判 resource-unavailable，拒绝本卡与父级再完成且 provider 入口仍 fresh', () => {
    const ctx = completedTree()
    const history = ctx.store.read()
    const legacy = createTaskLedgerService(ctx.store)
    const stale = legacy.read()
    const hoodEvidence = stale.tasks.hood.evidence.find((item) => item.id === ev('hood'))
    expect(stale.tasks.hood).toMatchObject({ done: false, staleDone: true })
    expect(stale.tasks.hood.completion).not.toBeNull()
    expect(hoodEvidence).toMatchObject({ fresh: false })
    expect(hoodEvidence?.staleReasons).toContain('resource-unavailable')
    expect(stale.tasks.chassis).toMatchObject({ done: false, staleDone: true })
    expect(stale.tasks.car).toMatchObject({ done: false, staleDone: true })
    expect(stale.events).toEqual(history)
    expectRejection(ctx, () =>
      legacy.recordCompletion(main, {
        taskId: 'hood',
        acceptanceVersion: 1,
        evidenceIds: [ev('hood')],
      }),
    )
    expectRejection(ctx, () =>
      legacy.recordCompletion(main, {
        taskId: 'chassis',
        acceptanceVersion: 1,
        evidenceIds: [ev('chassis')],
      }),
    )
    expect(ctx.store.read()).toEqual(history)
    const fresh = ctx.svc.read()
    expect(fresh.tasks.hood).toMatchObject({ done: true, staleDone: false })
    expect(fresh.tasks.hood.evidence.find((item) => item.id === ev('hood'))?.fresh).toBe(true)
    expect(fresh.tasks.chassis).toMatchObject({ done: true, staleDone: false })
    expect(fresh.tasks.car).toMatchObject({ done: true, staleDone: false })
  })

  it('无 provider 读取把仅带 coverage 或仅非空 resources 的证据判 resource-unavailable', () => {
    const cases: Array<[string, Partial<EvidenceRecord>]> = [
      ['带 coverage', { coverage: 'complete' }],
      ['非空 resources', { resources: [S(R.hood, 1)] }],
    ]
    for (const [name, overrides] of cases) {
      const ctx = tree()
      const legacy = createTaskLedgerService(ctx.store)
      const record: EvidenceRecord = {
        id: ev('hood'),
        kind: 'observation',
        ref: 'obs:legacy',
        digest: 'sha256:abc123',
        resources: [],
        ruleVersion: 'rv1',
        acceptanceVersion: 1,
        ...overrides,
      }
      legacy.submitEvidence(main, { taskId: 'hood', evidence: record })
      const stale = legacy.read()
      expect(stale.tasks.hood.evidence[0], name).toMatchObject({ fresh: false })
      expect(stale.tasks.hood.evidence[0].staleReasons, name).toContain('resource-unavailable')
      expect(() =>
        legacy.recordCompletion(main, {
          taskId: 'hood',
          acceptanceVersion: 1,
          evidenceIds: [record.id],
        }),
      ).toThrow(LedgerServiceError)
    }
  })

  it('合法预存恢复回执重开清待恢复但不立即完成，旧证拒绝，补证再验收且旧回执不清二次故障', () => {
    const calls: Array<[string, string]> = []
    const ctx = completedTree((taskId, failureEventId) => {
      calls.push([taskId, failureEventId])
      return proof
    })
    ctx.svc.assign(main, { taskId: 'hood', assignee: subActor })
    ctx.svc.reportNeedsRecovery(main, { taskId: 'hood', reason: '故障一' })
    const failureId1 = lastNeedsRecoveryId(ctx)
    const proof: RecoveryProof = {
      taskId: 'hood',
      failureEventId: failureId1,
      receiptId: 'receipt-1',
    }
    const subError = captureError(() => ctx.svc.reopen(sub, { taskId: 'hood', reason: 'sub 重开' }))
    expect(subError).toBeInstanceOf(LedgerServiceError)
    expect((subError as LedgerServiceError).code).toBe('forbidden')
    expect(calls).toEqual([])
    expect(ctx.store.read().at(-1)).toMatchObject({
      type: 'attempt/rejected',
      taskId: 'hood',
      attempted: 'reopen',
      actor: subActor,
    })
    ctx.svc.reopen(main, { taskId: 'hood', reason: '恢复重开' })
    expect(calls).toEqual([['hood', failureId1]])
    const reopened = ctx.store.read().filter((event) => event.type === 'task/reopened')
    expect(reopened).toHaveLength(1)
    expect(reopened[0]).toMatchObject({
      taskId: 'hood',
      recovery: { failureEventId: failureId1, receiptId: 'receipt-1' },
    })
    let ledger = ctx.svc.read()
    expect(ledger.tasks.hood).toMatchObject({
      needsRecovery: false,
      done: false,
      staleDone: true,
    })
    expect(ledger.tasks.hood.completion).not.toBeNull()
    expect(ledger.tasks.hood.evidence.find((item) => item.id === ev('hood'))?.fresh).toBe(false)
    expectRejection(ctx, () => complete(ctx, 'hood', [ev('hood')]))
    const hood2 = E('ev-hood-2', [S(R.hood, 1)], { digest: sha('b') })
    ctx.state.archive.set(archiveKey('hood', hood2.id), hood2)
    ctx.svc.submitEvidence(sub, { taskId: 'hood', evidence: hood2 })
    complete(ctx, 'hood', ['ev-hood-2'])
    ledger = ctx.svc.read()
    expect(ledger.tasks.hood).toMatchObject({ done: true, staleDone: false, needsRecovery: false })
    expect(ledger.tasks.hood.evidence.map((item) => item.id)).toEqual([ev('hood'), 'ev-hood-2'])
    ctx.svc.reportNeedsRecovery(main, { taskId: 'hood', reason: '故障二' })
    const failureId2 = lastNeedsRecoveryId(ctx)
    ctx.svc.reopen(main, { taskId: 'hood', reason: '再次重开' })
    expect(calls).toEqual([
      ['hood', failureId1],
      ['hood', failureId2],
    ])
    const allReopened = ctx.store.read().filter((event) => event.type === 'task/reopened')
    expect(allReopened).toHaveLength(2)
    expect(allReopened[1]).not.toHaveProperty('recovery')
    ledger = ctx.svc.read()
    expect(ledger.tasks.hood.needsRecovery).toBe(true)
  })

  it('无有效预存证明时仅普通重开并保持 needsRecovery，未待恢复不查询提供者', () => {
    const idleCalls: string[] = []
    const idle = tree(undefined, (taskId) => {
      idleCalls.push(taskId)
      return undefined
    })
    idle.svc.reopen(main, { taskId: 'hood', reason: '普通重开' })
    expect(idleCalls).toEqual([])

    const missing = tree()
    missing.svc.reportNeedsRecovery(main, { taskId: 'hood', reason: '故障' })
    missing.svc.reopen(main, { taskId: 'hood', reason: '普通重开' })
    expect(missing.store.read().at(-1)).not.toHaveProperty('recovery')
    expect(missing.svc.read().tasks.hood.needsRecovery).toBe(true)

    const modes = ['无效回执', '过时故障', '跨卡回执', '提供者异常'] as const
    for (const mode of modes) {
      const calls: string[] = []
      const ctx = tree(undefined, (taskId, failureEventId) => {
        calls.push(taskId + ':' + failureEventId)
        if (mode === '提供者异常') throw new Error('provider down')
        if (mode === '无效回执') return { taskId: 'hood', failureEventId, receiptId: 'bad receipt' }
        if (mode === '过时故障') return { taskId: 'hood', failureEventId: 'stale', receiptId: 'r1' }
        return { taskId: 'chassis', failureEventId, receiptId: 'receipt-1' }
      })
      ctx.svc.reportNeedsRecovery(main, { taskId: 'hood', reason: '故障' })
      const failureId = lastNeedsRecoveryId(ctx)
      ctx.svc.reopen(main, { taskId: 'hood', reason: '普通重开' })
      expect(calls, mode).toEqual(['hood:' + failureId])
      const reopened = ctx.store.read().filter((event) => event.type === 'task/reopened')
      expect(reopened, mode).toHaveLength(1)
      expect(reopened[0], mode).not.toHaveProperty('recovery')
      expect(ctx.svc.read().tasks.hood.needsRecovery, mode).toBe(true)
    }
  })

  it('reopen 载荷携带 recovery、failureEventId 或 receiptId 被拒且不写业务事件', () => {
    const ctx = tree()
    ctx.svc.reportNeedsRecovery(main, { taskId: 'hood', reason: '故障' })
    const before = ctx.store.read()
    const payloads = [
      { taskId: 'hood', reason: '重开', recovery: { failureEventId: 'x', receiptId: 'r' } },
      { taskId: 'hood', reason: '重开', failureEventId: 'x' },
      { taskId: 'hood', reason: '重开', receiptId: 'r' },
    ]
    for (const payload of payloads) {
      expect(captureError(() => ctx.svc.reopen(main, payload))).toBeInstanceOf(LedgerServiceError)
    }
    expect(ctx.store.read()).toEqual(before)
  })
})
