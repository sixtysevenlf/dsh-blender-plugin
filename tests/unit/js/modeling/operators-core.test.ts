import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import { MODELING_OP_POLICY } from '../../../../shared/protocol/op-policy.generated.js'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_ENUM,
  MODELING_ACTION_SCHEMAS,
  MODELING_ACTION_VALIDATION,
  MODELING_ERROR_CATALOG,
} from '../../../../shared/protocol/tool-surface.generated.js'
import { createOperatorInvoker } from '../../../../src/modeling/operators/invoker.js'
import {
  snapshotContext,
  snapshotJson,
  stripProtectedArgs,
} from '../../../../src/modeling/operators/invoker-snapshot.js'
import {
  verifyCompensation,
  type OperatorTrustedContext,
} from '../../../../src/modeling/operators/receipt-recovery.js'
import {
  matchesSchema,
  type SchemaNode,
} from '../../../../src/modeling/operators/registry-facts.js'
import {
  createOperatorRegistry,
  resolveRegistered,
  isAnyCreationOp,
  isCopyOp,
  isCreationOp,
  isEffectOp,
  isEffectReadOp,
  isEffectWriteOp,
  isExtendedCreationOp,
  isImmediateEditOp,
  isImmediateOp,
  isJoinOp,
  isMeshFixOp,
  isMigratedOp,
  isMigratedSceneOp,
  isPureComputeOp,
  isSculptOp,
  requiresExclusiveScope,
} from '../../../../src/modeling/operators/registry.js'
import type {
  OperatorArtifact,
  OperatorCheckpointFact,
  OperatorCompensation,
  OperatorContext,
  OperatorDescription,
  OperatorDomainResult,
  OperatorFailure,
  OperatorInvoker,
  OperatorObservation,
  OperatorPersistence,
  OperatorReceipt,
  OperatorRegistry,
  OperatorResourceRef,
  OperatorTier,
} from '../../../../src/modeling/operators/types.js'

type JsonObject = Record<string, unknown>
type Scene = OperatorFailure['scene_changed']
type Recovery = OperatorFailure['recovery']
type ActionDescriptor = (typeof MODELING_ACTION_DESCRIPTORS)[number]
type DomainHandler = (
  args: Readonly<JsonObject>,
  context: OperatorContext,
) => OperatorDomainResult | Promise<OperatorDomainResult>
type VerifyRestoration = (checkpoint: OperatorCheckpointFact) => OperatorCompensation | undefined
type TestContext = OperatorContext & { verifyRestoration?: VerifyRestoration }
interface TestArgs extends JsonObject {
  task_id?: string
  acceptance_version?: unknown
  targets?: OperatorResourceRef[]
  evidence?: JsonObject
  requirements?: JsonObject
  width_mm?: unknown
  angle_deg?: unknown
  segments?: unknown
  enabled?: unknown
  index?: unknown
  persistence?: unknown
  consume_cutter?: unknown
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const MAX = Number.MAX_SAFE_INTEGER
const TASK_READ = 'modeling_task_read'
const TASK_CREATE = 'modeling_task_create'
const TASK_PROGRESS = 'modeling_task_progress'
const TASK_EVIDENCE = 'modeling_task_evidence'
const TASK_COMPLETE = 'modeling_task_complete'
const TASK_REVISE = 'modeling_task_revise'
const OBSERVE = 'modeling_observe'
const BEVEL_ADD = 'modeling_bevel_add'
const BEVEL_SET = 'modeling_bevel_set'
const MOD_MOVE = 'modeling_modifier_move'
const MOD_ENABLE = 'modeling_modifier_enable'
const MOD_BAKE = 'modeling_modifier_bake'
const BOOL_ADD = 'modeling_boolean_add'
const BOX_CREATE = 'modeling_box_create'
const RECOVERY = 'modeling_recovery_required'
const CONFLICT = 'modeling_revision_conflict'
const MISSING = 'modeling_resource_missing'
const REJECTED = 'rejected_before_write'
const NEEDS = 'needs_recovery'
const LOSSLESS_SCHEMA = {} as JsonSchemaNode
const descriptors = new Map<string, ActionDescriptor>(
  MODELING_ACTION_DESCRIPTORS.map((entry): [string, ActionDescriptor] => [entry.op, entry]),
)
const order = [...MODELING_ACTION_ENUM] as string[]
const catalog = MODELING_ERROR_CATALOG
const catalogCodes = new Set<string>([...catalog.existing, ...Object.keys(catalog.domain)])
const schemas = MODELING_ACTION_SCHEMAS as unknown as Record<string, JsonSchemaNode>
const validation = MODELING_ACTION_VALIDATION as unknown as Record<string, JsonObject>
const policies = MODELING_OP_POLICY as unknown as Record<string, JsonObject>
const ID1 = '11111111-2222-4333-8444-555555555555'
const ID2 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const ID3 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const SHA = 'a'.repeat(64)
const CREATED_OBJECT = { id: ID1, kind: 'object', revision: 1, generation: 0 }
const CREATED_MESH = { id: ID2, kind: 'mesh', revision: 1, generation: 0 }
const CREATED_DIGEST = 'c'.repeat(64)

const ref = (id = ID1, kind = 'object', revision = 3, generation = 0): OperatorResourceRef => ({
  id,
  kind,
  revision,
  generation,
})
const BUDGET = { kind: 'hard', metric: 'm', unit: 'u', scope: 's', limit: 1, source: 'user' }
const budget = (extra: JsonObject = {}): JsonObject => ({ ...BUDGET, ...extra })
const requirements = (extra: JsonObject = {}): JsonObject => ({
  goal: 'g',
  constraints: 'c',
  delivery: 'd',
  acceptance: 'a',
  parameters: 'p',
  budgets: [],
  ...extra,
})
const evidence = (extra: JsonObject = {}): JsonObject => ({
  id: 'ev-1',
  kind: 'observation',
  reference: 'obs-1',
  content_sha256: SHA,
  revision_vector: [ref()],
  rule_version: 'r1',
  coverage: 'complete',
  ...extra,
})
function legalPersistence(op: string): OperatorPersistence[] {
  const schema = validation[op] as {
    properties?: { persistence?: { const?: OperatorPersistence; enum?: OperatorPersistence[] } }
  }
  const prop = schema.properties?.persistence
  if (!prop) return []
  return typeof prop.const === 'string' ? [prop.const] : [...(prop.enum ?? [])]
}

const VALID: Record<string, TestArgs> = {
  [TASK_READ]: { task_id: 'task-1' },
  [TASK_CREATE]: { requirements: requirements() },
  [TASK_PROGRESS]: { task_id: 'task-1', acceptance_version: 1, state: 'in_progress', note: 'w' },
  [TASK_EVIDENCE]: { task_id: 'task-1', acceptance_version: 1, evidence: evidence() },
  [TASK_COMPLETE]: { task_id: 'task-1', acceptance_version: 1, evidence_ids: ['ev-1'] },
  [OBSERVE]: { targets: [ref()], view: 'evaluated' },
  [BEVEL_ADD]: {
    target: ref(),
    width_mm: 2.5,
    segments: 3,
    angle_deg: 30,
    persistence: 'keep_live',
  },
  [BEVEL_SET]: { target: ref(), modifier: ref(ID2, 'modifier', 2, 0), width_mm: 1.5 },
  [MOD_MOVE]: { target: ref(), modifier: ref(ID2, 'modifier', 2, 0), index: 0 },
  [MOD_ENABLE]: { target: ref(), modifier: ref(ID2, 'modifier', 2, 0), enabled: true },
  [MOD_BAKE]: { target: ref(), modifier: ref(ID2, 'modifier', 2, 0), persistence: 'bake' },
  [BOOL_ADD]: {
    target: ref(),
    cutter: ref(ID2, 'object', 1, 0),
    operation: 'difference',
    persistence: 'keep_live',
  },
  [BOX_CREATE]: { length_mm: 2300, width_mm: 1050, height_mm: 360, persistence: 'bake' },
}
const MAIN = { id: 'agent-main', role: 'main' as const }
const SUB = { id: 'agent-sub', role: 'sub' as const }
const SESSION = { id: 'session-1', active: true, authorized: true }
const EXCLUSIVE = { id: 'scope-1', kind: 'exclusive' as const }
const scopeFor = (...resources: string[]) => ({
  id: 'scope-2',
  kind: 'resources' as const,
  resources,
})
const CHECKPOINT = { id: 'cp-1', verified: true, identity: 'identity-fp', digest: 'digest-fp' }
const RESTORED = { checkpoint_id: 'cp-1', identity: 'identity-fp', digest: 'digest-fp' }
const ctx = (caller: OperatorContext['caller'] = MAIN, extra: Partial<TestContext> = {}) =>
  ({
    caller,
    session: SESSION,
    scope: EXCLUSIVE,
    checkpoint: CHECKPOINT,
    ...extra,
  }) as TestContext
const taskRef = (task_id: string, acceptance_version = 1) => ({ task_id, acceptance_version })
function asRef(value: unknown): OperatorResourceRef | null {
  if (!value || typeof value !== 'object') return null
  const record = value as JsonObject
  if (
    typeof record.id === 'string' &&
    typeof record.kind === 'string' &&
    typeof record.revision === 'number' &&
    typeof record.generation === 'number'
  ) {
    return record as unknown as OperatorResourceRef
  }
  return null
}
function requestedRefs(args: TestArgs): OperatorResourceRef[] {
  return [asRef(args.target), asRef(args.modifier), asRef(args.cutter)].filter(
    (entry): entry is OperatorResourceRef => entry !== null,
  )
}
function advancedRef(target: OperatorResourceRef): OperatorResourceRef {
  return { ...target, revision: target.revision + 1 }
}
function observationFor(
  target: OperatorResourceRef,
  view: OperatorObservation['view'],
): OperatorObservation {
  return {
    target,
    view,
    revisions: { [target.id]: target.revision },
    digest: 'b'.repeat(64),
    coverage: 'complete',
    data: { scene_marker: 'FULL_SCENE_PAYLOAD', verdict: 'degraded' },
  }
}
const OBSERVATION: OperatorObservation = observationFor(ref(), 'evaluated')
const ARTIFACT: OperatorArtifact = { id: 'ev-1', kind: 'receipt', reference: 'receipt-1' }

type DomainFacts = Pick<OperatorDomainResult, 'targets' | 'affected' | 'observations' | 'artifacts'>
function hostFacts(op: string, args: TestArgs): DomainFacts {
  if (op === TASK_CREATE) {
    const created = taskRef('task-new', 1)
    return { targets: [created], affected: [created], observations: [], artifacts: [] }
  }
  const taskId = typeof args.task_id === 'string' ? args.task_id : 'task-1'
  if (op === TASK_READ) {
    return { targets: [taskRef(taskId, 1)], affected: [], observations: [], artifacts: [] }
  }
  const version = typeof args.acceptance_version === 'number' ? args.acceptance_version : 1
  const task = taskRef(taskId, version)
  return { targets: [task], affected: [task], observations: [], artifacts: [] }
}
function observeFacts(args: TestArgs): DomainFacts {
  const targets =
    Array.isArray(args.targets) && args.targets.length > 0
      ? args.targets.map((entry) => ({ ...entry }))
      : [ref()]
  const view: OperatorObservation['view'] = args.view === 'base' ? 'base' : 'evaluated'
  return {
    targets,
    affected: [],
    observations: targets.map((target) => observationFor(target, view)),
    artifacts: [],
  }
}
function resourceWriteFacts(op: string, args: TestArgs): DomainFacts {
  const targets = requestedRefs(args)
  const primary = asRef(args.target)
  const modifier = asRef(args.modifier)
  const affected: OperatorResourceRef[] = []
  if (primary) affected.push(advancedRef(primary))
  if (modifier) affected.push(advancedRef(modifier))
  if (op === BOOL_ADD && args.consume_cutter === true) {
    const cutter = asRef(args.cutter)
    if (cutter) affected.push({ ...cutter })
  }
  return { targets, affected, observations: [], artifacts: [] }
}
function successFacts(op: string, args: TestArgs, tier: OperatorTier, read: boolean): DomainFacts {
  if (tier === 'host-local') return hostFacts(op, args)
  return read ? observeFacts(args) : resourceWriteFacts(op, args)
}
function boxNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}
function creationDomain(args: TestArgs = VALID[BOX_CREATE]): OperatorDomainResult {
  const length = boxNumber(args.length_mm, 2300) / 1000
  const width = boxNumber(args.width_mm, 1050) / 1000
  const height = boxNumber(args.height_mm, 360) / 1000
  const x = boxNumber(args.x_mm, 0) / 1000
  const y = boxNumber(args.y_mm, 0) / 1000
  const z = boxNumber(args.z_mm, 0) / 1000
  const half = [length / 2, width / 2, height / 2]
  const center = [x, y, z]
  const observation: OperatorObservation = {
    target: CREATED_OBJECT,
    view: 'evaluated',
    revisions: { [ID1]: 1, [ID2]: 1 },
    digest: CREATED_DIGEST,
    coverage: 'complete',
    data: {
      space: 'world',
      counts: { vertices: 8, edges: 12, faces: 6, triangles: 12 },
      bounds: {
        min: center.map((value, axis) => value - half[axis]),
        max: center.map((value, axis) => value + half[axis]),
        size: [length, width, height],
      },
      empty: false,
    },
  }
  return {
    ok: true,
    committed: true,
    complete: true,
    persistence: 'bake',
    targets: [],
    affected: [CREATED_OBJECT, CREATED_MESH],
    observations: [observation],
    artifacts: [{ id: 'obs-' + ID1, kind: 'observation', reference: CREATED_DIGEST }],
    failure: null,
    created: {
      kind: 'box',
      object: CREATED_OBJECT,
      mesh: CREATED_MESH,
      parameters: { length, width, height, location: center },
    },
  }
}
function domainOk(
  op: string,
  args: TestArgs = VALID[op],
  extra: Partial<OperatorDomainResult> = {},
): OperatorDomainResult {
  if (op === BOX_CREATE) return { ...creationDomain(args), ...extra }
  const descriptor = descriptors.get(op)!
  const read = descriptor.effect === 'read'
  const base: OperatorDomainResult = read
    ? { ok: true, complete: true }
    : { ok: true, committed: true }
  const requested = args.persistence
  if (!read && typeof requested === 'string') base.persistence = requested as OperatorPersistence
  const facts = successFacts(op, args, descriptor.tier, read)
  return { ...facts, ...base, ...extra }
}
function domainFail(
  code: string,
  scene_changed: Scene,
  recovery: Recovery,
  extra: Partial<OperatorDomainResult> = {},
): OperatorDomainResult {
  return { ok: false, committed: false, failure: { code, scene_changed, recovery }, ...extra }
}
function setup(ops: string[] = Object.keys(VALID), tags: Record<string, string[]> = {}) {
  const registry = createOperatorRegistry()
  const handlers = new Map<string, ReturnType<typeof vi.fn>>()
  for (const op of ops) {
    const handler = vi.fn(async (args: Readonly<JsonObject>) => domainOk(op, args as TestArgs))
    handlers.set(op, handler)
    registry.register(op, handler, { tags: tags[op] ?? [] })
  }
  return { registry, invoker: createOperatorInvoker(registry), handlers }
}

