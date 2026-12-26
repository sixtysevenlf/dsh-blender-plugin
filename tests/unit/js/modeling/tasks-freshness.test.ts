import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEvidenceLedger } from '../../../../src/modeling/tasks/evidence.js'
import type { RevisionProvider } from '../../../../src/modeling/tasks/freshness.js'
import {
  createTaskLedgerService,
  type LedgerCaller,
  type TaskLedgerService,
} from '../../../../src/modeling/tasks/service.js'
import { openLedgerStore, type LedgerStore } from '../../../../src/modeling/tasks/store.js'
import type {
  AcceptanceVersion,
  Actor,
  EvidenceRecord,
  ResourceKind,
  ResourceStamp,
} from '../../../../src/modeling/tasks/types.js'

const FROZEN_AT = 1_760_000_000_000
const subActor: Actor = { id: 'sub-1', role: 'sub' }
const mainCaller: LedgerCaller = { id: 'main-1', role: 'main' }
const subCaller: LedgerCaller = { id: 'sub-1', role: 'sub', parentId: 'main-1' }
const otherSubCaller: LedgerCaller = { id: 'sub-2', role: 'sub', parentId: 'main-1' }

const rid = (n: number) => n.toString(16).padStart(8, '0') + '-0000-4000-8000-000000000000'
const eid = (n: number) => 'e' + n.toString(16).padStart(7, '0') + '-0000-4000-8000-000000000000'
const sha = (ch: string) => ch.repeat(64)
const R = { wheel: rid(1), body: rid(2), other: rid(3), shared: rid(4), a: rid(5), b: rid(6) }
const METHODS =
  'assign createTask read recordCompletion reopen reportBlocked reportNeedsRecovery reportProgress reviseAcceptance submitEvidence'

type EquivFn = (o: ResourceStamp, c: ResourceStamp) => boolean

interface ProviderState {
  archive: Map<string, EvidenceRecord>
  resources: Map<string, ResourceStamp>
  rules: Map<string, string>
  calls: Map<string, number>
  throwResource: boolean
  equivCalls: Array<[ResourceStamp, ResourceStamp]>
}

interface Fixture {
  store: LedgerStore
  service: TaskLedgerService
  state: ProviderState
}

const roots: string[] = []
const stores: LedgerStore[] = []
const archiveKey = (taskId: string, evidenceId: string) => taskId + ':' + evidenceId
const ruleKey = (taskId: string, kind: string) => taskId + ':' + kind
const cloneStamp = (stamp: ResourceStamp): ResourceStamp => ({ ...stamp })
const cloneEvidence = (record: EvidenceRecord): EvidenceRecord => ({
  ...record,
  resources: record.resources.map(cloneStamp),
})

function createProvider(equivalent?: EquivFn) {
  const state: ProviderState = {
    archive: new Map(),
    resources: new Map(),
    rules: new Map(),
    calls: new Map(),
    throwResource: false,
    equivCalls: [],
  }
  const provider: RevisionProvider = {
    resolveEvidence: (taskId, evidenceId) => {
      const found = state.archive.get(archiveKey(taskId, evidenceId))
      return found ? cloneEvidence(found) : undefined
    },
    currentResource: (resourceId) => {
      state.calls.set(resourceId, (state.calls.get(resourceId) ?? 0) + 1)
      if (state.throwResource) throw new Error('revision provider unavailable')
      const found = state.resources.get(resourceId)
      return found ? cloneStamp(found) : undefined
    },
    currentRuleVersion: (taskId, kind) => state.rules.get(ruleKey(taskId, kind)),
    ...(equivalent
      ? {
          isEquivalent: (observed: ResourceStamp, current: ResourceStamp) => {
            state.equivCalls.push([cloneStamp(observed), cloneStamp(current)])
            return equivalent(observed, current)
          },
        }
      : {}),
  }
  return { provider, state }
}

function setupMemory(equivalent?: EquivFn): Fixture {
  const store = openLedgerStore(':memory:')
  stores.push(store)
  const { provider, state } = createProvider(equivalent)
  return { store, service: createEvidenceLedger(store, provider), state }
}

const acceptance = (version: number): AcceptanceVersion => ({
  version,
  criteria: ['水密闭合'],
  source: version === 1 ? 'user-request' : 'main-decision',
  reason: version === 1 ? '用户交付要求' : '按新条件重验',
  parentVersion: version === 1 ? null : version - 1,
})