function expectLossless(value: unknown): void {
  expect(validateJsonSchemaValue(LOSSLESS_SCHEMA, value), 'lossless JSON').toStrictEqual([])
}
function expectSuccess(
  receipt: OperatorReceipt,
  op: string,
  persistence: OperatorPersistence | null,
  domain: OperatorDomainResult,
  label = op,
): void {
  const targets = domain.targets ?? []
  const affected = domain.affected ?? []
  const observations = domain.observations ?? []
  const artifacts = domain.artifacts ?? []
  expect(receipt, label).toMatchObject({ version: 1, ok: true, op, persistence, failure: null })
  expect(receipt.targets, label).toStrictEqual(targets)
  expect(receipt.affected, label).toStrictEqual(affected)
  expect(receipt.observations, label).toStrictEqual(observations)
  expect(receipt.artifacts, label).toStrictEqual(artifacts)
  expect(receipt.domain, label).toStrictEqual(domain)
  expect(receipt.summary, label).toStrictEqual({
    ok: true,
    op,
    persistence,
    targets: targets.length,
    affected: affected.length,
    observations: observations.length,
    artifacts: artifacts.length,
    failure: null,
  })
  expectLossless(receipt)
  expectLossless(domain)
}
function expectFailure(
  receipt: OperatorReceipt,
  op: string,
  code: string | null,
  scene_changed: Scene,
  recovery: Recovery,
  domain: unknown,
  label = op,
  registered = true,
): void {
  expect(receipt, label).toMatchObject({
    version: 1,
    ok: false,
    op,
    persistence: null,
    failure: { scene_changed, recovery },
  })
  expect(
    [receipt.targets, receipt.affected, receipt.observations, receipt.artifacts],
    label,
  ).toStrictEqual([[], [], [], []])
  const failure = receipt.failure
  expect(failure, label).not.toBeNull()
  if (!failure) return
  expect(catalogCodes.has(failure.code), label + ' catalog code').toBe(true)
  if (registered) {
    const source = descriptors.get(op)
    expect(source, label + ' descriptor').toBeDefined()
    expect(source!.errors, label + ' declared code').toContain(failure.code)
  }
  if (code) expect(failure.code, label).toBe(code)
  expect(receipt.summary, label).toStrictEqual({
    ok: false,
    op,
    persistence: null,
    targets: 0,
    affected: 0,
    observations: 0,
    artifacts: 0,
    failure,
  })
  expect(receipt.domain, label).toStrictEqual(domain)
  expectLossless(receipt)
  if (domain !== null) expectLossless(domain)
}
async function reject(
  invoker: OperatorInvoker,
  op: string,
  args: unknown,
  context: OperatorContext,
  code: string,
  label = op,
  registered = true,
): Promise<OperatorReceipt> {
  const receipt = await invoker.invoke(op, args, context)
  expectFailure(receipt, op, code, false, REJECTED, null, label, registered)
  return receipt
}
async function succeed(
  invoker: OperatorInvoker,
  op: string,
  args: TestArgs,
  context: OperatorContext,
  domain = domainOk(op, args),
  label = op,
): Promise<OperatorReceipt> {
  const persistence = legalPersistence(op).length ? (args.persistence as OperatorPersistence) : null
  const receipt = await invoker.invoke(op, args, context)
  expectSuccess(receipt, op, persistence, domain, label)
  return receipt
}
function expectNoHandlersCalled(
  handlers: Map<string, ReturnType<typeof vi.fn>>,
  label: string,
): void {
  for (const handler of handlers.values()) expect(handler, label).not.toHaveBeenCalled()
}
function expectRegisterError(run: () => unknown, code: string): void {
  let caught: unknown
  try {
    run()
  } catch (error) {
    caught = error
  }
  expect(caught, 'register must throw').toBeInstanceOf(Error)
  expect((caught as { code?: unknown }).code).toBe(code)
}

const TAGS: Record<string, string[]> = {
  [TASK_READ]: ['ledger', 'read-only'],
  [TASK_CREATE]: ['ledger'],
  [TASK_PROGRESS]: ['ledger'],
  [OBSERVE]: ['scene', 'read-only'],
  [BEVEL_ADD]: ['bevel', 'live'],
  [BEVEL_SET]: ['bevel', 'live'],
  [MOD_BAKE]: ['modifier', 'bake'],
  [BOOL_ADD]: ['boolean', 'live'],
}

describe('modeling operator registry', () => {
  it('describes and discovers only registered operators from generated authority', () => {
    const registry: OperatorRegistry = createOperatorRegistry()
    for (const [op, tags] of Object.entries(TAGS)) {
      const schema = op === BEVEL_SET || op === BOOL_ADD ? clone(validation[op]) : undefined
      registry.register(
        op,
        vi.fn(async (args: Readonly<JsonObject>) => domainOk(op, args as TestArgs)),
        { tags, schema },
      )
    }
    const registered = order.filter((op) => Object.hasOwn(TAGS, op))
    const listed = (filter?: Parameters<OperatorRegistry['discover']>[0]) =>
      registry.discover(filter).map((entry) => entry.op)
    expect(listed()).toStrictEqual(registered)
    for (const op of registered) {
      const description = registry.describe(op) as OperatorDescription
      const source = descriptors.get(op)!
      expect(description, op).toMatchObject({
        op,
        summary: source.summary,
        owner: source.owner,
        tier: source.tier,
        effect: source.effect,
        roles: [...source.roles],
        family: op.slice('modeling_'.length).split('_')[0],
        tags: TAGS[op],
        policy: policies[op],
        persistence: legalPersistence(op),
      })
      expect(description.input.sdk, op).toStrictEqual(schemas[op])
      expect(description.input.validation, op).toStrictEqual(validation[op])
      expect(
        description.errors.map((entry) => entry.code),
        op,
      ).toStrictEqual([...source.errors])
    }
    expect(registry.describe(MOD_MOVE)).toBeUndefined()
    expect(registry.describe('modeling_nope')).toBeUndefined()
    const bevelAdd = registry.describe(BEVEL_ADD)!
    expect(bevelAdd.persistence).toStrictEqual(['keep_live', 'bake'])
    expect(registry.describe(BEVEL_SET)!.persistence).toStrictEqual([])
    expect(registry.describe(MOD_BAKE)!.persistence).toStrictEqual(['bake'])
    expect(registry.describe(BOOL_ADD)!.persistence).toStrictEqual(['keep_live', 'bake'])
    expect(registry.describe(TASK_READ)!.persistence).toStrictEqual([])
    expect(bevelAdd.errors.find((entry) => entry.code === RECOVERY)).toMatchObject({
      source: 'domain',
      ...catalog.domain.modeling_recovery_required,
    })
    expect(bevelAdd.errors.find((entry) => entry.code === 'invalid_params')).toMatchObject({
      code: 'invalid_params',
      source: 'shared',
    })
    expect(registry.describe(BEVEL_SET)!.input.validation).toMatchObject({
      anyOf: (policies.modeling_bevel_set.requireOneOf as string[]).map((name) => ({
        required: [name],
      })),
    })
    expect(registry.describe(BOOL_ADD)!.input.validation).toMatchObject({
      requiresWhenConsuming: policies.modeling_boolean_add.requiresWhenConsuming,
    })
    const pick = (fn: (op: string) => boolean) => registered.filter(fn)
    const tier = (value: string) => pick((op) => descriptors.get(op)!.tier === value)
    expect(listed({ tag: 'live' })).toStrictEqual(pick((op) => TAGS[op].includes('live')))
    expect(listed({ tier: 'host-local' })).toStrictEqual(tier('host-local'))
    expect(listed({ effect: 'read' })).toStrictEqual(
      pick((op) => descriptors.get(op)!.effect === 'read'),
    )
    expect(listed({ owner: 'P' })).toStrictEqual(pick((op) => descriptors.get(op)!.owner === 'P'))
    expect(listed({ family: 'modifier' })).toStrictEqual(
      pick((op) => op.startsWith('modeling_modifier_')),
    )
    expect(listed({ tier: 'blender-session', effect: 'write', tag: 'bevel' })).toStrictEqual(
      tier('blender-session').filter(
        (op) => descriptors.get(op)!.effect === 'write' && TAGS[op].includes('bevel'),
      ),
    )
    expect(listed({ tag: 'missing' })).toStrictEqual([])
  })

  it('rejects bad registrations atomically and keeps authority immutable', async () => {
    const generated = () =>
      JSON.stringify([
        MODELING_ACTION_DESCRIPTORS,
        MODELING_ACTION_SCHEMAS,
        MODELING_ACTION_VALIDATION,
        MODELING_ERROR_CATALOG,
        MODELING_OP_POLICY,
      ])
    const before = generated()
    const registry = createOperatorRegistry()
    const invoker = createOperatorInvoker(registry)
    const handler = vi.fn(async () => domainOk(TASK_READ))
    for (const op of ['modeling_nope', 'toString', '__proto__', '']) {
      expectRegisterError(() => registry.register(op, handler), 'unknown_operator')
    }
    const withoutAnyOf = clone(validation[BEVEL_SET])
    delete withoutAnyOf.anyOf
    const sparseRequired = clone(validation[TASK_READ])
    sparseRequired.required = new Array(1)
    const badOptions: Array<[string, { tags?: unknown; schema?: unknown }, string]> = [
      [TASK_READ, { tags: ['   '] }, 'invalid_registration'],
      [TASK_READ, { tags: ['x', 'x'] }, 'invalid_registration'],
      [TASK_READ, { schema: clone(schemas[TASK_READ]) }, 'schema_mismatch'],
      [TASK_READ, { schema: { ...clone(validation[TASK_READ]), maxLength: 9 } }, 'schema_mismatch'],
      [TASK_READ, { schema: sparseRequired }, 'schema_mismatch'],
      [BEVEL_SET, { schema: withoutAnyOf }, 'schema_mismatch'],
      [TASK_READ, { schema: null }, 'schema_mismatch'],
    ]
    for (const [op, options, code] of badOptions) {
      expectRegisterError(() => registry.register(op, handler, options), code)
    }
    expectRegisterError(() => registry.register(TASK_READ, null as never), 'invalid_registration')
    expect(registry.describe(TASK_READ)).toBeUndefined()
    expect(registry.describe(BEVEL_SET)).toBeUndefined()
    expect(registry.discover()).toStrictEqual([])
    await reject(
      invoker,
      TASK_READ,
      VALID[TASK_READ],
      ctx(MAIN),
      'unsupported',
      'unregistered TASK_READ',
      false,
    )
    expect(handler).not.toHaveBeenCalled()
    const declared = clone(validation[BEVEL_ADD])
    const options = { tags: ['bevel', 'live'], schema: declared }
    registry.register(
      BEVEL_ADD,
      vi.fn(async (args: Readonly<JsonObject>) => domainOk(BEVEL_ADD, args as TestArgs)),
      options,
    )
    options.tags.push('mutated')
    declared.properties = { ...(declared.properties as JsonObject), angle_deg: { maximum: 999 } }
    expect(registry.describe(BEVEL_ADD)!.tags).toStrictEqual(['bevel', 'live'])
    expect(registry.describe(BEVEL_ADD)!.input.validation).toStrictEqual(validation[BEVEL_ADD])
    const baseline = clone(registry.describe(BEVEL_ADD))
    const view = registry.describe(BEVEL_ADD)!
    const mutators: Array<() => void> = [
      () => view.tags.push('evil'),
      () => view.errors.push({ code: 'hacked', source: 'shared' }),
      () => (view.input.validation as unknown as { required: string[] }).required.push('hacked'),
      () => ((view.policy as unknown as { effect: string }).effect = 'read'),
      () => registry.discover()[0].tags.push('evil'),
    ]
    for (const mutate of mutators) {
      try {
        mutate()
      } catch {
        // frozen views are immutable too
      }
    }
    expect(registry.describe(BEVEL_ADD)).toStrictEqual(baseline)
    expect(registry.discover()).toStrictEqual([baseline])
    const args = clone(VALID[BEVEL_ADD])
    args.angle_deg = 999
    await reject(invoker, BEVEL_ADD, args, ctx(MAIN), 'invalid_params')
    args.angle_deg = 30
    args.width_mm = -5
    await reject(invoker, BEVEL_ADD, args, ctx(MAIN), 'invalid_params')
    const original = vi.fn(async (args: Readonly<JsonObject>) =>
      domainOk(TASK_READ, args as TestArgs),
    )
    registry.register(TASK_READ, original, {
      tags: ['ledger'],
      schema: clone(validation[TASK_READ]),
    })
    const replacement = vi.fn(async () => ({ ok: false }))
    expectRegisterError(
      () => registry.register(TASK_READ, replacement, { tags: ['other'] }),
      'duplicate_operator',
    )
    expect(registry.describe(TASK_READ)!.tags).toStrictEqual(['ledger'])
    await succeed(invoker, TASK_READ, VALID[TASK_READ], ctx(MAIN))
    expect(original).toHaveBeenCalledTimes(1)
    expect(replacement).not.toHaveBeenCalled()
    expect(generated()).toBe(before)
  })

  it('keeps resolved registration capabilities immutable and rejects sub on main-only ops', async () => {
    const registry = createOperatorRegistry()
    const handler = vi.fn(async (args: Readonly<JsonObject>) =>
      domainOk(TASK_CREATE, args as TestArgs),
    )
    registry.register(TASK_CREATE, handler)
    const entry = resolveRegistered(registry, TASK_CREATE)
    expect(entry).toBeDefined()
    const original = entry!.descriptor
    try {
      Reflect.set(entry!, 'descriptor', { ...original, roles: ['main', 'sub'] })
      const receipt = await createOperatorInvoker(registry).invoke(
        TASK_CREATE,
        VALID[TASK_CREATE],
        ctx(SUB),
      )
      expectFailure(
        receipt,
        TASK_CREATE,
        'scope_forbidden',
        false,
        REJECTED,
        null,
        'sub after resolved mutation',
      )
      expect(handler).not.toHaveBeenCalled()
      expect(resolveRegistered(registry, TASK_CREATE)!.descriptor.roles).toStrictEqual(['main'])
      expect(original.roles).toStrictEqual(['main'])
    } finally {
      Reflect.set(entry!, 'descriptor', original)
    }
  })
})