function createTask(
  ctx: Fixture,
  taskId: string,
  parentTaskId: string | null = null,
  order = 0,
): void {
  const version1 = acceptance(1)
  ctx.service.createTask(mainCaller, {
    taskId,
    parentTaskId,
    order,
    title: taskId,
    required: true,
    acceptance: version1,
  })
  ctx.state.rules.set(ruleKey(taskId, 'observation'), 'rules-v1')
}

const S = (
  resourceId: string,
  revision: number,
  kind: ResourceKind = 'mesh',
  generation = 0,
): ResourceStamp => ({ resourceId, revision, kind, generation })

const evidenceBase = {
  kind: 'observation',
  ruleVersion: 'rules-v1',
  acceptanceVersion: 1,
  coverage: 'complete',
} as const

const E = (
  id: string,
  resources: ResourceStamp[],
  overrides: Partial<EvidenceRecord> = {},
): EvidenceRecord => ({
  ...evidenceBase,
  id,
  ref: 'observation:' + id,
  digest: sha('a'),
  resources,
  ...overrides,
})

/** 独立宿主存档由测试显式写入；provider 只读此 Map，不读取调用者提交的载荷。 */
function submitEvidence(
  ctx: Fixture,
  caller: LedgerCaller,
  taskId: string,
  record: EvidenceRecord,
  archived: EvidenceRecord | null = record,
): void {
  if (archived) ctx.state.archive.set(archiveKey(taskId, record.id), cloneEvidence(archived))
  ctx.service.submitEvidence(caller, { taskId, evidence: record })
}

function complete(
  ctx: Fixture,
  taskId: string,
  evidenceIds: string[],
  acceptanceVersion = 1,
): void {
  ctx.service.recordCompletion(mainCaller, { taskId, acceptanceVersion, evidenceIds })
}

function expectRejectedWithoutWrite(store: LedgerStore, run: () => void): void {
  const before = store.read()
  expect(run).toThrow()
  expect(store.read()).toEqual(before)
}

function expectAuditedRejection(
  store: LedgerStore,
  run: () => void,
  expected: { taskId: string; attempted: string; actor: Actor },
): void {
  const before = store.read()
  expect(run).toThrow()
  const after = store.read()
  expect(after).toHaveLength(before.length + 1)
  expect(after.slice(0, -1)).toEqual(before)
  expect(after[after.length - 1]).toMatchObject({ type: 'attempt/rejected', ...expected })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(FROZEN_AT)
})