describe('modeling operator invoker', () => {
  const validCases: Array<[string, string, (args: TestArgs) => void]> = [
    ['task read', TASK_READ, () => {}],
    [
      'task create',
      TASK_CREATE,
      (a) => {
        a.parent_id = 'root.1'
        a.mandatory = false
        a.requirements = requirements({ budgets: [budget({ kind: 'planned', limit: 0 })] })
      },
    ],
    [
      'task progress',
      TASK_PROGRESS,
      (a) => {
        a.acceptance_version = MAX
        a.state = 'needs_recovery'
      },
    ],
    ['observe base', OBSERVE, (a) => (a.view = 'base')],
    ['bevel add keep live', BEVEL_ADD, () => {}],
    [
      'bevel add bake bounds',
      BEVEL_ADD,
      (a) => {
        a.width_mm = 0.0001
        a.segments = 1
        a.angle_deg = 180
        a.persistence = 'bake'
      },
    ],
    [
      'bevel set segments',
      BEVEL_SET,
      (a) => {
        delete a.width_mm
        a.segments = 2
      },
    ],
    [
      'bevel set angle',
      BEVEL_SET,
      (a) => {
        delete a.width_mm
        a.angle_deg = 0
      },
    ],
    ['modifier enable false', MOD_ENABLE, (a) => (a.enabled = false)],
    ['modifier bake', MOD_BAKE, () => {}],
    [
      'boolean add keep',
      BOOL_ADD,
      (a) => {
        a.consume_cutter = false
        a.persistence = 'keep_live'
      },
    ],
    ['box create minimal', BOX_CREATE, () => {}],
    [
      'box create placed',
      BOX_CREATE,
      (a) => {
        a.x_mm = -250
        a.y_mm = 10
        a.z_mm = 12.5
        a.name = 'Body'
      },
    ],
  ]
  it.each(validCases)(
    'accepts valid %s arguments and reports persistence from the request',
    async (_name, op, mutate) => {
      const args = clone(VALID[op])
      mutate(args)
      expect(validateJsonSchemaValue(schemas[op], args), op + ' sdk').toStrictEqual([])
      const { invoker, handlers } = setup([op])
      await succeed(invoker, op, args, ctx(MAIN))
      const handler = handlers.get(op)!
      expect(handler).toHaveBeenCalledTimes(1)
      expect(handler.mock.calls[0][0], op).toStrictEqual(args)
    },
  )

  const gaps: Array<[string, string, TestArgs]> = [
    ['task id pattern', TASK_READ, { task_id: 'bad id!' }],
    ['zero revision', TASK_PROGRESS, { ...VALID[TASK_PROGRESS], acceptance_version: 0 }],
    [
      'missing bevel set tuning',
      BEVEL_SET,
      { target: ref(), modifier: ref(ID2, 'modifier', 2, 0) },
    ],
    ['empty targets', OBSERVE, { targets: [], view: 'evaluated' }],
  ]
  it.each(gaps)(
    'enforces full generated constraints for %s beyond the SDK validator',
    async (_name, op, args) => {
      expect(validateJsonSchemaValue(schemas[op], args), op + ' sdk gap').toStrictEqual([])
      const { invoker, handlers } = setup([op])
      await reject(invoker, op, args, ctx(MAIN), 'invalid_params')
      expectNoHandlersCalled(handlers, op)
    },
  )

  const invalidCases: Array<[string, string, (args: TestArgs) => void]> = [
    ['missing required', TASK_READ, (a) => delete a.task_id],
    ['unknown field', TASK_READ, (a) => (a.extra = true)],
    ['self caller field', TASK_READ, (a) => (a.caller = MAIN)],
    ['self role field', TASK_PROGRESS, (a) => (a.role = 'main')],
    ['invalid uuid', OBSERVE, (a) => (a.targets![0].id = '11111111-2222-4333-8444-55555555555g')],
    ['revision zero', TASK_PROGRESS, (a) => (a.acceptance_version = 0)],
    ['revision unsafe', TASK_PROGRESS, (a) => (a.acceptance_version = MAX + 1)],
    ['ref revision zero', OBSERVE, (a) => (a.targets![0].revision = 0)],
    ['targets empty', OBSERVE, (a) => (a.targets = [])],
    ['targets duplicate', OBSERVE, (a) => (a.targets = [ref(), ref()])],
    [
      'targets same id revision',
      OBSERVE,
      (a) => (a.targets = [ref(ID1, 'object', 3, 0), ref(ID1, 'object', 4, 0)]),
    ],
    ['evidence ids duplicate', TASK_COMPLETE, (a) => (a.evidence_ids = ['ev-1', 'ev-1'])],
    ['vector duplicate', TASK_EVIDENCE, (a) => (a.evidence!.revision_vector = [ref(), ref()])],
    [
      'vector same id revision',
      TASK_EVIDENCE,
      (a) => (a.evidence!.revision_vector = [ref(ID1, 'object', 3, 0), ref(ID1, 'object', 4, 0)]),
    ],
    ['nested missing', TASK_CREATE, (a) => delete a.requirements!.budgets],
    ['nested extra', TASK_CREATE, (a) => (a.requirements!.extra = 'x')],
    [
      'nested negative budget',
      TASK_CREATE,
      (a) => (a.requirements!.budgets = [budget({ limit: -0.01 })]),
    ],
    ['evidence bad digest', TASK_EVIDENCE, (a) => (a.evidence!.content_sha256 = 'A'.repeat(64))],
    ['width zero', BEVEL_ADD, (a) => (a.width_mm = 0)],
    ['angle high', BEVEL_ADD, (a) => (a.angle_deg = 180.1)],
    ['segments fraction', BEVEL_ADD, (a) => (a.segments = 1.5)],
    ['boolean string', MOD_ENABLE, (a) => (a.enabled = 'true')],
    ['const keep live', MOD_BAKE, (a) => (a.persistence = 'keep_live')],
    ['persistence enum', BOOL_ADD, (a) => (a.persistence = 'later')],
    ['bevel set no tuning', BEVEL_SET, (a) => delete a.width_mm],
    ['bevel set bad tuning', BEVEL_SET, (a) => (a.width_mm = 0)],
    ['box missing length', BOX_CREATE, (a) => delete a.length_mm],
    ['box missing width', BOX_CREATE, (a) => delete a.width_mm],
    ['box missing height', BOX_CREATE, (a) => delete a.height_mm],
    ['box missing persistence', BOX_CREATE, (a) => delete a.persistence],
    ['box zero length', BOX_CREATE, (a) => (a.length_mm = 0)],
    ['box negative width', BOX_CREATE, (a) => (a.width_mm = -1)],
    ['box zero height', BOX_CREATE, (a) => (a.height_mm = 0)],
    ['box string length', BOX_CREATE, (a) => (a.length_mm = '10')],
    ['box nonfinite x', BOX_CREATE, (a) => (a.x_mm = Number.POSITIVE_INFINITY)],
    ['box keep live', BOX_CREATE, (a) => (a.persistence = 'keep_live')],
    ['box empty name', BOX_CREATE, (a) => (a.name = '')],
    ['box old target', BOX_CREATE, (a) => (a.target = ref())],
    ['box owner', BOX_CREATE, (a) => (a.owner = 'main')],
    ['box scope', BOX_CREATE, (a) => (a.scope = 'exclusive')],
    ['box extra field', BOX_CREATE, (a) => (a.extra = true)],
  ]
  it.each(invalidCases)(
    'rejects %s with invalid_params before dispatch',
    async (name, op, mutate) => {
      const args = clone(VALID[op])
      mutate(args)
      const { invoker, handlers } = setup([op])
      await reject(invoker, op, args, ctx(MAIN), 'invalid_params', name)
      expectNoHandlersCalled(handlers, name)
    },
  )

  const circular = clone(VALID[TASK_CREATE])
  const cycle = requirements()
  cycle.self = cycle
  circular.requirements = cycle
  const nonLosslessCases: Array<[string, string, unknown]> = [
    ['optional undefined', TASK_CREATE, { ...clone(VALID[TASK_CREATE]), parent_id: undefined }],
    [
      'nested undefined',
      TASK_CREATE,
      {
        ...clone(VALID[TASK_CREATE]),
        requirements: requirements({ budgets: [budget({ source: undefined })] }),
      },
    ],
    [
      'date object',
      TASK_CREATE,
      { ...clone(VALID[TASK_CREATE]), parent_id: new Date('2026-01-01T00:00:00.000Z') },
    ],
    ['bigint value', TASK_CREATE, { ...clone(VALID[TASK_CREATE]), parent_id: 1n }],
    ['circular value', TASK_CREATE, circular],
    ['nan width', BEVEL_ADD, { ...clone(VALID[BEVEL_ADD]), width_mm: Number.NaN }],
    ['nan box length', BOX_CREATE, { ...clone(VALID[BOX_CREATE]), length_mm: Number.NaN }],
  ]
  it.each(nonLosslessCases)('rejects non-lossless %s before dispatch', async (name, op, args) => {
    const { invoker, handlers } = setup([op])
    await reject(invoker, op, args, ctx(MAIN), 'invalid_params', name)
    expectNoHandlersCalled(handlers, name)
  })

  it('rejects caller-supplied identity and invalid caller facts', async () => {
    const { invoker, handlers } = setup([TASK_READ, TASK_PROGRESS])
    const noCaller = { session: SESSION, scope: EXCLUSIVE } as unknown as OperatorContext
    const forgedCaller = { ...clone(VALID[TASK_READ]), caller: MAIN, role: 'main' }
    await reject(
      invoker,
      TASK_READ,
      forgedCaller,
      noCaller,
      'caller_identity_required',
      'forged caller',
    )
    const forgedRole = {
      ...clone(VALID[TASK_PROGRESS]),
      caller: MAIN,
      role: 'main',
      authorization: 'exclusive',
    }
    await reject(invoker, TASK_PROGRESS, forgedRole, ctx(SUB), 'invalid_params', 'forged role')
    await reject(
      invoker,
      TASK_READ,
      { task_id: 't1', authorization: 'exclusive' },
      ctx(MAIN),
      'invalid_params',
      'forged auth',
    )
    expectNoHandlersCalled(handlers, 'forged identity')
    for (const caller of [{ id: '', role: 'main' }, { id: 'x', role: 'admin' }, null]) {
      const receipt = await invoker.invoke(TASK_READ, VALID[TASK_READ], {
        caller,
      } as unknown as OperatorContext)
      expectFailure(
        receipt,
        TASK_READ,
        'caller_identity_required',
        false,
        REJECTED,
        null,
        'invalid caller fact',
      )
    }
  })

  const noCaller = { session: SESSION, scope: EXCLUSIVE } as unknown as OperatorContext
  const inactive = ctx(MAIN, { session: { id: 's', active: false, authorized: true } })
  const unauthorized = ctx(MAIN, { session: { id: 's', active: true, authorized: false } })
  const noSession: OperatorContext = { caller: MAIN, scope: EXCLUSIVE }
  const blankCaller: OperatorContext = {
    caller: { id: '   ', role: 'main' },
    session: SESSION,
    scope: EXCLUSIVE,
  }
  const blankSession = ctx(MAIN, { session: { id: '   ', active: true, authorized: true } })
  const blankScope = ctx(MAIN, { scope: { id: '   ', kind: 'exclusive' } })
  const preconditionCases: Array<[string, string, TestArgs, OperatorContext, string, boolean]> = [
    ['unknown op', 'modeling_nope', {}, ctx(MAIN), 'unsupported', false],
    ['prototype op', 'toString', {}, ctx(MAIN), 'unsupported', false],
    ['unregistered op', TASK_READ, VALID[TASK_READ], ctx(MAIN), 'unsupported', false],
    ['missing caller', TASK_READ, VALID[TASK_READ], noCaller, 'caller_identity_required', true],
    ['sub main-only', TASK_CREATE, VALID[TASK_CREATE], ctx(SUB), 'scope_forbidden', true],
    ['P read no session', OBSERVE, VALID[OBSERVE], noSession, 'session_required', true],
    ['P read inactive', OBSERVE, VALID[OBSERVE], inactive, 'session_not_ready', true],
    ['P read unauthorized', OBSERVE, VALID[OBSERVE], unauthorized, 'scope_forbidden', true],
    ['P write no session', BEVEL_ADD, VALID[BEVEL_ADD], noSession, 'session_required', true],
    [
      'P write no scope',
      BEVEL_ADD,
      VALID[BEVEL_ADD],
      ctx(MAIN, { scope: null }),
      'scope_forbidden',
      true,
    ],
    [
      'P write narrow scope',
      BEVEL_SET,
      VALID[BEVEL_SET],
      ctx(MAIN, { scope: scopeFor(ID1) }),
      'scope_forbidden',
      true,
    ],
    ['blank caller id', TASK_READ, VALID[TASK_READ], blankCaller, 'caller_identity_required', true],
    ['blank session id', OBSERVE, VALID[OBSERVE], blankSession, 'session_required', true],
    ['blank scope id', BEVEL_ADD, VALID[BEVEL_ADD], blankScope, 'scope_forbidden', true],
  ]
  it.each(preconditionCases)(
    'rejects %s before dispatch',
    async (name, op, args, context, code, registered) => {
      const { invoker, handlers } = setup(registered ? [op] : [TASK_CREATE])
      await reject(invoker, op, args, context, code, name, registered)
      expectNoHandlersCalled(handlers, name)
    },
  )

  it('runs host-local without Blender session and P actions within authorized session and scope', async () => {
    const host = setup([TASK_PROGRESS, TASK_CREATE])
    await succeed(host.invoker, TASK_PROGRESS, VALID[TASK_PROGRESS], { caller: SUB })
    const dead = ctx(MAIN, {
      session: { id: 's', active: false, authorized: false },
      scope: null,
      checkpoint: null,
    })
    await succeed(host.invoker, TASK_CREATE, VALID[TASK_CREATE], dead)
    const p = setup([OBSERVE, BEVEL_SET])
    await succeed(p.invoker, OBSERVE, VALID[OBSERVE], { caller: SUB, session: SESSION })
    await succeed(p.invoker, BEVEL_SET, VALID[BEVEL_SET], ctx(MAIN, { scope: scopeFor(ID1, ID2) }))
    expect(host.handlers.get(TASK_PROGRESS)).toHaveBeenCalledTimes(1)
    expect(host.handlers.get(TASK_CREATE)).toHaveBeenCalledTimes(1)
    expect(p.handlers.get(OBSERVE)).toHaveBeenCalledTimes(1)
    expect(p.handlers.get(BEVEL_SET)).toHaveBeenCalledTimes(1)
  })

  it('keeps host-local task write exceptions off the Blender scene', async () => {
    const registry = createOperatorRegistry()
    const handler = vi.fn(async () => {
      throw new Error('ledger write failed')
    })
    registry.register(TASK_PROGRESS, handler)
    const receipt = await createOperatorInvoker(registry).invoke(
      TASK_PROGRESS,
      VALID[TASK_PROGRESS],
      { caller: MAIN },
    )
    expectFailure(receipt, TASK_PROGRESS, null, false, NEEDS, null, 'host-local write throw')
    expect(handler).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(receipt)).not.toContain('ledger write failed')
  })

  it('accepts valid host-local task targets and rejects invalid ones', async () => {
    const validDomain = {
      ok: true,
      committed: true,
      targets: [{ task_id: 'task-1', acceptance_version: 1 }],
      affected: [{ task_id: 'task-1', acceptance_version: 1 }],
    } as OperatorDomainResult
    const okRegistry = createOperatorRegistry()
    okRegistry.register(
      TASK_PROGRESS,
      vi.fn(async () => validDomain),
    )
    const okReceipt = await createOperatorInvoker(okRegistry).invoke(
      TASK_PROGRESS,
      VALID[TASK_PROGRESS],
      { caller: MAIN },
    )
    expectSuccess(okReceipt, TASK_PROGRESS, null, validDomain, 'valid task target')
    const badDomain = {
      ok: true,
      committed: true,
      targets: [{ task_id: 'task-1', acceptance_version: 0 }],
      affected: [{ task_id: 'task-1', acceptance_version: 1 }],
    } as OperatorDomainResult
    const badRegistry = createOperatorRegistry()
    const badHandler = vi.fn(async () => badDomain)
    badRegistry.register(TASK_PROGRESS, badHandler)
    const badReceipt = await createOperatorInvoker(badRegistry).invoke(
      TASK_PROGRESS,
      VALID[TASK_PROGRESS],
      { caller: MAIN },
    )
    expectFailure(badReceipt, TASK_PROGRESS, null, false, NEEDS, badDomain, 'invalid task target')
    expect(badHandler).toHaveBeenCalledTimes(1)
  })

  it('never reports a precondition rejection as compensated', async () => {
    const { invoker, handlers } = setup([BEVEL_ADD])
    const verifyRestoration = vi.fn(() => RESTORED)
    const args = { ...clone(VALID[BEVEL_ADD]), width_mm: 0 }
    const receipt = await reject(
      invoker,
      BEVEL_ADD,
      args,
      ctx(MAIN, { verifyRestoration }),
      'invalid_params',
      'precondition with restoration fact',
    )
    expect(receipt.failure?.recovery).toBe(REJECTED)
    expect(verifyRestoration).not.toHaveBeenCalled()
    expectNoHandlersCalled(handlers, 'precondition with restoration fact')
  })

  const consumeRun = async (
    consume: boolean | undefined,
    persistence: OperatorPersistence,
    context: OperatorContext,
  ) => {
    const registry = createOperatorRegistry()
    const handler = vi.fn(async (args: Readonly<JsonObject>) =>
      domainOk(BOOL_ADD, args as TestArgs),
    )
    registry.register(BOOL_ADD, handler)
    const args: TestArgs = { ...clone(VALID[BOOL_ADD]), persistence }
    if (consume === undefined) delete args.consume_cutter
    else args.consume_cutter = consume
    const receipt = await createOperatorInvoker(registry).invoke(BOOL_ADD, args, context)
    return { receipt, handler, args }
  }
  const noCheckpoint = ctx(MAIN, { checkpoint: null })
  const consumeRejected: Array<[string, boolean, OperatorPersistence, OperatorContext, string]> = [
    ['without bake', true, 'keep_live', ctx(MAIN), 'invalid_params'],
    ['without checkpoint', true, 'bake', noCheckpoint, 'unsupported'],
    [
      'with unverified checkpoint',
      true,
      'bake',
      ctx(MAIN, { checkpoint: { ...CHECKPOINT, verified: false } }),
      'unsupported',
    ],
    [
      'with cutter out of scope',
      true,
      'bake',
      ctx(MAIN, { scope: scopeFor(ID1) }),
      'scope_forbidden',
    ],
  ]
  it.each(consumeRejected)(
    'rejects consuming the cutter %s',
    async (name, consume, persistence, context, code) => {
      const { receipt, handler } = await consumeRun(consume, persistence, context)
      expectFailure(receipt, BOOL_ADD, code, false, REJECTED, null, name)
      expect(handler, name).not.toHaveBeenCalled()
    },
  )
  const consumeAccepted: Array<
    [string, boolean | undefined, OperatorPersistence, OperatorContext]
  > = [
    ['consume with all facts', true, 'bake', ctx(MAIN, { scope: scopeFor(ID1, ID2) })],
    ['default keeps cutter', undefined, 'keep_live', noCheckpoint],
  ]
  it.each(consumeAccepted)(
    'accepts boolean add when it %s',
    async (name, consume, persistence, context) => {
      const { receipt, handler, args } = await consumeRun(consume, persistence, context)
      expectSuccess(receipt, BOOL_ADD, persistence, domainOk(BOOL_ADD, args), name)
      expect(handler, name).toHaveBeenCalledTimes(1)
      expect(handler.mock.calls[0][0], name).toStrictEqual(args)
      if (consume === undefined)
        expect('consume_cutter' in handler.mock.calls[0][0], name).toBe(false)
    },
  )

  const runDomain = async (
    op: string,
    args: TestArgs,
    domain: unknown,
    context: OperatorContext,
  ) => {
    const registry = createOperatorRegistry()
    const handler = vi.fn(async () => domain as OperatorDomainResult)
    registry.register(op, handler)
    const receipt = await createOperatorInvoker(registry).invoke(op, args, context)
    return { receipt, handler }
  }
  const writeRun = (domain: unknown, context: OperatorContext = ctx(MAIN)) =>
    runDomain(BEVEL_ADD, VALID[BEVEL_ADD], domain, context)
  it('forms write success only on explicit ok, committed and matching persistence', async () => {
    const success: OperatorDomainResult = {
      ok: true,
      committed: true,
      persistence: 'keep_live',
      targets: [ref()],
      affected: [ref(ID1, 'object', 4, 0)],
      observations: [OBSERVATION],
      artifacts: [ARTIFACT],
      raw_extra: { note: 'kept' },
    }
    const { receipt, handler } = await writeRun(success)
    expectSuccess(receipt, BEVEL_ADD, 'keep_live', success)
    const summary = JSON.stringify(receipt.summary)
    expect(summary).not.toContain('FULL_SCENE_PAYLOAD')
    expect(summary).not.toContain('raw_extra')
    expect(summary).not.toContain('degraded')
    expect(receipt.summary).toMatchObject({
      targets: 1,
      affected: 1,
      observations: 1,
      artifacts: 1,
    })
    expect(handler).toHaveBeenCalledTimes(1)
  })

  const bevelSuccess = domainOk(BEVEL_ADD, VALID[BEVEL_ADD])
  const uncommitted: OperatorDomainResult = {
    ...bevelSuccess,
    committed: false,
    raw: 'uncommitted',
  }
  const partial = domainFail(CONFLICT, true, NEEDS, { raw: 'partial' })
  const rejected = domainFail(MISSING, false, REJECTED, { raw: 'rejected' })
  const illegalCode = domainFail('SECRET_BACKEND_STACK', false, REJECTED)
  const missingPersistence: OperatorDomainResult = {
    ok: true,
    committed: true,
    targets: bevelSuccess.targets,
    affected: bevelSuccess.affected,
  }
  const wrongPersistence: OperatorDomainResult = {
    ...bevelSuccess,
    persistence: 'bake',
    raw: 'mismatch',
  }
  const okTrueOnly: OperatorDomainResult = {
    ok: true,
    persistence: 'keep_live',
    targets: bevelSuccess.targets,
    affected: bevelSuccess.affected,
    observations: [],
    artifacts: [],
  }
  const emptyDomain: OperatorDomainResult = {}
  const contradictory: OperatorDomainResult = {
    ...bevelSuccess,
    failure: { code: CONFLICT, scene_changed: true, recovery: NEEDS },
  }
  const malformedTargets = {
    ...bevelSuccess,
    targets: 'bad',
  } as unknown as OperatorDomainResult
  const claimed = domainFail(CONFLICT, false, 'compensated', { raw: 'claim' })
  const mismatched = { ...claimed, compensation: { ...RESTORED, digest: 'other' } }
  const verified = { ...claimed, compensation: RESTORED, raw: 'restored' }
  const invalidAffected = {
    ...bevelSuccess,
    affected: [{ ...ref(), revision: 0 }],
  } as unknown as OperatorDomainResult
  const restoredCtx = ctx(MAIN, { verifyRestoration: () => RESTORED })
  const writeFailureCases: Array<
    [string, OperatorDomainResult, string, Scene, Recovery, OperatorContext]
  > = [
    ['uncommitted', uncommitted, RECOVERY, 'unknown', NEEDS, ctx(MAIN)],
    ['ok true without committed', okTrueOnly, RECOVERY, 'unknown', NEEDS, ctx(MAIN)],
    ['empty domain', emptyDomain, RECOVERY, 'unknown', NEEDS, ctx(MAIN)],
    ['partial failure', partial, CONFLICT, true, NEEDS, ctx(MAIN)],
    ['domain rejected', rejected, MISSING, false, REJECTED, ctx(MAIN)],
    ['illegal code', illegalCode, RECOVERY, false, REJECTED, ctx(MAIN)],
    ['missing persistence', missingPersistence, RECOVERY, true, NEEDS, ctx(MAIN)],
    ['wrong persistence', wrongPersistence, RECOVERY, true, NEEDS, ctx(MAIN)],
    ['malformed targets', malformedTargets, RECOVERY, true, NEEDS, ctx(MAIN)],
    ['invalid affected revision', invalidAffected, RECOVERY, true, NEEDS, ctx(MAIN)],
    ['contradictory failure', contradictory, CONFLICT, true, NEEDS, ctx(MAIN)],
    [
      'rejected with restoration proof',
      domainFail(MISSING, false, REJECTED, { compensation: RESTORED }),
      MISSING,
      false,
      REJECTED,
      restoredCtx,
    ],
    ['self-asserted compensation', claimed, CONFLICT, 'unknown', NEEDS, ctx(MAIN)],
    ['replay only', verified, CONFLICT, 'unknown', NEEDS, ctx(MAIN)],
    ['mismatched proof', mismatched, CONFLICT, 'unknown', NEEDS, restoredCtx],
    [
      'no checkpoint',
      verified,
      CONFLICT,
      'unknown',
      NEEDS,
      ctx(MAIN, { checkpoint: null, verifyRestoration: () => RESTORED }),
    ],
    [
      'unverified checkpoint',
      verified,
      CONFLICT,
      'unknown',
      NEEDS,
      ctx(MAIN, {
        checkpoint: { ...CHECKPOINT, verified: false },
        verifyRestoration: () => RESTORED,
      }),
    ],
    [
      'other checkpoint',
      verified,
      CONFLICT,
      'unknown',
      NEEDS,
      ctx(MAIN, {
        checkpoint: { ...CHECKPOINT, id: 'cp-other' },
        verifyRestoration: () => RESTORED,
      }),
    ],
    [
      'restoration digest mismatch',
      verified,
      CONFLICT,
      'unknown',
      NEEDS,
      ctx(MAIN, { verifyRestoration: () => ({ ...RESTORED, digest: 'other' }) }),
    ],
    [
      'restoration checkpoint mismatch',
      verified,
      CONFLICT,
      'unknown',
      NEEDS,
      ctx(MAIN, { verifyRestoration: () => ({ ...RESTORED, checkpoint_id: 'cp-other' }) }),
    ],
    ['verified compensation', verified, CONFLICT, false, 'compensated', restoredCtx],
  ]
  it.each(writeFailureCases)(
    'maps write outcome %s',
    async (name, domain, code, scene, recovery, context) => {
      const { receipt, handler } = await writeRun(domain, context)
      expectFailure(receipt, BEVEL_ADD, code, scene, recovery, domain, name)
      expect(handler, name).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(receipt.summary), name).not.toContain('SECRET_')
    },
  )

  const consumeArgs: TestArgs = {
    ...clone(VALID[BOOL_ADD]),
    consume_cutter: true,
    persistence: 'bake',
  }
  const consumeFacts = domainOk(BOOL_ADD, consumeArgs)
  const keepArgs = clone(VALID[BOOL_ADD])
  const keepFacts = domainOk(BOOL_ADD, keepArgs)
  const keepFalseArgs: TestArgs = { ...clone(VALID[BOOL_ADD]), consume_cutter: false }
  const keepFalseFacts = domainOk(BOOL_ADD, keepFalseArgs)
  const taskSuccess = domainOk(TASK_PROGRESS, VALID[TASK_PROGRESS])
  const newModifier = ref(ID3, 'modifier', 1, 0)
  const extraAffected: OperatorDomainResult = {
    ...bevelSuccess,
    affected: [...(bevelSuccess.affected ?? []), newModifier],
  }
  const incompleteDomainCases: Array<
    [
      string,
      string,
      TestArgs,
      OperatorDomainResult,
      OperatorContext,
      string | null,
      Scene,
      Recovery,
    ]
  > = [
    [
      'write bare ok committed persistence',
      BEVEL_ADD,
      VALID[BEVEL_ADD],
      { ok: true, committed: true, persistence: 'keep_live' },
      ctx(MAIN),
      RECOVERY,
      true,
      NEEDS,
    ],
    [
      'write empty targets',
      BEVEL_ADD,
      VALID[BEVEL_ADD],
      { ...bevelSuccess, targets: [] },
      ctx(MAIN),
      RECOVERY,
      true,
      NEEDS,
    ],
    [
      'write empty affected',
      BEVEL_ADD,
      VALID[BEVEL_ADD],
      { ...bevelSuccess, affected: [] },
      ctx(MAIN),
      RECOVERY,
      true,
      NEEDS,
    ],
    [
      'write primary target mismatch',
      BEVEL_ADD,
      VALID[BEVEL_ADD],
      { ...bevelSuccess, targets: [ref(ID2, 'object', 3, 0)] },
      ctx(MAIN),
      RECOVERY,
      true,
      NEEDS,
    ],
    [
      'write affected revision not advanced',
      BEVEL_ADD,
      VALID[BEVEL_ADD],
      { ...bevelSuccess, affected: [ref()] },
      ctx(MAIN),
      RECOVERY,
      true,
      NEEDS,
    ],
    [
      'write consumed cutter missing from affected',
      BOOL_ADD,
      consumeArgs,
      {
        ...consumeFacts,
        affected: (consumeFacts.affected ?? []).filter(
          (entry) => !('id' in entry) || entry.id !== ID2,
        ),
      },
      ctx(MAIN, { scope: scopeFor(ID1, ID2) }),
      RECOVERY,
      true,
      NEEDS,
    ],
    [
      'write undeclared cutter reported affected',
      BOOL_ADD,
      keepArgs,
      { ...keepFacts, affected: [...(keepFacts.affected ?? []), ref(ID2, 'object', 1, 0)] },
      ctx(MAIN, { scope: scopeFor(ID1) }),
      RECOVERY,
      true,
      NEEDS,
    ],
    [
      'write undeclared extra resource reported affected',
      BOOL_ADD,
      keepFalseArgs,
      {
        ...keepFalseFacts,
        affected: [...(keepFalseFacts.affected ?? []), ref(ID3, 'mesh', 1, 0)],
      },
      ctx(MAIN, { scope: scopeFor(ID1) }),
      RECOVERY,
      true,
      NEEDS,
    ],
    [
      'host write wrong task id',
      TASK_PROGRESS,
      VALID[TASK_PROGRESS],
      { ...taskSuccess, targets: [taskRef('task-other', 1)] },
      { caller: MAIN },
      null,
      false,
      NEEDS,
    ],
    [
      'read complete without observations',
      OBSERVE,
      VALID[OBSERVE],
      { ok: true, complete: true, targets: [ref()] },
      ctx(MAIN),
      'unsupported',
      false,
      REJECTED,
    ],
    [
      'read observation view mismatch',
      OBSERVE,
      VALID[OBSERVE],
      {
        ok: true,
        complete: true,
        targets: [ref()],
        observations: [{ ...OBSERVATION, view: 'base' }],
      },
      ctx(MAIN),
      'unsupported',
      false,
      REJECTED,
    ],
    [
      'read observation target mismatch',
      OBSERVE,
      VALID[OBSERVE],
      {
        ok: true,
        complete: true,
        targets: [ref()],
        observations: [
          { ...OBSERVATION, target: ref(ID2, 'object', 3, 0), revisions: { [ID2]: 3 } },
        ],
      },
      ctx(MAIN),
      'unsupported',
      false,
      REJECTED,
    ],
    [
      'read affected must stay empty',
      OBSERVE,
      VALID[OBSERVE],
      {
        ok: true,
        complete: true,
        targets: [ref()],
        observations: [OBSERVATION],
        affected: [ref(ID1, 'object', 4, 0)],
      },
      ctx(MAIN),
      'unsupported',
      true,
      NEEDS,
    ],
    [
      'host read wrong task id',
      TASK_READ,
      VALID[TASK_READ],
      { ok: true, complete: true, targets: [taskRef('task-other', 1)] },
      { caller: MAIN },
      null,
      false,
      REJECTED,
    ],
    [
      'write extra modifier outside resource scope',
      BEVEL_ADD,
      VALID[BEVEL_ADD],
      extraAffected,
      ctx(MAIN, { scope: scopeFor(ID1) }),
      RECOVERY,
      true,
      NEEDS,
    ],
    [
      'write conflicting affected revisions',
      BEVEL_ADD,
      VALID[BEVEL_ADD],
      {
        ...bevelSuccess,
        affected: [ref(ID1, 'object', 4, 0), ref(ID1, 'object', 5, 0)],
      },
      ctx(MAIN),
      RECOVERY,
      true,
      NEEDS,
    ],
    [
      'write retained cutter reported affected under exclusive scope',
      BOOL_ADD,
      keepFalseArgs,
      {
        ...keepFalseFacts,
        affected: [...(keepFalseFacts.affected ?? []), ref(ID2, 'object', 1, 0)],
      },
      ctx(MAIN),
      RECOVERY,
      true,
      NEEDS,
    ],
    [
      'host write wrong task version',
      TASK_PROGRESS,
      VALID[TASK_PROGRESS],
      {
        ...taskSuccess,
        targets: [taskRef('task-1', 4)],
        affected: [taskRef('task-1', 4)],
      },
      { caller: MAIN },
      null,
      false,
      NEEDS,
    ],
  ]
  it.each(incompleteDomainCases)(
    'rejects incomplete domain facts: %s',
    async (name, op, args, domain, context, code, scene, recovery) => {
      const { receipt, handler } = await runDomain(op, args, domain, context)
      expectFailure(receipt, op, code, scene, recovery, domain, name)
      expect(handler, name).toHaveBeenCalledTimes(1)
    },
  )

  const retainedCutterCases: Array<[string, boolean | undefined]> = [
    ['omitted', undefined],
    ['false', false],
  ]
  it.each(retainedCutterCases)(
    'allows read-only cutter outside write scope when consume_cutter is %s',
    async (_name, consume) => {
      const args = clone(VALID[BOOL_ADD])
      if (consume === undefined) delete args.consume_cutter
      else args.consume_cutter = consume
      const domain = domainOk(BOOL_ADD, args)
      const { receipt, handler } = await runDomain(
        BOOL_ADD,
        args,
        domain,
        ctx(MAIN, { scope: scopeFor(ID1) }),
      )
      expectSuccess(receipt, BOOL_ADD, 'keep_live', domain, 'retained cutter scope')
      expect(receipt.affected).toStrictEqual([advancedRef(ref())])
      expect(receipt.affected.some((entry) => 'id' in entry && entry.id === ID2)).toBe(false)
      expect(handler).toHaveBeenCalledTimes(1)
    },
  )

  const extraModifierCases: Array<[string, OperatorContext]> = [
    ['exclusive', ctx(MAIN)],
    ['resource scope covering new modifier', ctx(MAIN, { scope: scopeFor(ID1, ID3) })],
  ]
  it.each(extraModifierCases)(
    'accepts newly created modifier in affected under %s',
    async (name, context) => {
      const { receipt, handler } = await runDomain(
        BEVEL_ADD,
        VALID[BEVEL_ADD],
        extraAffected,
        context,
      )
      expectSuccess(receipt, BEVEL_ADD, 'keep_live', extraAffected, name)
      expect(handler, name).toHaveBeenCalledTimes(1)
    },
  )

  const reviseArgs: TestArgs = {
    task_id: 'task-1',
    acceptance_version: 1,
    requirements: requirements(),
    reason: 'r',
    source: 's',
  }
  const reviseDomain: OperatorDomainResult = {
    ok: true,
    committed: true,
    targets: [taskRef('task-1', 1)],
    affected: [taskRef('task-1', 2)],
  }
  it('accepts task revise advancing only affected acceptance version', async () => {
    const { receipt, handler } = await runDomain(TASK_REVISE, reviseArgs, reviseDomain, {
      caller: MAIN,
    })
    expectSuccess(receipt, TASK_REVISE, null, reviseDomain, 'task revise')
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('calls verifyRestoration only after a compensation claim needs review', async () => {
    const order: string[] = []
    const seen: OperatorCheckpointFact[] = []
    const verifyRestoration = vi.fn((checkpoint: OperatorCheckpointFact) => {
      order.push('verify')
      seen.push(checkpoint)
      return RESTORED
    })
    const context = ctx(MAIN, { verifyRestoration })
    const run = async (op: string, handler: DomainHandler) => {
      const registry = createOperatorRegistry()
      registry.register(op, vi.fn(handler))
      return createOperatorInvoker(registry).invoke(op, VALID[op], context)
    }
    const claimed = domainFail(CONFLICT, false, 'compensated', { compensation: RESTORED })
    const receipt = await run(BEVEL_ADD, async () => {
      order.push('handler')
      return claimed
    })
    expectFailure(
      receipt,
      BEVEL_ADD,
      CONFLICT,
      false,
      'compensated',
      claimed,
      'ordered verification',
    )
    expect(order).toStrictEqual(['handler', 'verify'])
    expect(seen).toStrictEqual([CHECKPOINT])
    verifyRestoration.mockClear()
    const successDomain = domainOk(BEVEL_ADD, VALID[BEVEL_ADD])
    const success = await run(BEVEL_ADD, async () => successDomain)
    expectSuccess(success, BEVEL_ADD, 'keep_live', successDomain, 'no verify on success')
    expect(verifyRestoration).not.toHaveBeenCalled()
    const rejectedDomain = domainFail(MISSING, false, REJECTED)
    const rejected = await run(BEVEL_ADD, async () => rejectedDomain)
    expectFailure(
      rejected,
      BEVEL_ADD,
      MISSING,
      false,
      REJECTED,
      rejectedDomain,
      'no verify on rejection',
    )
    expect(verifyRestoration).not.toHaveBeenCalled()
    const readDomain: OperatorDomainResult = {
      ok: true,
      complete: true,
      targets: [ref()],
      observations: [OBSERVATION],
    }
    const read = await run(OBSERVE, async () => readDomain)
    expectSuccess(read, OBSERVE, null, readDomain, 'no verify on read')
    expect(verifyRestoration).not.toHaveBeenCalled()
    const readClaim = domainFail(CONFLICT, false, 'compensated', { compensation: RESTORED })
    const readFailed = await run(OBSERVE, async () => readClaim)
    expectFailure(
      readFailed,
      OBSERVE,
      CONFLICT,
      'unknown',
      NEEDS,
      readClaim,
      'no verify on read claim',
    )
    expect(verifyRestoration).not.toHaveBeenCalled()
  })

  it('stays conservative when verifyRestoration throws', async () => {
    const verifyRestoration = vi.fn(() => {
      throw new Error('verification failed')
    })
    const claimed = domainFail(CONFLICT, false, 'compensated', { compensation: RESTORED })
    const registry = createOperatorRegistry()
    registry.register(
      BEVEL_ADD,
      vi.fn(async () => claimed),
    )
    const receipt = await createOperatorInvoker(registry).invoke(
      BEVEL_ADD,
      VALID[BEVEL_ADD],
      ctx(MAIN, { verifyRestoration }),
    )
    expectFailure(receipt, BEVEL_ADD, CONFLICT, 'unknown', NEEDS, claimed, 'verification throws')
    expect(verifyRestoration).toHaveBeenCalledTimes(1)
  })

  const nonObjectDomains: Array<[string, unknown]> = [
    ['null', null],
    ['array', []],
    ['string', 'ok'],
    ['undefined', undefined],
    ['non-lossless', { ok: true, committed: true, bad: 1n }],
  ]
  it.each(nonObjectDomains)('does not treat %s domain result as success', async (name, domain) => {
    const { receipt, handler } = await writeRun(domain)
    expectFailure(receipt, BEVEL_ADD, RECOVERY, 'unknown', NEEDS, null, name)
    expect(handler, name).toHaveBeenCalledTimes(1)
  })

  const invokeHandler = async (op: string, handler: DomainHandler) => {
    const registry = createOperatorRegistry()
    registry.register(op, vi.fn(handler))
    return createOperatorInvoker(registry).invoke(op, VALID[op], ctx(MAIN))
  }
  const incomplete: OperatorDomainResult = {
    ok: true,
    targets: [ref()],
    observations: [OBSERVATION],
    raw: 'incomplete',
  }
  const readFailed: OperatorDomainResult = {
    ok: false,
    complete: false,
    failure: { code: MISSING, scene_changed: false, recovery: REJECTED },
    raw: 'missing',
  }
  const illegalRead: OperatorDomainResult = {
    ok: false,
    failure: { code: 'SECRET_READ_STACK', scene_changed: false, recovery: REJECTED },
  }
  const readUnknownScene: OperatorDomainResult = {
    ok: false,
    complete: false,
    failure: { code: MISSING, scene_changed: 'unknown', recovery: REJECTED },
    raw: 'unknown-scene',
  }
  const readTargetNull = {
    ok: true,
    complete: true,
    targets: [null],
    observations: [OBSERVATION],
  } as unknown as OperatorDomainResult
  const readObservationInvalid = {
    ok: true,
    complete: true,
    targets: [ref()],
    observations: [{ coverage: 'invalid' }],
  } as unknown as OperatorDomainResult
  const readArtifactInvalid = {
    ok: true,
    complete: true,
    targets: [ref()],
    observations: [OBSERVATION],
    artifacts: [{ reference: 'invalid' }],
  } as unknown as OperatorDomainResult
  const readRevisionsEmpty: OperatorDomainResult = {
    ok: true,
    complete: true,
    targets: [ref()],
    observations: [{ ...OBSERVATION, revisions: {} }],
  }
  const readRevisionsMismatch: OperatorDomainResult = {
    ok: true,
    complete: true,
    targets: [ref()],
    observations: [{ ...OBSERVATION, revisions: { [ID1]: 4 } }],
  }
  const thrownReadCases: Array<[string, string, DomainHandler, string, Scene, Recovery, unknown]> =
    [
      [
        'write throw',
        BEVEL_ADD,
        () => {
          throw new Error('SECRET_STACK_DUMP')
        },
        RECOVERY,
        'unknown',
        NEEDS,
        null,
      ],
      [
        'read throw',
        OBSERVE,
        async () => {
          throw new Error('SECRET_READ_DUMP')
        },
        'unsupported',
        false,
        REJECTED,
        null,
      ],
      [
        'read null',
        OBSERVE,
        async () => null as unknown as OperatorDomainResult,
        'unsupported',
        false,
        REJECTED,
        null,
      ],
      ['read empty', OBSERVE, async () => ({}), 'unsupported', false, REJECTED, {}],
      [
        'read incomplete',
        OBSERVE,
        async () => incomplete,
        'modeling_coverage_incomplete',
        false,
        REJECTED,
        incomplete,
      ],
      ['read failed', OBSERVE, async () => readFailed, MISSING, false, REJECTED, readFailed],
      [
        'read unknown scene',
        OBSERVE,
        async () => readUnknownScene,
        MISSING,
        'unknown',
        NEEDS,
        readUnknownScene,
      ],
      [
        'read target null',
        OBSERVE,
        async () => readTargetNull,
        'unsupported',
        false,
        REJECTED,
        readTargetNull,
      ],
      [
        'read invalid observation',
        OBSERVE,
        async () => readObservationInvalid,
        'unsupported',
        false,
        REJECTED,
        readObservationInvalid,
      ],
      [
        'read invalid artifact',
        OBSERVE,
        async () => readArtifactInvalid,
        'unsupported',
        false,
        REJECTED,
        readArtifactInvalid,
      ],
      [
        'read revisions empty',
        OBSERVE,
        async () => readRevisionsEmpty,
        'unsupported',
        false,
        REJECTED,
        readRevisionsEmpty,
      ],
      [
        'read revisions mismatch',
        OBSERVE,
        async () => readRevisionsMismatch,
        'unsupported',
        false,
        REJECTED,
        readRevisionsMismatch,
      ],
      [
        'read illegal code',
        OBSERVE,
        async () => illegalRead,
        'unsupported',
        false,
        REJECTED,
        illegalRead,
      ],
    ]
  it.each(thrownReadCases)(
    'maps %s strictly',
    async (name, op, handler, code, scene, recovery, domain) => {
      const receipt = await invokeHandler(op, handler)
      expectFailure(receipt, op, code, scene, recovery, domain, name)
      expect(JSON.stringify(receipt.summary), name).not.toContain('SECRET_')
      if (name.includes('throw')) expect(JSON.stringify(receipt), name).not.toContain('DUMP')
    },
  )

  it('reports read success only on explicit complete with null persistence', async () => {
    const readSuccess: OperatorDomainResult = {
      ok: true,
      complete: true,
      targets: [ref()],
      observations: [OBSERVATION],
      artifacts: [ARTIFACT],
      persistence: 'bake',
      raw: 'read',
    }
    const receipt = await invokeHandler(OBSERVE, async () => readSuccess)
    expectSuccess(receipt, OBSERVE, null, readSuccess, 'read ok')
    const summary = JSON.stringify(receipt.summary)
    expect(summary).not.toContain('FULL_SCENE_PAYLOAD')
    expect(summary).not.toContain('raw')
    expect(summary).not.toContain('degraded')
    expect(receipt.summary).toMatchObject({
      targets: 1,
      affected: 0,
      observations: 1,
      artifacts: 1,
    })
    const multiRevision: OperatorDomainResult = {
      ok: true,
      complete: true,
      targets: [ref()],
      observations: [{ ...OBSERVATION, revisions: { [ID1]: 3, [ID2]: 5 } }],
    }
    const multiReceipt = await invokeHandler(OBSERVE, async () => multiRevision)
    expectSuccess(multiReceipt, OBSERVE, null, multiRevision, 'read multiple revisions')
  })

  it('projects artifact references and keeps raw extensions only in domain', async () => {
    const rawArtifactDomain: OperatorDomainResult = {
      ok: true,
      complete: true,
      targets: [ref()],
      observations: [OBSERVATION],
      artifacts: [{ id: 'ev-img', kind: 'image', reference: 'img-1', mime: 'image/png' }],
    }
    const receipt = await invokeHandler(OBSERVE, async () => rawArtifactDomain)
    expect(receipt, 'artifact projection').toMatchObject({
      version: 1,
      ok: true,
      op: OBSERVE,
      persistence: null,
      failure: null,
    })
    expect(receipt.targets).toStrictEqual([ref()])
    expect(receipt.affected).toStrictEqual([])
    expect(receipt.observations).toStrictEqual([OBSERVATION])
    expect(receipt.artifacts).toStrictEqual([{ id: 'ev-img', kind: 'image', reference: 'img-1' }])
    expect(receipt.domain).toStrictEqual(rawArtifactDomain)
    expect(receipt.summary).toStrictEqual({
      ok: true,
      op: OBSERVE,
      persistence: null,
      targets: 1,
      affected: 0,
      observations: 1,
      artifacts: 1,
      failure: null,
    })
    const summary = JSON.stringify(receipt.summary)
    expect(summary).not.toContain('mime')
    expect(summary).not.toContain('image/png')
    expectLossless(receipt)
  })

  it('keeps verdicts out of operation status and never lets domain data overwrite the envelope', async () => {
    const failEval = domainOk(BEVEL_ADD, VALID[BEVEL_ADD], {
      evaluation: { verdict: 'fail' },
      observations: [OBSERVATION],
      raw: 'kept',
    })
    const okReceipt = await invokeHandler(BEVEL_ADD, async () => failEval)
    expectSuccess(okReceipt, BEVEL_ADD, 'keep_live', failEval)
    expect(okReceipt.ok).toBe(true)
    expect(JSON.stringify(okReceipt.summary)).not.toContain('FULL_SCENE_PAYLOAD')
    expect(JSON.stringify(okReceipt.summary)).not.toContain('degraded')
    expect(JSON.stringify(okReceipt.summary)).not.toContain('evaluation')
    const passOnFailure = domainFail(CONFLICT, false, REJECTED, {
      evaluation: { verdict: 'pass' },
      raw: 'kept',
    })
    const failedReceipt = await invokeHandler(BEVEL_ADD, async () => passOnFailure)
    expectFailure(failedReceipt, BEVEL_ADD, CONFLICT, false, REJECTED, passOnFailure, 'pass eval')
    expect(failedReceipt.ok).toBe(false)
    expect(JSON.stringify(failedReceipt.summary)).not.toContain('evaluation')
    const forged = domainOk(BEVEL_ADD, VALID[BEVEL_ADD], {
      version: 99,
      op: TASK_CREATE,
      receipt: { ok: false, version: 7 },
      summary: 'forged',
      raw: 'kept',
    })
    const forgedReceipt = await invokeHandler(BEVEL_ADD, async () => forged)
    expectSuccess(forgedReceipt, BEVEL_ADD, 'keep_live', forged, 'forged')
    expect(forgedReceipt.version).toBe(1)
    expect(forgedReceipt.op).toBe(BEVEL_ADD)
    expect(forgedReceipt.summary).not.toBe('forged')
    expect(forgedReceipt.failure).toBeNull()
  })

  it('snapshots arguments before deferred execution so later caller mutation cannot change the call', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const received: Array<Readonly<JsonObject>> = []
    const handler = vi.fn(async (args: Readonly<JsonObject>) => {
      received.push(args)
      await gate
      return domainOk(BEVEL_ADD, args as TestArgs)
    })
    const registry = createOperatorRegistry()
    registry.register(BEVEL_ADD, handler)
    const args = clone(VALID[BEVEL_ADD])
    const pending = createOperatorInvoker(registry).invoke(BEVEL_ADD, args, ctx(MAIN))
    args.target = ref(ID2, 'object', 99, 1)
    args.width_mm = 999
    args.persistence = 'bake'
    delete args.segments
    args.injected = true
    release()
    const receipt = await pending
    expectSuccess(receipt, BEVEL_ADD, 'keep_live', domainOk(BEVEL_ADD, VALID[BEVEL_ADD]))
    expect(handler).toHaveBeenCalledTimes(1)
    expect(received[0]).toStrictEqual(VALID[BEVEL_ADD])
    expect(received[0]).not.toBe(args)
  })
})

describe('protected base-primitive creation receipts', () => {
  const baseDomain = () => creationDomain(VALID[BOX_CREATE] as TestArgs)
  const runBox = async (
    domain: unknown,
    context: OperatorContext = ctx(MAIN),
    args: TestArgs = VALID[BOX_CREATE] as TestArgs,
  ) => {
    const registry = createOperatorRegistry()
    const handler = vi.fn(async () => domain as OperatorDomainResult)
    registry.register(BOX_CREATE, handler)
    const receipt = await createOperatorInvoker(registry).invoke(BOX_CREATE, args, context)
    return { receipt, handler }
  }

  it('accepts a named creation only with exclusive session, bake intent, both new refs and evaluated evidence', async () => {
    const domain = baseDomain()
    for (const caller of [MAIN, SUB]) {
      const { receipt, handler } = await runBox(domain, ctx(caller))
      expectSuccess(receipt, BOX_CREATE, 'bake', domain, 'box ' + caller.role)
      expect(receipt.targets).toStrictEqual([])
      expect(receipt.affected).toStrictEqual([CREATED_OBJECT, CREATED_MESH])
      expect(receipt.summary).toStrictEqual({
        ok: true,
        op: BOX_CREATE,
        persistence: 'bake',
        targets: 0,
        affected: 2,
        observations: 1,
        artifacts: 1,
        failure: null,
      })
      expect(handler).toHaveBeenCalledTimes(1)
    }
  })

  it('rejects creation without explicit exclusive scope or session before dispatch', async () => {
    const cases: Array<[string, OperatorContext, string]> = [
      ['no session', { caller: MAIN, scope: EXCLUSIVE }, 'session_required'],
      ['inactive', ctx(MAIN, { session: { ...SESSION, active: false } }), 'session_not_ready'],
      [
        'unauthorized',
        ctx(MAIN, { session: { ...SESSION, authorized: false } }),
        'scope_forbidden',
      ],
      ['no scope', { caller: MAIN, session: SESSION }, 'scope_forbidden'],
      ['resource scope', ctx(MAIN, { scope: scopeFor(ID1) }), 'scope_forbidden'],
      ['resource scope both', ctx(MAIN, { scope: scopeFor(ID1, ID2) }), 'scope_forbidden'],
    ]
    for (const [name, context, code] of cases) {
      const registry = createOperatorRegistry()
      const handler = vi.fn(async () => baseDomain())
      registry.register(BOX_CREATE, handler)
      const receipt = await createOperatorInvoker(registry).invoke(
        BOX_CREATE,
        VALID[BOX_CREATE],
        context,
      )
      expectFailure(receipt, BOX_CREATE, code, false, REJECTED, null, name)
      expect(handler, name).not.toHaveBeenCalled()
    }
  })

  const forgedCases: Array<[string, (domain: OperatorDomainResult) => void]> = [
    ['old target present', (d) => (d.targets = [CREATED_OBJECT])],
    ['affected missing mesh', (d) => (d.affected = [CREATED_OBJECT])],
    ['affected missing object', (d) => (d.affected = [CREATED_MESH])],
    ['affected swapped order', (d) => (d.affected = [CREATED_MESH, CREATED_OBJECT])],
    [
      'affected duplicate kind',
      (d) => (d.affected = [CREATED_OBJECT, { ...CREATED_MESH, kind: 'object' }]),
    ],
    [
      'affected object revision 2',
      (d) => (d.affected = [{ ...CREATED_OBJECT, revision: 2 }, CREATED_MESH]),
    ],
    [
      'affected mesh generation 1',
      (d) => (d.affected = [CREATED_OBJECT, { ...CREATED_MESH, generation: 1 }]),
    ],
    [
      'affected extra resource',
      (d) =>
        (d.affected = [
          CREATED_OBJECT,
          CREATED_MESH,
          { id: ID3, kind: 'object', revision: 1, generation: 0 },
        ]),
    ],
    [
      'created object mismatch',
      (d) => {
        const created = d.created as JsonObject
        created.object = { ...CREATED_OBJECT, id: ID3 }
      },
    ],
    [
      'created mesh mismatch',
      (d) => {
        const created = d.created as JsonObject
        created.mesh = { ...CREATED_MESH, revision: 2 }
      },
    ],
    ['created missing', (d) => delete d.created],
    ['observation base view', (d) => (d.observations![0].view = 'base')],
    ['observation wrong target', (d) => (d.observations![0].target = CREATED_MESH)],
    ['observation partial coverage', (d) => (d.observations![0].coverage = 'partial')],
    ['observation missing mesh revision', (d) => (d.observations![0].revisions = { [ID1]: 1 })],
    ['observation mesh revision 2', (d) => (d.observations![0].revisions = { [ID1]: 1, [ID2]: 2 })],
    [
      'observation extra revision',
      (d) => (d.observations![0].revisions = { [ID1]: 1, [ID2]: 1, [ID3]: 1 }),
    ],
    [
      'geometry wrong size',
      (d) => {
        const data = d.observations![0].data as JsonObject
        ;(data.bounds as JsonObject).size = [2.3, 1.05, 0.72]
      },
    ],
    [
      'geometry wrong center',
      (d) => {
        const data = d.observations![0].data as JsonObject
        const bounds = data.bounds as JsonObject
        const min = bounds.min as number[]
        const max = bounds.max as number[]
        bounds.min = [min[0] + 1, min[1], min[2]]
        bounds.max = [max[0] + 1, max[1], max[2]]
      },
    ],
    [
      'geometry wrong counts',
      (d) => {
        const data = d.observations![0].data as JsonObject
        ;(data.counts as JsonObject).vertices = 7
      },
    ],
    [
      'geometry empty flag',
      (d) => {
        const data = d.observations![0].data as JsonObject
        data.empty = true
      },
    ],
    [
      'geometry missing bounds',
      (d) => {
        const data = d.observations![0].data as JsonObject
        delete data.bounds
      },
    ],
    ['evidence missing', (d) => (d.artifacts = [])],
    ['evidence wrong id', (d) => (d.artifacts![0].id = 'obs-other')],
    ['evidence wrong kind', (d) => (d.artifacts![0].kind = 'receipt')],
    ['evidence wrong digest', (d) => (d.artifacts![0].reference = 'd'.repeat(64))],
    ['second observation', (d) => d.observations!.push(clone(d.observations![0]))],
    ['second artifact', (d) => d.artifacts!.push(clone(d.artifacts![0]))],
    ['persistence keep live', (d) => (d.persistence = 'keep_live')],
    ['ok false', (d) => (d.ok = false)],
    ['complete false', (d) => (d.complete = false)],
  ]
  it.each(forgedCases)('rejects forged creation receipt: %s', async (name, mutate) => {
    const domain = clone(baseDomain())
    mutate(domain)
    const { receipt, handler } = await runBox(domain)
    expectFailure(receipt, BOX_CREATE, RECOVERY, true, NEEDS, domain, name)
    expect(handler, name).toHaveBeenCalledTimes(1)
  })

  it('rejects an uncommitted creation claim as needs recovery without succeeding', async () => {
    const domain = clone(baseDomain())
    domain.committed = false
    const { receipt } = await runBox(domain)
    expectFailure(receipt, BOX_CREATE, RECOVERY, 'unknown', NEEDS, domain, 'uncommitted')
  })

  it('keeps existing write receipts requiring an old target and revision advance', async () => {
    const forged: OperatorDomainResult = {
      ...domainOk(BEVEL_ADD, VALID[BEVEL_ADD]),
      targets: [],
      affected: [ref(), { ...CREATED_MESH }],
    }
    const registry = createOperatorRegistry()
    registry.register(
      BEVEL_ADD,
      vi.fn(async () => forged),
    )
    const receipt = await createOperatorInvoker(registry).invoke(
      BEVEL_ADD,
      VALID[BEVEL_ADD],
      ctx(MAIN),
    )
    expectFailure(receipt, BEVEL_ADD, RECOVERY, true, NEEDS, forged, 'old target still required')
  })
})