afterEach(() => {
  vi.useRealTimers()
  for (const store of stores.splice(0)) {
    try {
      store.close()
    } catch {
      /* 已关闭 */
    }
  }
  for (const dir of roots.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

describe('证据登记、资源戳核对、过期派生与重开补证', () => {
  it('E5：外部推进依赖后子卡过期、拒绝父完成，重开补证再验收后可完成', () => {
    const ctx = setupMemory()
    const { store, service, state } = ctx
    expect(Object.keys(service).sort().join(' ')).toBe(METHODS)
    createTask(ctx, 'car')
    createTask(ctx, 'wheel', 'car', 1)
    service.assign(mainCaller, { taskId: 'wheel', assignee: subActor })
    const wheel1 = E(eid(1), [S(R.wheel, 1)])
    const carEv = E(eid(2), [S(R.body, 1, 'object')])
    state.resources.set(R.wheel, S(R.wheel, 1))
    state.resources.set(R.body, S(R.body, 1, 'object'))
    submitEvidence(ctx, subCaller, 'wheel', wheel1)
    submitEvidence(ctx, mainCaller, 'car', carEv)
    complete(ctx, 'wheel', [wheel1.id])
    let ledger = service.read()
    expect(ledger.tasks.wheel).toMatchObject({ done: true, staleDone: false })
    const prefix = store.read()

    state.resources.set(R.wheel, S(R.wheel, 2))
    ledger = service.read()
    expect(ledger.tasks.wheel).toMatchObject({ done: false, staleDone: true })
    expect(ledger.tasks.wheel.evidence[0]).toMatchObject({ fresh: false })
    expect(ledger.tasks.wheel.evidence[0].staleReasons).toContain('resource-revision')
    expect(ledger.tasks.car.evidence[0]).toMatchObject({ fresh: true })
    expectRejectedWithoutWrite(store, () => complete(ctx, 'car', [carEv.id]))

    service.reopen(mainCaller, { taskId: 'wheel', reason: '资源已更新需重验' })
    ledger = service.read()
    expect(ledger.tasks.wheel).toMatchObject({ done: false, staleDone: true })
    expect(ledger.tasks.wheel.completion).not.toBeNull()
    expect(ledger.tasks.wheel.history).toContainEqual(
      expect.objectContaining({ type: 'task/reopened', reason: '资源已更新需重验' }),
    )
    expectRejectedWithoutWrite(store, () => complete(ctx, 'car', [carEv.id]))

    const wheel2 = E(eid(3), [S(R.wheel, 2)], { digest: sha('b') })
    submitEvidence(ctx, subCaller, 'wheel', wheel2)
    ledger = service.read()
    expect(ledger.tasks.wheel).toMatchObject({ done: false, staleDone: true })
    expect(ledger.tasks.wheel.evidence.map((item) => item.id)).toEqual([wheel1.id, wheel2.id])
    expect(ledger.tasks.wheel.evidence[1]).toMatchObject({ fresh: true })
    expectRejectedWithoutWrite(store, () => complete(ctx, 'car', [carEv.id]))

    complete(ctx, 'wheel', [wheel2.id])
    expect(service.read().tasks.wheel).toMatchObject({ done: true, staleDone: false })
    complete(ctx, 'car', [carEv.id])
    ledger = service.read()
    expect(ledger.tasks.car).toMatchObject({ done: true, staleDone: false })
    const events = store.read()
    expect(events.slice(0, prefix.length)).toEqual(prefix)
    expect(events.every((event) => event.at === FROZEN_AT)).toBe(true)
    expect(events.some((event) => event.type === 'resource/revised')).toBe(false)
  })

  it('多资源与共享依赖：仅相关资源变化过期，同次读取共享资源只查一次', () => {
    const ctx = setupMemory()
    const { service, state } = ctx
    createTask(ctx, 'a')
    createTask(ctx, 'b', null, 1)
    for (const id of [R.shared, R.a, R.b, R.other]) state.resources.set(id, S(id, 1))
    const evA = E(eid(11), [S(R.shared, 1), S(R.a, 1)])
    const evB = E(eid(12), [S(R.shared, 1), S(R.b, 1)])
    submitEvidence(ctx, mainCaller, 'a', evA)
    submitEvidence(ctx, mainCaller, 'b', evB)
    complete(ctx, 'a', [evA.id])
    complete(ctx, 'b', [evB.id])
    state.calls.clear()

    state.resources.set(R.other, S(R.other, 2))
    let ledger = service.read()
    expect(ledger.tasks.a).toMatchObject({ done: true, staleDone: false })
    expect(ledger.tasks.b).toMatchObject({ done: true, staleDone: false })
    expect(state.calls.get(R.shared)).toBe(1)
    expect(state.calls.get(R.a)).toBe(1)
    expect(state.calls.get(R.other)).toBeUndefined()

    state.resources.set(R.a, S(R.a, 2))
    ledger = service.read()
    expect(ledger.tasks.a).toMatchObject({ done: false, staleDone: true })
    expect(ledger.tasks.a.evidence[0].staleReasons).toEqual(['resource-revision'])
    expect(ledger.tasks.b).toMatchObject({ done: true, staleDone: false })
    expect(state.calls.get(R.shared)).toBe(2)

    state.resources.set(R.shared, S(R.shared, 2))
    ledger = service.read()
    expect(state.calls.get(R.shared)).toBe(3)
    expect(ledger.tasks.b).toMatchObject({ done: false, staleDone: true })
    expect(ledger.tasks.b.evidence[0].staleReasons).toEqual(['resource-revision'])
  })

  it('同资源等价修订仅在 provider 显式返回 true 且资源身份一致时恢复新鲜', () => {
    const baseStamp = S(R.wheel, 1)
    const cases: Array<[string, ResourceStamp, EquivFn | undefined, boolean]> = [
      ['显式等价 true', S(R.wheel, 2), () => true, true],
      ['显式等价 false', S(R.wheel, 2), () => false, false],
      ['truthy 1', S(R.wheel, 2), () => 1 as unknown as boolean, false],
      ['truthy 字符串', S(R.wheel, 2), () => 'true' as unknown as boolean, false],
      ['truthy 对象', S(R.wheel, 2), () => ({}) as unknown as boolean, false],
      ['错误代次', S(R.wheel, 2, 'mesh', 1), () => true, false],
      ['错误类别', S(R.wheel, 2, 'object'), () => true, false],
      ['错误 id', S(R.other, 2), () => true, false],
      ['未提供等价判定', S(R.wheel, 2), undefined, false],
    ]
    for (const [name, current, equivalent, fresh] of cases) {
      const ctx = setupMemory(equivalent)
      createTask(ctx, 'task')
      ctx.state.resources.set(R.wheel, S(R.wheel, 1))
      const record = E(eid(20), [baseStamp])
      submitEvidence(ctx, mainCaller, 'task', record)
      complete(ctx, 'task', [record.id])
      ctx.state.resources.set(R.wheel, current)
      const ledger = ctx.service.read()
      expect(ledger.tasks.task, name).toMatchObject({ done: fresh, staleDone: !fresh })
      expect(ledger.tasks.task.evidence[0].fresh, name).toBe(fresh)
      if (fresh) {
        expect(ledger.tasks.task.evidence[0].staleReasons, name).toEqual([])
        expect(ctx.state.equivCalls, name).toContainEqual([baseStamp, S(R.wheel, 2)])
      } else {
        expect(ledger.tasks.task.evidence[0].staleReasons, name).toContain('resource-revision')
      }
    }
  })

  it('规则版本变化、资源消失或 provider 抛错均使证据过期并拒绝再次完成', () => {
    const modes = [
      ['rule', 'rule-version'],
      ['missing', 'resource-unavailable'],
      ['throw', 'resource-unavailable'],
    ] as const
    for (const [mode, reason] of modes) {
      const ctx = setupMemory()
      createTask(ctx, 'task')
      ctx.state.resources.set(R.wheel, S(R.wheel, 1))
      const record = E(eid(30), [S(R.wheel, 1)])
      submitEvidence(ctx, mainCaller, 'task', record)
      complete(ctx, 'task', [record.id])
      if (mode === 'rule') ctx.state.rules.set(ruleKey('task', 'observation'), 'rules-v2')
      else if (mode === 'missing') ctx.state.resources.delete(R.wheel)
      else ctx.state.throwResource = true
      const ledger = ctx.service.read()
      expect(ledger.tasks.task, mode).toMatchObject({ done: false, staleDone: true })
      expect(ledger.tasks.task.evidence[0].fresh, mode).toBe(false)
      expect(ledger.tasks.task.evidence[0].staleReasons, mode).toContain(reason)
      expectRejectedWithoutWrite(ctx.store, () => complete(ctx, 'task', [record.id]))
    }
  })

  it('临时 SQLite 关闭重开：历史保留且失联资源不再新鲜', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dsh-tasks-freshness-'))
    roots.push(dir)
    const file = path.join(dir, 'ledger.db')
    const { provider, state } = createProvider()
    const store1 = openLedgerStore(file)
    stores.push(store1)
    const ctx: Fixture = { store: store1, service: createEvidenceLedger(store1, provider), state }
    createTask(ctx, 'task')
    state.resources.set(R.wheel, S(R.wheel, 1))
    const record = E(eid(40), [S(R.wheel, 1)])
    submitEvidence(ctx, mainCaller, 'task', record)
    complete(ctx, 'task', [record.id])
    const before = store1.read()
    expect(ctx.service.read().tasks.task.done).toBe(true)
    store1.close()

    state.resources.delete(R.wheel)
    const store2 = openLedgerStore(file)
    stores.push(store2)
    const service2 = createEvidenceLedger(store2, provider)
    expect(store2.read()).toEqual(before)
    const ledger = service2.read()
    expect(ledger.tasks.task).toMatchObject({ done: false, staleDone: true })
    expect(ledger.tasks.task.completion).not.toBeNull()
    expect(ledger.tasks.task.evidence[0].staleReasons).toContain('resource-unavailable')
    expect(ledger.tasks.task.history.map((event) => event.type).join(' ')).toBe(
      'task/created evidence/submitted task/accepted',
    )
  })

  it('伪造或未获独立存档证明的证据在登记时拒绝且不写事件', () => {
    const cases: Array<[string, (o: EvidenceRecord) => EvidenceRecord | null]> = [
      ['缺失独立存档', () => null],
      ['回执摘要被改动', (o) => ({ ...o, digest: sha('f') })],
      ['资源向量 revision 被改动', (o) => ({ ...o, resources: [S(R.wheel, 2)] })],
      ['资源向量列表被改动', (o) => ({ ...o, resources: [S(R.wheel, 1), S(R.other, 1)] })],
    ]
    for (const [name, mutate] of cases) {
      const ctx = setupMemory()
      createTask(ctx, 'task')
      ctx.state.resources.set(R.wheel, S(R.wheel, 1))
      ctx.state.resources.set(R.other, S(R.other, 1))
      const original = E(eid(60), [S(R.wheel, 1)])
      expectRejectedWithoutWrite(ctx.store, () =>
        submitEvidence(ctx, mainCaller, 'task', original, mutate(original)),
      )
      expect(ctx.service.read().tasks.task.evidence, name).toEqual([])
      expect(
        ctx.store.read().some((event) => event.type === 'evidence/submitted'),
        name,
      ).toBe(false)
    }
  })

  it('登记后独立证明消失或被篡改时 read 过期且不能再受理', () => {
    const modes: Array<[string, (state: ProviderState, record: EvidenceRecord) => void]> = [
      ['证明消失', (state, record) => state.archive.delete(archiveKey('task', record.id))],
      [
        '证明摘要被篡改',
        (state, record) =>
          state.archive.set(archiveKey('task', record.id), {
            ...cloneEvidence(record),
            digest: sha('f'),
          }),
      ],
      [
        '证明资源向量被篡改',
        (state, record) =>
          state.archive.set(archiveKey('task', record.id), {
            ...cloneEvidence(record),
            resources: [S(R.wheel, 2)],
          }),
      ],
    ]
    for (const [name, tamper] of modes) {
      const ctx = setupMemory()
      createTask(ctx, 'task')
      ctx.state.resources.set(R.wheel, S(R.wheel, 1))
      const record = E(eid(61), [S(R.wheel, 1)])
      submitEvidence(ctx, mainCaller, 'task', record)
      complete(ctx, 'task', [record.id])
      expect(ctx.service.read().tasks.task.done, name).toBe(true)
      tamper(ctx.state, record)
      const ledger = ctx.service.read()
      expect(ledger.tasks.task, name).toMatchObject({ done: false, staleDone: true })
      expect(ledger.tasks.task.evidence[0].fresh, name).toBe(false)
      expect(ledger.tasks.task.evidence[0].staleReasons.length, name).toBeGreaterThan(0)
      expectRejectedWithoutWrite(ctx.store, () => complete(ctx, 'task', [record.id]))
    }
  })

  it('空证据、重复、跨卡或尚未提交（迟交）的证据不能支持完成', () => {
    const ctx = setupMemory()
    createTask(ctx, 'parent')
    createTask(ctx, 'child', 'parent', 1)
    ctx.state.resources.set(R.wheel, S(R.wheel, 1))
    const childEv = E(eid(70), [S(R.wheel, 1)])
    submitEvidence(ctx, mainCaller, 'child', childEv)
    complete(ctx, 'child', [childEv.id])

    expectRejectedWithoutWrite(ctx.store, () => complete(ctx, 'parent', []))
    expectRejectedWithoutWrite(ctx.store, () => complete(ctx, 'parent', [eid(71)]))
    const parentEv = E(eid(72), [S(R.wheel, 1)])
    submitEvidence(ctx, mainCaller, 'parent', parentEv)
    expectRejectedWithoutWrite(ctx.store, () => complete(ctx, 'parent', [parentEv.id, parentEv.id]))
    expectRejectedWithoutWrite(ctx.store, () => complete(ctx, 'parent', [childEv.id]))
    expectRejectedWithoutWrite(ctx.store, () => complete(ctx, 'parent', [parentEv.id, childEv.id]))
    const lateEv = E(eid(73), [S(R.wheel, 1)])
    expectRejectedWithoutWrite(ctx.store, () => complete(ctx, 'parent', [lateEv.id]))
    submitEvidence(ctx, mainCaller, 'parent', lateEv)
    expect(ctx.service.read().tasks.parent.done).toBe(false)
    complete(ctx, 'parent', [parentEv.id])
    expect(ctx.service.read().tasks.parent.done).toBe(true)
  })

  it('重开前旧证与旧验收证据不可支持完成，partial/unavailable 记录可读但不可用', () => {
    const ctx = setupMemory()
    createTask(ctx, 'task')
    ctx.state.resources.set(R.wheel, S(R.wheel, 1))
    const old = E(eid(80), [S(R.wheel, 1)])
    submitEvidence(ctx, mainCaller, 'task', old)
    complete(ctx, 'task', [old.id])
    ctx.service.reopen(mainCaller, { taskId: 'task', reason: '需补证' })
    let ledger = ctx.service.read()
    expect(ledger.tasks.task.evidence[0].staleReasons).toContain('reopened')
    expectRejectedWithoutWrite(ctx.store, () => complete(ctx, 'task', [old.id]))

    const fresh = E(eid(81), [S(R.wheel, 1)], { digest: sha('b') })
    submitEvidence(ctx, mainCaller, 'task', fresh)
    ctx.service.reviseAcceptance(mainCaller, { taskId: 'task', acceptance: acceptance(2) })
    ledger = ctx.service.read()
    expect(ledger.tasks.task.acceptance.version).toBe(2)
    expect(ledger.tasks.task.evidence[1].staleReasons).toContain('acceptance-version')
    expectRejectedWithoutWrite(ctx.store, () => complete(ctx, 'task', [fresh.id], 2))

    const incompleteCases = [
      ['partial', eid(82), sha('c')],
      ['unavailable', eid(83), sha('d')],
    ] as const
    for (const [coverage, evidenceId, digest] of incompleteCases) {
      const incomplete = E(evidenceId, [S(R.wheel, 1)], {
        digest,
        acceptanceVersion: 2,
        coverage,
      })
      submitEvidence(ctx, mainCaller, 'task', incomplete)
      const stored = ctx.service.read().tasks.task.evidence.find((item) => item.id === evidenceId)
      expect(stored, coverage).toMatchObject({ id: evidenceId, coverage, fresh: false })
      expect(stored?.staleReasons, coverage).toContain('coverage-incomplete')
      expectRejectedWithoutWrite(ctx.store, () => complete(ctx, 'task', [evidenceId], 2))
    }
  })

  it('3.3 旧格式缺元数据记录可读但不会新鲜且不能完成', () => {
    const store = openLedgerStore(':memory:')
    stores.push(store)
    const legacyService = createTaskLedgerService(store)
    legacyService.createTask(mainCaller, {
      taskId: 'task',
      order: 0,
      title: 'task',
      required: true,
      acceptance: acceptance(1),
    })
    const legacy: EvidenceRecord = {
      id: eid(110),
      kind: 'observation',
      ref: 'observation:' + eid(110),
      digest: null,
      resources: [],
      ruleVersion: 'rules-v1',
      acceptanceVersion: 1,
    }
    legacyService.submitEvidence(mainCaller, { taskId: 'task', evidence: legacy })
    const { provider, state } = createProvider()
    state.rules.set(ruleKey('task', 'observation'), 'rules-v1')
    const service = createEvidenceLedger(store, provider)
    const ledger = service.read()
    const stored = ledger.tasks.task.evidence.find((item) => item.id === legacy.id)
    expect(stored).toMatchObject({
      id: legacy.id,
      ref: legacy.ref,
      digest: null,
      resources: [],
      fresh: false,
    })
    expect(stored?.staleReasons.length).toBeGreaterThan(0)
    expect(ledger.tasks.task).toMatchObject({ done: false, staleDone: false })
    expectRejectedWithoutWrite(store, () =>
      complete({ store, service, state }, 'task', [legacy.id]),
    )
  })

  it('同卡重复证据 id 与非法新增证据均拒绝登记且不写事件', () => {
    const ctx = setupMemory()
    createTask(ctx, 'task')
    ctx.state.resources.set(R.wheel, S(R.wheel, 1))
    const first = E(eid(120), [S(R.wheel, 1)])
    submitEvidence(ctx, mainCaller, 'task', first)

    expectRejectedWithoutWrite(ctx.store, () =>
      ctx.service.submitEvidence(mainCaller, { taskId: 'task', evidence: first }),
    )
    const tampered = E(first.id, [S(R.wheel, 1)], { digest: sha('b') })
    ctx.state.archive.set(archiveKey('task', first.id), cloneEvidence(tampered))
    expectRejectedWithoutWrite(ctx.store, () =>
      ctx.service.submitEvidence(mainCaller, { taskId: 'task', evidence: tampered }),
    )
    ctx.state.archive.set(archiveKey('task', first.id), cloneEvidence(first))
    expect(ctx.service.read().tasks.task.evidence.map((item) => [item.id, item.digest])).toEqual([
      [first.id, first.digest],
    ])

    const missingCoverage = E(eid(121), [S(R.wheel, 1)])
    delete missingCoverage.coverage
    const noMetadata: EvidenceRecord = {
      ...E(eid(122), [S(R.wheel, 1)]),
      resources: [{ resourceId: R.wheel, revision: 1 }],
    }
    const invalid: Array<[string, EvidenceRecord]> = [
      ['空资源向量', E(eid(123), [])],
      ['无摘要', E(eid(124), [S(R.wheel, 1)], { digest: null })],
      ['验收版本错误', E(eid(125), [S(R.wheel, 1)], { acceptanceVersion: 2 })],
      ['规则版本错误', E(eid(126), [S(R.wheel, 1)], { ruleVersion: 'rules-v9' })],
      ['缺覆盖度元数据', missingCoverage],
      ['缺资源戳元数据', noMetadata],
    ]
    for (const [name, record] of invalid) {
      expectRejectedWithoutWrite(ctx.store, () => submitEvidence(ctx, mainCaller, 'task', record))
      expect(
        ctx.service.read().tasks.task.evidence.some((item) => item.id === record.id),
        name,
      ).toBe(false)
    }
    complete(ctx, 'task', [first.id])
    expect(ctx.service.read().tasks.task.done).toBe(true)
  })

  it('sub 越权完成留审计，未指派者不能登记证据，main 无有效证据不能完成', () => {
    const ctx = setupMemory()
    createTask(ctx, 'car')
    createTask(ctx, 'wheel', 'car', 1)
    ctx.service.assign(mainCaller, { taskId: 'wheel', assignee: subActor })
    ctx.state.resources.set(R.wheel, S(R.wheel, 1))
    const record = E(eid(90), [S(R.wheel, 1)])
    submitEvidence(ctx, subCaller, 'wheel', record)

    expectAuditedRejection(
      ctx.store,
      () =>
        ctx.service.recordCompletion(subCaller, {
          taskId: 'wheel',
          acceptanceVersion: 1,
          evidenceIds: [record.id],
        }),
      { taskId: 'wheel', attempted: 'recordCompletion', actor: subActor },
    )
    expect(ctx.service.read().tasks.wheel).toMatchObject({ done: false, completion: null })

    const rejects: Array<[LedgerCaller, string, EvidenceRecord, Actor]> = [
      [otherSubCaller, 'wheel', E(eid(91), [S(R.wheel, 1)]), { id: 'sub-2', role: 'sub' }],
      [subCaller, 'car', E(eid(92), [S(R.wheel, 1)]), subActor],
    ]
    for (const [caller, taskId, evidence, actor] of rejects) {
      const run = () => ctx.service.submitEvidence(caller, { taskId, evidence })
      expectAuditedRejection(ctx.store, run, { taskId, attempted: 'submitEvidence', actor })
    }
    expect(ctx.service.read().tasks.wheel.evidence.map((item) => item.id)).toEqual([record.id])
    expect(ctx.service.read().tasks.car.evidence).toEqual([])

    expectRejectedWithoutWrite(ctx.store, () => complete(ctx, 'car', []))
    expectRejectedWithoutWrite(ctx.store, () => complete(ctx, 'car', [eid(93)]))
    expect(ctx.service.read().tasks.car.done).toBe(false)
  })

  function mutating(onResource: () => void): Fixture {
    const store = openLedgerStore(':memory:')
    stores.push(store)
    const { provider, state } = createProvider()
    const read = provider.currentResource.bind(provider)
    const service = createEvidenceLedger(store, {
      ...provider,
      currentResource: (id) => {
        const stamp = read(id)
        onResource()
        return stamp
      },
    })
    return { store, service, state }
  }

  it('currentResource 回调改写提交证据引用时落账仍为原验证内容', () => {
    const input = E(eid(130), [S(R.wheel, 1)])
    const originalRef = input.ref
    const ctx = mutating(() => {
      input.ref = 'observation:' + eid(999)
    })
    createTask(ctx, 'task')
    ctx.state.resources.set(R.wheel, S(R.wheel, 1))
    submitEvidence(ctx, mainCaller, 'task', input)
    const submitted = ctx.store.read().find((event) => event.type === 'evidence/submitted')
    expect(submitted).toMatchObject({ evidence: { ref: originalRef } })
  })

  it('recordCompletion 期间 evidenceIds 被改写时落账仍为原数组内容', () => {
    let target: string[] | null = null
    let replacement = ''
    const ctx = mutating(() => {
      if (target && replacement) target[0] = replacement
    })
    createTask(ctx, 'task')
    ctx.state.resources.set(R.wheel, S(R.wheel, 1))
    const first = E(eid(131), [S(R.wheel, 1)])
    const second = E(eid(132), [S(R.wheel, 1)], { digest: sha('b') })
    submitEvidence(ctx, mainCaller, 'task', first)
    submitEvidence(ctx, mainCaller, 'task', second)
    target = [first.id]
    replacement = second.id
    complete(ctx, 'task', target)
    const accepted = ctx.store.read().find((event) => event.type === 'task/accepted')
    expect(accepted).toMatchObject({ evidenceIds: [first.id] })
  })

  it('provider 返回非法修订时安全失败为过期且不受理完成', () => {
    for (const revision of [0, Number.NaN]) {
      const ctx = setupMemory()
      createTask(ctx, 'task')
      ctx.state.resources.set(R.wheel, S(R.wheel, 1))
      const record = E(eid(133), [S(R.wheel, 1)])
      submitEvidence(ctx, mainCaller, 'task', record)
      complete(ctx, 'task', [record.id])
      ctx.state.resources.set(R.wheel, { ...S(R.wheel, 1), revision })
      expect(ctx.service.read().tasks.task).toMatchObject({ done: false, staleDone: true })
      expectRejectedWithoutWrite(ctx.store, () => complete(ctx, 'task', [record.id]))
    }
  })

  it('旧服务写入的同卡重复历史 id 不按第一条放行', () => {
    const ctx = setupMemory()
    createTask(ctx, 'task')
    ctx.state.resources.set(R.wheel, S(R.wheel, 1))
    const first = E(eid(134), [S(R.wheel, 1)])
    const second = E(eid(134), [S(R.wheel, 1)], { digest: sha('b') })
    const legacy = createTaskLedgerService(ctx.store)
    legacy.submitEvidence(mainCaller, { taskId: 'task', evidence: first })
    legacy.submitEvidence(mainCaller, { taskId: 'task', evidence: second })
    ctx.state.archive.set(archiveKey('task', first.id), cloneEvidence(first))
    const ledger = ctx.service.read()
    expect(ledger.tasks.task.evidence.every((item) => !item.fresh)).toBe(true)
    expectRejectedWithoutWrite(ctx.store, () => complete(ctx, 'task', [first.id]))
  })

  it('provider 显式等价修订经 createEvidenceLedger 完成成功', () => {
    const ctx = setupMemory(() => true)
    createTask(ctx, 'task')
    ctx.state.resources.set(R.wheel, S(R.wheel, 1))
    const record = E(eid(140), [S(R.wheel, 1)])
    submitEvidence(ctx, mainCaller, 'task', record)
    const events = ctx.store.read()
    ctx.store.append({
      seq: events.length,
      id: eid(141),
      at: FROZEN_AT,
      actor: { id: 'main-1', role: 'main' },
      type: 'resource/revised',
      taskId: null,
      resourceId: R.wheel,
      revision: 2,
    })
    ctx.state.resources.set(R.wheel, S(R.wheel, 2))
    expect(ctx.service.read().tasks.task.evidence[0]).toMatchObject({ fresh: true })
    complete(ctx, 'task', [record.id])
    expect(ctx.service.read().tasks.task).toMatchObject({ done: true, staleDone: false })
  })

  it('createEvidenceLedger 缺 provider 在构造时拒绝', () => {
    const store = openLedgerStore(':memory:')
    stores.push(store)
    expect(() => createEvidenceLedger(store, undefined as unknown as RevisionProvider)).toThrow()
  })

  it('createEvidenceLedger 子卡过期时父卡拒绝包含叶子与 resource-revision', () => {
    const ctx = setupMemory()
    createTask(ctx, 'car')
    createTask(ctx, 'wheel', 'car', 1)
    ctx.service.assign(mainCaller, { taskId: 'wheel', assignee: subActor })
    ctx.state.resources.set(R.wheel, S(R.wheel, 1))
    ctx.state.resources.set(R.body, S(R.body, 1, 'object'))
    const wheelEv = E(eid(142), [S(R.wheel, 1)])
    const carEv = E(eid(143), [S(R.body, 1, 'object')])
    submitEvidence(ctx, subCaller, 'wheel', wheelEv)
    submitEvidence(ctx, mainCaller, 'car', carEv)
    complete(ctx, 'wheel', [wheelEv.id])
    ctx.state.resources.set(R.wheel, S(R.wheel, 2))
    let caught: unknown
    try {
      complete(ctx, 'car', [carEv.id])
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({
      taskId: 'car',
      reasons: expect.arrayContaining(['children-not-fresh']),
      unmetChildren: ['wheel'],
      blockers: expect.arrayContaining([
        { taskId: 'car', reasons: ['children-not-fresh'] },
        { taskId: 'wheel', reasons: ['resource-revision'] },
      ]),
    })
  })
})