const NEW_SCENE_OPS = [
  'modeling_effect_list',
  'modeling_effect_add',
  'modeling_effect_set',
  'modeling_effect_move',
  'modeling_effect_enable',
  'modeling_effect_remove',
  'modeling_effect_bake',
  'modeling_cylinder_create',
  'modeling_prism_create',
  'modeling_loft_create',
  'modeling_stack_create',
  'modeling_boolean_cut',
  'modeling_hole_cut',
  'modeling_slots_cut',
  'modeling_bevel_bake',
  'modeling_shade_auto',
  'modeling_shade_flat',
  'modeling_normals_recalc',
  'modeling_mirror_create',
  'modeling_array_create',
  'modeling_join_world_space',
  'modeling_mesh_repair',
  'modeling_mesh_decimate',
  'modeling_sculpt_remesh',
  'modeling_sculpt_multires',
  'modeling_sculpt_displace',
]
const PURE_OPS = [
  'modeling_surface_spec_normalize',
  'modeling_surface_mesh_data',
  'modeling_shape_plan',
  'modeling_shape_draft',
  'modeling_shape_draft_check',
  'modeling_shape_help',
]
const PURE_PREFIX: Record<string, string> = {
  modeling_surface_spec_normalize: 'surface-spec',
  modeling_surface_mesh_data: 'surface-mesh',
  modeling_shape_plan: 'shape-plan',
  modeling_shape_draft: 'shape-draft',
  modeling_shape_draft_check: 'shape-draft-check',
  modeling_shape_help: 'shape-help',
}
const PURE_VALID: Record<string, JsonObject> = {
  modeling_surface_spec_normalize: { spec: { kind: 'loft' } },
  modeling_surface_mesh_data: { spec: { kind: 'loft' } },
  modeling_shape_plan: {},
  modeling_shape_draft: {},
  modeling_shape_draft_check: { record: {} },
  modeling_shape_help: {},
}
const CALLER_ONLY = { caller: MAIN } as OperatorContext
function mm(value: number): number {
  return value / 1000
}
function axisIndex(axis: string): number {
  return axis === 'X' ? 0 : axis === 'Y' ? 1 : 2
}
function perpAxes(axis: string): [number, number] {
  if (axis === 'X') return [1, 2]
  if (axis === 'Y') return [0, 2]
  return [0, 1]
}
function boundsOf(points: number[][]): { min: number[]; max: number[]; size: number[] } {
  const min = [0, 1, 2].map((axis) => Math.min(...points.map((point) => point[axis])))
  const max = [0, 1, 2].map((axis) => Math.max(...points.map((point) => point[axis])))
  return { min, max, size: [0, 1, 2].map((axis) => max[axis] - min[axis]) }
}
function cylinderExpected(args: JsonObject) {
  const p0 = (args.p0_mm as number[]).map(mm)
  const p1 = (args.p1_mm as number[]).map(mm)
  const radius = mm(args.radius_mm as number)
  const radius2 = args.radius2_mm === undefined ? radius : mm(args.radius2_mm as number)
  const segments = (args.segments as number | undefined) ?? 24
  const delta = [0, 1, 2].map((axis) => p1[axis] - p0[axis])
  const length = Math.hypot(delta[0], delta[1], delta[2])
  const unit = delta.map((value) => value / length)
  const min = [0, 0, 0]
  const max = [0, 0, 0]
  for (let axis = 0; axis < 3; axis += 1) {
    const spread = Math.sqrt(Math.max(0, 1 - unit[axis] * unit[axis]))
    min[axis] = Math.min(p0[axis] - radius * spread, p1[axis] - radius2 * spread)
    max[axis] = Math.max(p0[axis] + radius * spread, p1[axis] + radius2 * spread)
  }
  return {
    kind: 'cylinder',
    bounds: { min, max, size: [0, 1, 2].map((axis) => max[axis] - min[axis]) },
    counts: {
      vertices: 2 * segments,
      edges: 3 * segments,
      faces: segments + 2,
      triangles: 4 * segments - 4,
    },
  }
}
function prismExpected(args: JsonObject) {
  const axis = axisIndex(args.axis as string)
  const [uAxis, vAxis] = perpAxes(args.axis as string)
  const profile = (args.profile_mm as number[][]).map(([u, v]) => [mm(u), mm(v)])
  const min = [0, 0, 0]
  const max = [0, 0, 0]
  const a0 = mm(args.a0_mm as number)
  const a1 = mm(args.a1_mm as number)
  min[axis] = Math.min(a0, a1)
  max[axis] = Math.max(a0, a1)
  min[uAxis] = Math.min(...profile.map((point) => point[0]))
  max[uAxis] = Math.max(...profile.map((point) => point[0]))
  min[vAxis] = Math.min(...profile.map((point) => point[1]))
  max[vAxis] = Math.max(...profile.map((point) => point[1]))
  const count = profile.length
  return {
    kind: 'prism',
    bounds: { min, max, size: [0, 1, 2].map((i) => max[i] - min[i]) },
    counts: { vertices: 2 * count, edges: 3 * count, faces: count + 2, triangles: 4 * count - 4 },
  }
}
function loftExpected(args: JsonObject) {
  const rings = (args.rings_mm as number[][][]).map((ring) => ring.map((point) => point.map(mm)))
  const points = rings.flat()
  const ringsCount = rings.length
  const pointCount = rings[0].length
  const cap = args.cap === undefined ? true : args.cap === true
  return {
    kind: 'loft',
    bounds: boundsOf(points),
    counts: {
      vertices: ringsCount * pointCount,
      edges: (2 * ringsCount - 1) * pointCount,
      faces: (ringsCount - 1) * pointCount + (cap ? 2 : 0),
      triangles: (ringsCount - 1) * pointCount * 2 + (cap ? 2 * (pointCount - 2) : 0),
    },
  }
}
function stackExpected(args: JsonObject) {
  const sections = (args.sections_mm as Array<{ at: number; points: number[][] }>).map(
    (section) => ({
      at: mm(section.at),
      points: section.points.map(([u, v]) => [mm(u), mm(v)]),
    }),
  )
  const axis = axisIndex((args.axis as string | undefined) ?? 'X')
  const [uAxis, vAxis] = perpAxes((args.axis as string | undefined) ?? 'X')
  const min = [0, 0, 0]
  const max = [0, 0, 0]
  min[axis] = Math.min(...sections.map((section) => section.at))
  max[axis] = Math.max(...sections.map((section) => section.at))
  const points = sections.flatMap((section) => section.points)
  min[uAxis] = Math.min(...points.map((point) => point[0]))
  max[uAxis] = Math.max(...points.map((point) => point[0]))
  min[vAxis] = Math.min(...points.map((point) => point[1]))
  max[vAxis] = Math.max(...points.map((point) => point[1]))
  const count = sections.length
  const pointCount = sections[0].points.length
  const cap = args.cap === undefined ? true : args.cap === true
  return {
    kind: 'stack',
    bounds: { min, max, size: [0, 1, 2].map((i) => max[i] - min[i]) },
    counts: {
      vertices: count * pointCount,
      edges: (2 * count - 1) * pointCount,
      faces: (count - 1) * pointCount + (cap ? 2 : 0),
      triangles: (count - 1) * pointCount * 2 + (cap ? 2 * (pointCount - 2) : 0),
    },
  }
}
function primitiveExpected(op: string, args: JsonObject) {
  if (op === 'modeling_cylinder_create') return cylinderExpected(args)
  if (op === 'modeling_prism_create') return prismExpected(args)
  if (op === 'modeling_loft_create') return loftExpected(args)
  return stackExpected(args)
}
function primitiveDomain(op: string, args: JsonObject): OperatorDomainResult {
  const expected = primitiveExpected(op, args)
  const observation: OperatorObservation = {
    target: CREATED_OBJECT,
    view: 'evaluated',
    revisions: { [ID1]: 1, [ID2]: 1 },
    digest: CREATED_DIGEST,
    coverage: 'complete',
    data: {
      space: 'world',
      counts: { ...expected.counts, boundary_edges: 0, loose_edges: 0, objects: 1, instances: 0 },
      bounds: expected.bounds,
      empty: false,
    },
  }
  return {
    ok: true,
    committed: true,
    complete: true,
    persistence: 'bake',
    targets: [],
    affected: [CREATED_OBJECT, CREATED_MESH],
    observations: [observation],
    artifacts: [{ id: 'obs-' + ID1, kind: 'observation', reference: CREATED_DIGEST }],
    failure: null,
    created: { kind: expected.kind, object: CREATED_OBJECT, mesh: CREATED_MESH },
  }
}
function operatorSetup(op: string, domain: unknown) {
  const registry = createOperatorRegistry()
  const handler = vi.fn(async () => domain as OperatorDomainResult)
  registry.register(op, handler)
  return { invoker: createOperatorInvoker(registry), handler }
}

describe('pure-compute C read operators', () => {
  const pureDomain = (op: string, extra: JsonObject = {}): OperatorDomainResult => {
    const reference = op.startsWith('modeling_surface_') ? 'a'.repeat(64) : 'b'.repeat(64)
    return {
      ok: true,
      committed: false,
      complete: true,
      persistence: null,
      targets: [],
      affected: [],
      observations: [],
      artifacts: [
        { id: PURE_PREFIX[op] + '-' + reference.slice(0, 12), kind: 'artifact', reference },
      ],
      failure: null,
      ...extra,
    }
  }
  it.each(PURE_OPS)(
    'accepts %s as a session-free read with caller only and one validated artifact',
    async (op) => {
      const domain = pureDomain(op)
      const { invoker, handler } = operatorSetup(op, domain)
      for (const caller of [MAIN, SUB]) {
        const receipt = await invoker.invoke(op, clone(PURE_VALID[op]), { caller })
        expectSuccess(receipt, op, null, domain, op + ' ' + caller.role)
        expect(receipt.targets).toStrictEqual([])
        expect(receipt.affected).toStrictEqual([])
        expect(receipt.observations).toStrictEqual([])
        expect(receipt.artifacts).toStrictEqual(domain.artifacts)
      }
      expect(handler).toHaveBeenCalledTimes(2)
    },
  )
  it.each(PURE_OPS)('rejects %s without caller identity before dispatch', async (op) => {
    const { invoker, handler } = operatorSetup(op, pureDomain(op))
    const receipt = await invoker.invoke(op, clone(PURE_VALID[op]), {
      session: SESSION,
      scope: EXCLUSIVE,
    } as unknown as OperatorContext)
    expectFailure(receipt, op, 'caller_identity_required', false, REJECTED, null)
    expect(handler).not.toHaveBeenCalled()
  })
  const forgedPure: Array<[string, (domain: OperatorDomainResult, op: string) => void]> = [
    ['committed true', (d) => (d.committed = true)],
    ['targets nonempty', (d) => (d.targets = [ref()])],
    ['affected nonempty', (d) => (d.affected = [ref()])],
    ['observations nonempty', (d) => (d.observations = [OBSERVATION])],
    ['persistence bake', (d) => (d.persistence = 'bake')],
    ['missing artifact', (d) => (d.artifacts = [])],
    ['second artifact', (d) => d.artifacts!.push(clone(d.artifacts![0]))],
    ['artifact kind observation', (d) => (d.artifacts![0].kind = 'observation')],
    ['artifact uppercase digest', (d) => (d.artifacts![0].reference = 'A'.repeat(64))],
    ['artifact short digest', (d) => (d.artifacts![0].reference = 'a'.repeat(32))],
    ['artifact wrong id', (d, op) => (d.artifacts![0].id = PURE_PREFIX[op] + '-000000000000')],
    ['ok false', (d) => (d.ok = false)],
    ['complete false', (d) => (d.complete = false)],
  ]
  it.each(forgedPure)('rejects forged pure receipt: %s', async (name, mutate) => {
    for (const op of PURE_OPS) {
      const domain = pureDomain(op)
      mutate(domain, op)
      const { invoker, handler } = operatorSetup(op, domain)
      const receipt = await invoker.invoke(op, clone(PURE_VALID[op]), CALLER_ONLY)
      const changed = name === 'affected nonempty'
      expectFailure(
        receipt,
        op,
        'unsupported',
        changed,
        changed ? NEEDS : REJECTED,
        domain,
        name + ' ' + op,
      )
      expect(handler, name).toHaveBeenCalledTimes(1)
    }
  })
  it('keeps declared pure failure codes and rejects invalid or unsafe arguments', async () => {
    const op = 'modeling_surface_spec_normalize'
    const failed = pureDomain(op, {
      ok: false,
      complete: false,
      artifacts: [],
      failure: { code: 'invalid_params', scene_changed: false, recovery: REJECTED },
    })
    const first = operatorSetup(op, failed)
    const receipt = await first.invoker.invoke(op, { spec: {} }, CALLER_ONLY)
    expectFailure(receipt, op, 'invalid_params', false, REJECTED, failed)
    const { invoker, handler } = operatorSetup(op, pureDomain(op))
    const deep = JSON.parse('{"a":'.repeat(20) + '1' + '}'.repeat(20)) as unknown
    const badArgs: Array<[string, unknown]> = [
      ['missing spec', {}],
      ['spec array', { spec: [] }],
      ['spec null', { spec: null }],
      ['extra field', { spec: {}, owner: 'main' }],
      ['unsafe number', { spec: { value: 1e20 } }],
      ['nan number', { spec: { value: Number.NaN } }],
      ['deep spec', { spec: deep }],
      ['dangerous key', JSON.parse('{"spec":{"constructor":{"x":1}}}') as unknown],
    ]
    for (const [name, args] of badArgs) {
      await reject(invoker, op, args, CALLER_ONLY, 'invalid_params', name)
    }
    expect(handler).not.toHaveBeenCalled()
    const help = operatorSetup('modeling_shape_help', pureDomain('modeling_shape_help'))
    await reject(
      help.invoker,
      'modeling_shape_help',
      { extra: true },
      CALLER_ONLY,
      'invalid_params',
      'shape help extra',
    )
    expect(help.handler).not.toHaveBeenCalled()
    const plan = operatorSetup('modeling_shape_plan', pureDomain('modeling_shape_plan'))
    await reject(
      plan.invoker,
      'modeling_shape_plan',
      { object_class: '' },
      CALLER_ONLY,
      'invalid_params',
      'empty class',
    )
    expect(plan.handler).not.toHaveBeenCalled()
  })
})

describe('migrated operator classifications', () => {
  it('preserves original H8/P22 and classifies new families with independent helpers', () => {
    const rows = MODELING_ACTION_DESCRIPTORS.map((entry) => entry.op)
    expect(rows.slice(0, 30).filter((op) => descriptors.get(op)!.owner === 'H')).toHaveLength(8)
    expect(rows.slice(0, 30).filter((op) => descriptors.get(op)!.owner === 'P')).toHaveLength(22)
    expect(rows.slice(30, 56)).toStrictEqual(NEW_SCENE_OPS)
    expect(rows.slice(56)).toStrictEqual(PURE_OPS)
    for (const op of NEW_SCENE_OPS) {
      const descriptor = descriptors.get(op)!
      expect(descriptor, op).toMatchObject({ owner: 'P', tier: 'blender-session' })
      expect(descriptor.effect, op).toBe(op === 'modeling_effect_list' ? 'read' : 'write')
    }
    for (const op of PURE_OPS) {
      expect(descriptors.get(op), op).toMatchObject({
        owner: 'C',
        tier: 'pure-compute',
        effect: 'read',
      })
      expect(isPureComputeOp(op), op).toBe(true)
    }
    expect(isCreationOp('modeling_box_create')).toBe(true)
    for (const op of [...NEW_SCENE_OPS, ...PURE_OPS]) expect(isCreationOp(op), op).toBe(false)
    const extended = [
      'modeling_cylinder_create',
      'modeling_prism_create',
      'modeling_loft_create',
      'modeling_stack_create',
    ]
    const copy = ['modeling_mirror_create', 'modeling_array_create']
    const immediateEdits = [
      'modeling_boolean_cut',
      'modeling_hole_cut',
      'modeling_slots_cut',
      'modeling_bevel_bake',
      'modeling_shade_auto',
      'modeling_shade_flat',
      'modeling_normals_recalc',
    ]
    const immediate = [...extended, ...immediateEdits, ...copy]
    const effects = [
      'modeling_effect_list',
      'modeling_effect_add',
      'modeling_effect_set',
      'modeling_effect_move',
      'modeling_effect_enable',
      'modeling_effect_remove',
      'modeling_effect_bake',
    ]
    const mesh = ['modeling_mesh_repair', 'modeling_mesh_decimate']
    const sculpt = [
      'modeling_sculpt_remesh',
      'modeling_sculpt_multires',
      'modeling_sculpt_displace',
    ]
    for (const op of NEW_SCENE_OPS) {
      expect(isExtendedCreationOp(op), op).toBe(extended.includes(op))
      expect(isCopyOp(op), op).toBe(copy.includes(op))
      expect(isJoinOp(op), op).toBe(op === 'modeling_join_world_space')
      expect(isEffectOp(op), op).toBe(effects.includes(op))
      expect(isEffectReadOp(op), op).toBe(op === 'modeling_effect_list')
      expect(isEffectWriteOp(op), op).toBe(effects.includes(op) && op !== 'modeling_effect_list')
      expect(isImmediateOp(op), op).toBe(immediate.includes(op))
      expect(isImmediateEditOp(op), op).toBe(immediateEdits.includes(op))
      expect(isMeshFixOp(op), op).toBe(mesh.includes(op))
      expect(isSculptOp(op), op).toBe(sculpt.includes(op))
      expect(isMigratedSceneOp(op), op).toBe(true)
      expect(isMigratedOp(op), op).toBe(true)
      expect(isAnyCreationOp(op), op).toBe(extended.includes(op))
      const exclusive =
        extended.includes(op) || immediate.includes(op) || op === 'modeling_join_world_space'
      expect(requiresExclusiveScope(op), op).toBe(exclusive)
    }
    for (const op of PURE_OPS) {
      expect(isMigratedSceneOp(op)).toBe(false)
      expect(isMigratedOp(op)).toBe(true)
      expect(requiresExclusiveScope(op)).toBe(false)
      expect(isAnyCreationOp(op)).toBe(false)
    }
    expect(requiresExclusiveScope('modeling_box_create')).toBe(true)
    expect(isAnyCreationOp('modeling_box_create')).toBe(true)
  })
})

describe('migrated primitive creation receipts', () => {
  const PRIMITIVE_VALID: Record<string, JsonObject> = {
    modeling_cylinder_create: {
      p0_mm: [0, 0, 0],
      p1_mm: [0, 0, 2000],
      radius_mm: 500,
      radius2_mm: 250,
      segments: 16,
      name: 'Cone',
      persistence: 'bake',
    },
    modeling_prism_create: {
      profile_mm: [
        [0, 0],
        [1000, 0],
        [1000, 1000],
        [0, 1000],
      ],
      axis: 'Z',
      a0_mm: 0,
      a1_mm: 2000,
      name: 'Prism',
      persistence: 'bake',
    },
    modeling_loft_create: {
      rings_mm: [
        [
          [-500, -500, 0],
          [500, -500, 0],
          [500, 500, 0],
          [-500, 500, 0],
        ],
        [
          [-500, -500, 1000],
          [500, -500, 1000],
          [500, 500, 1000],
          [-500, 500, 1000],
        ],
        [
          [-250, -250, 2000],
          [250, -250, 2000],
          [250, 250, 2000],
          [-250, 250, 2000],
        ],
      ],
      cap: true,
      name: 'Loft',
      persistence: 'bake',
    },
    modeling_stack_create: {
      sections_mm: [
        {
          at: 0,
          points: [
            [0, 0],
            [1000, 0],
            [1000, 1000],
            [0, 1000],
          ],
        },
        {
          at: 2000,
          points: [
            [0, 0],
            [1000, 0],
            [1000, 1000],
            [0, 1000],
          ],
        },
      ],
      axis: 'X',
      cap: true,
      name: 'Stack',
      persistence: 'bake',
    },
  }
  it.each(Object.keys(PRIMITIVE_VALID))(
    'accepts %s creation with new object and mesh and matching evaluated geometry',
    async (op) => {
      const args = PRIMITIVE_VALID[op]
      const domain = primitiveDomain(op, args)
      for (const caller of [MAIN, SUB]) {
        const { invoker, handler } = operatorSetup(op, domain)
        const receipt = await invoker.invoke(op, clone(args), ctx(caller))
        expectSuccess(receipt, op, 'bake', domain, op + ' ' + caller.role)
        expect(receipt.targets).toStrictEqual([])
        expect(receipt.affected).toStrictEqual([CREATED_OBJECT, CREATED_MESH])
        expect(handler).toHaveBeenCalledTimes(1)
      }
    },
  )
  it.each(Object.keys(PRIMITIVE_VALID))(
    'rejects %s without exclusive scope or session before dispatch',
    async (op) => {
      const cases: Array<[string, OperatorContext, string]> = [
        ['no session', { caller: MAIN, scope: EXCLUSIVE }, 'session_required'],
        ['resource scope', ctx(MAIN, { scope: scopeFor(ID1, ID2) }), 'scope_forbidden'],
        ['no scope', { caller: MAIN, session: SESSION }, 'scope_forbidden'],
      ]
      for (const [name, context, code] of cases) {
        const { invoker, handler } = operatorSetup(op, primitiveDomain(op, PRIMITIVE_VALID[op]))
        const receipt = await invoker.invoke(op, clone(PRIMITIVE_VALID[op]), context)
        expectFailure(receipt, op, code, false, REJECTED, null, name)
        expect(handler, name).not.toHaveBeenCalled()
      }
    },
  )
  it.each(Object.keys(PRIMITIVE_VALID))(
    'rejects forged %s geometry and receipt fields',
    async (op) => {
      const args = PRIMITIVE_VALID[op]
      const base = primitiveDomain(op, args)
      const cases: Array<[string, (domain: OperatorDomainResult) => void]> = [
        ['targets nonempty', (d) => (d.targets = [CREATED_OBJECT])],
        ['affected missing mesh', (d) => (d.affected = [CREATED_OBJECT])],
        ['affected swapped', (d) => (d.affected = [CREATED_MESH, CREATED_OBJECT])],
        [
          'affected revision 2',
          (d) => (d.affected = [{ ...CREATED_OBJECT, revision: 2 }, CREATED_MESH]),
        ],
        ['created kind wrong', (d) => ((d.created as JsonObject).kind = 'box')],
        ['created missing', (d) => delete d.created],
        ['observation base view', (d) => (d.observations![0].view = 'base')],
        ['observation wrong target', (d) => (d.observations![0].target = CREATED_MESH)],
        ['observation partial coverage', (d) => (d.observations![0].coverage = 'partial')],
        [
          'observation wrong revision',
          (d) => (d.observations![0].revisions = { [ID1]: 1, [ID2]: 2 }),
        ],
        ['geometry empty', (d) => ((d.observations![0].data as JsonObject).empty = true)],
        ['geometry bounds missing', (d) => delete (d.observations![0].data as JsonObject).bounds],
        [
          'geometry size wrong',
          (d) => (((d.observations![0].data as JsonObject).bounds as JsonObject).size = [9, 9, 9]),
        ],
        [
          'geometry center shifted',
          (d) => {
            const bounds = (d.observations![0].data as JsonObject).bounds as JsonObject
            bounds.min = (bounds.min as number[]).map((value) => value + 1)
            bounds.max = (bounds.max as number[]).map((value) => value + 1)
          },
        ],
        [
          'geometry vertices wrong',
          (d) => (((d.observations![0].data as JsonObject).counts as JsonObject).vertices = 1),
        ],
        [
          'geometry faces wrong',
          (d) => (((d.observations![0].data as JsonObject).counts as JsonObject).faces = 1),
        ],
        [
          'geometry boundary edge',
          (d) =>
            (((d.observations![0].data as JsonObject).counts as JsonObject).boundary_edges = 1),
        ],
        ['artifact wrong digest', (d) => (d.artifacts![0].reference = 'd'.repeat(64))],
        ['persistence keep_live', (d) => (d.persistence = 'keep_live')],
        ['complete false', (d) => (d.complete = false)],
      ]
      for (const [name, mutate] of cases) {
        const domain = clone(base)
        mutate(domain)
        const { invoker, handler } = operatorSetup(op, domain)
        const receipt = await invoker.invoke(op, clone(args), ctx(MAIN))
        expectFailure(receipt, op, RECOVERY, true, NEEDS, domain, name)
        expect(handler, name).toHaveBeenCalledTimes(1)
      }
    },
  )
  const rings = PRIMITIVE_VALID.modeling_loft_create.rings_mm as number[][][]
  const sections = PRIMITIVE_VALID.modeling_stack_create.sections_mm as Array<{
    at: number
    points: number[][]
  }>
  const invalidPrimitiveCases: Array<[string, string, unknown]> = []
  for (const op of Object.keys(PRIMITIVE_VALID)) {
    const base = PRIMITIVE_VALID[op]
    const missing = clone(base)
    delete missing.persistence
    invalidPrimitiveCases.push([op + ' missing persistence', op, missing])
    invalidPrimitiveCases.push([
      op + ' keep_live',
      op,
      { ...clone(base), persistence: 'keep_live' },
    ])
    invalidPrimitiveCases.push([op + ' extra owner', op, { ...clone(base), owner: 'main' }])
    const unsafe = clone(base)
    if (op === 'modeling_cylinder_create') unsafe.radius_mm = 1e20
    else if (op === 'modeling_prism_create') unsafe.a0_mm = 1e20
    else if (op === 'modeling_loft_create') (unsafe.rings_mm as number[][][])[0][0][0] = 1e20
    else (unsafe.sections_mm as Array<{ points: number[][] }>)[0].points[0][0] = 1e20
    invalidPrimitiveCases.push([op + ' unsafe number', op, unsafe])
  }
  invalidPrimitiveCases.push(
    [
      'cylinder equal endpoints',
      'modeling_cylinder_create',
      { ...PRIMITIVE_VALID.modeling_cylinder_create, p1_mm: [0, 0, 0] },
    ],
    [
      'cylinder zero radius',
      'modeling_cylinder_create',
      { ...PRIMITIVE_VALID.modeling_cylinder_create, radius_mm: 0 },
    ],
    [
      'cylinder zero radius2',
      'modeling_cylinder_create',
      { ...PRIMITIVE_VALID.modeling_cylinder_create, radius2_mm: 0 },
    ],
    [
      'cylinder segments 2',
      'modeling_cylinder_create',
      { ...PRIMITIVE_VALID.modeling_cylinder_create, segments: 2 },
    ],
    [
      'cylinder segments 257',
      'modeling_cylinder_create',
      { ...PRIMITIVE_VALID.modeling_cylinder_create, segments: 257 },
    ],
    [
      'cylinder bad p0',
      'modeling_cylinder_create',
      { ...PRIMITIVE_VALID.modeling_cylinder_create, p0_mm: [0, 0] },
    ],
    [
      'cylinder string radius',
      'modeling_cylinder_create',
      { ...PRIMITIVE_VALID.modeling_cylinder_create, radius_mm: '500' },
    ],
    [
      'prism short profile',
      'modeling_prism_create',
      {
        ...PRIMITIVE_VALID.modeling_prism_create,
        profile_mm: [
          [0, 0],
          [1000, 0],
        ],
      },
    ],
    [
      'prism bad point',
      'modeling_prism_create',
      {
        ...PRIMITIVE_VALID.modeling_prism_create,
        profile_mm: [
          [0, 0],
          [1000, 0],
          [0, 0, 0],
        ],
      },
    ],
    [
      'prism lower axis',
      'modeling_prism_create',
      { ...PRIMITIVE_VALID.modeling_prism_create, axis: 'z' },
    ],
    [
      'prism equal ends',
      'modeling_prism_create',
      { ...PRIMITIVE_VALID.modeling_prism_create, a1_mm: 0 },
    ],
    [
      'prism empty name',
      'modeling_prism_create',
      { ...PRIMITIVE_VALID.modeling_prism_create, name: '' },
    ],
    [
      'loft one ring',
      'modeling_loft_create',
      { ...PRIMITIVE_VALID.modeling_loft_create, rings_mm: [rings[0]] },
    ],
    [
      'loft short ring',
      'modeling_loft_create',
      {
        ...PRIMITIVE_VALID.modeling_loft_create,
        rings_mm: [rings[0].slice(0, 2), rings[1].slice(0, 2)],
      },
    ],
    [
      'loft mismatched rings',
      'modeling_loft_create',
      { ...PRIMITIVE_VALID.modeling_loft_create, rings_mm: [rings[0], rings[1].slice(0, 3)] },
    ],
    [
      'loft cap string',
      'modeling_loft_create',
      { ...PRIMITIVE_VALID.modeling_loft_create, cap: 'yes' },
    ],
    [
      'stack one section',
      'modeling_stack_create',
      { ...PRIMITIVE_VALID.modeling_stack_create, sections_mm: [sections[0]] },
    ],
    [
      'stack mismatched sections',
      'modeling_stack_create',
      {
        ...PRIMITIVE_VALID.modeling_stack_create,
        sections_mm: [sections[0], { at: 2000, points: sections[1].points.slice(0, 3) }],
      },
    ],
    [
      'stack bad at',
      'modeling_stack_create',
      {
        ...PRIMITIVE_VALID.modeling_stack_create,
        sections_mm: [{ at: '0', points: sections[0].points }, sections[1]],
      },
    ],
    [
      'stack lower axis',
      'modeling_stack_create',
      { ...PRIMITIVE_VALID.modeling_stack_create, axis: 'x' },
    ],
    [
      'stack nested extra key',
      'modeling_stack_create',
      {
        ...PRIMITIVE_VALID.modeling_stack_create,
        sections_mm: [{ ...sections[0], extra: 1 }, sections[1]],
      },
    ],
    [
      'stack dangerous key',
      'modeling_stack_create',
      JSON.parse(
        '{"sections_mm":[{"at":0,"points":[[0,0],[1,0],[1,1]],"constructor":{}},{"at":1,"points":[[0,0],[1,0],[1,1]]}],"persistence":"bake"}',
      ) as unknown,
    ],
  )
  it.each(invalidPrimitiveCases)(
    'rejects primitive arguments %s with invalid_params before dispatch',
    async (name, op, args) => {
      const { invoker, handler } = operatorSetup(op, primitiveDomain(op, PRIMITIVE_VALID[op]))
      await reject(invoker, op, args, ctx(MAIN), 'invalid_params', name)
      expect(handler, name).not.toHaveBeenCalled()
    },
  )
})

describe('operator boundary extraction guards', () => {
  it('fails closed on dangerous snapshot inputs and strips protected args only where allowed', () => {
    expect(snapshotJson(JSON.parse('{"__proto__":{"polluted":true}}') as unknown)).toStrictEqual({
      ok: false,
    })
    expect(snapshotJson(JSON.parse('{"constructor":{"prototype":{}}}') as unknown)).toStrictEqual({
      ok: false,
    })
    let getterCalls = 0
    const withGetter: Record<string, unknown> = {}
    Object.defineProperty(withGetter, 'x', {
      enumerable: true,
      get: () => {
        getterCalls += 1
        return 1
      },
    })
    expect(snapshotJson(withGetter)).toStrictEqual({ ok: false })
    expect(getterCalls).toBe(0)
    expect(snapshotJson(Object.assign(Object.create(null), { a: 1 }))).toStrictEqual({
      ok: false,
    })
    expect(snapshotJson(new Array(2) as unknown[])).toStrictEqual({ ok: false })
    expect(snapshotJson(-0)).toStrictEqual({ ok: false })
    expect(snapshotJson(Number.POSITIVE_INFINITY)).toStrictEqual({ ok: false })
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    expect(snapshotJson(cycle)).toStrictEqual({ ok: false })
    const copied = snapshotJson({
      modeling: { width_mm: 10, decision_grant: 'forged' },
      decision_grant: 'forged',
      keep: true,
    })
    expect(copied).toStrictEqual({
      ok: true,
      value: {
        modeling: { width_mm: 10, decision_grant: 'forged' },
        decision_grant: 'forged',
        keep: true,
      },
    })
    expect(
      stripProtectedArgs({
        decision_grant: 'x',
        trusted_context: {},
        modeling: { width_mm: 10, grant: 'y', nested: { decision: 'z' } },
        keep: true,
      }),
    ).toStrictEqual({
      modeling: { width_mm: 10, nested: { decision: 'z' } },
      keep: true,
    })
  })

  it('snapshots only whitelisted trusted context facts and fails closed on malformed or hostile context', () => {
    const empty = {
      caller: null,
      session: null,
      scope: null,
      checkpoint: null,
      verifyRestoration: null,
      decision: null,
    }
    expect(snapshotContext(null)).toStrictEqual(empty)
    expect(snapshotContext({ caller: { id: '   ', role: 'main' } })).toStrictEqual(empty)
    expect(
      snapshotContext({
        caller: { id: 'agent-main', role: 'main', extra: 'forged' },
        session: { id: 'session-1', active: true, authorized: true, extra: 'forged' },
        scope: { id: 'scope-1', kind: 'resources', resources: ['r1'], extra: 'forged' },
        checkpoint: { id: 'cp-1', identity: 'i', digest: 'd', verified: true, extra: 'forged' },
        decision: { request: 1, observation: 2, extra: 3 },
      }),
    ).toStrictEqual({
      caller: { id: 'agent-main', role: 'main' },
      session: { id: 'session-1', active: true, authorized: true },
      scope: { id: 'scope-1', kind: 'resources', resources: ['r1'] },
      checkpoint: { id: 'cp-1', verified: true, identity: 'i', digest: 'd' },
      verifyRestoration: null,
      decision: null,
    })
    const hostile = {
      get caller(): never {
        throw new Error('hostile context getter')
      },
    }
    expect(snapshotContext(hostile)).toStrictEqual(empty)
  })

  it('accepts compensation only when a verified checkpoint and trusted verifier independently match the claim', () => {
    const checkpoint = {
      id: 'cp-1',
      verified: true,
      identity: 'identity-fp',
      digest: 'digest-fp',
    }
    const proof = { checkpoint_id: 'cp-1', identity: 'identity-fp', digest: 'digest-fp' }
    const seen: OperatorCheckpointFact[] = []
    const context = (extra: Partial<OperatorTrustedContext> = {}): OperatorTrustedContext => ({
      caller: { id: 'agent-main', role: 'main' },
      session: null,
      scope: null,
      checkpoint,
      verifyRestoration: (fact) => {
        seen.push(fact)
        return proof
      },
      ...extra,
    })
    expect(verifyCompensation(false, false, context(), proof)).toBe(true)
    expect(seen).toHaveLength(1)
    expect(Object.isFrozen(seen[0])).toBe(true)
    expect(
      verifyCompensation(
        false,
        false,
        context({ checkpoint: { ...checkpoint, verified: false } }),
        proof,
      ),
    ).toBe(false)
    expect(verifyCompensation(false, false, context({ checkpoint: null }), proof)).toBe(false)
    expect(verifyCompensation(true, false, context(), proof)).toBe(false)
    expect(verifyCompensation(false, 'unknown', context(), proof)).toBe(false)
    expect(verifyCompensation(false, false, context({ verifyRestoration: null }), proof)).toBe(
      false,
    )
    expect(
      verifyCompensation(
        false,
        false,
        context({ verifyRestoration: () => ({ ...proof, digest: 'other' }) }),
        proof,
      ),
    ).toBe(false)
    expect(verifyCompensation(false, false, context(), { ...proof, identity: 'forged' })).toBe(
      false,
    )
    expect(
      verifyCompensation(
        false,
        false,
        context({
          verifyRestoration: () => {
            throw new Error('verifier down')
          },
        }),
        proof,
      ),
    ).toBe(false)
    expect(
      verifyCompensation(
        false,
        false,
        context({ checkpoint: { id: '   ', verified: true, identity: 'i', digest: 'd' } }),
        proof,
      ),
    ).toBe(false)
  })

  it('fails closed when registry schema validation sees extra keys, duplicate targets, unsafe numbers or invalid patterns', () => {
    const objectSchema: SchemaNode = {
      type: 'object',
      required: ['a'],
      properties: { a: { type: 'integer', minimum: 1 } },
      additionalProperties: false,
    }
    expect(matchesSchema(objectSchema, { a: 1 })).toBe(true)
    expect(matchesSchema(objectSchema, { a: 1, extra: 2 })).toBe(false)
    expect(matchesSchema(objectSchema, { a: 1.5 })).toBe(false)
    expect(matchesSchema(objectSchema, { a: 0 })).toBe(false)
    expect(matchesSchema(objectSchema, {})).toBe(false)
    const uniqueSchema: SchemaNode = {
      type: 'array',
      uniqueItems: true,
      items: { type: 'object' },
    }
    const first = { id: ID1, kind: 'object', revision: 1, generation: 0 }
    expect(matchesSchema(uniqueSchema, [first])).toBe(true)
    expect(matchesSchema(uniqueSchema, [first, { ...first, revision: 2 }])).toBe(false)
    expect(matchesSchema(uniqueSchema, [first, { ...first, id: ID2 }])).toBe(true)
    expect(matchesSchema({ type: 'number' }, -0)).toBe(false)
    expect(matchesSchema({ type: 'number' }, Number.NaN)).toBe(false)
    expect(matchesSchema({ type: 'number' }, MAX + 1)).toBe(false)
    expect(matchesSchema({ type: 'string', pattern: '[' }, 'x')).toBe(false)
    const oneOf: SchemaNode = {
      oneOf: [
        { type: 'number', minimum: 0 },
        { type: 'number', maximum: 10 },
      ],
    }
    expect(matchesSchema(oneOf, 5)).toBe(false)
    expect(matchesSchema(oneOf, 20)).toBe(true)
  })
})
