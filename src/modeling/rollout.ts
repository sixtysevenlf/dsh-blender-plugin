/** Temporary, profile-scoped opt-ins. Matrix entries describe intent, never proof of host support. */
const targets = Object.freeze({ web: '0.4.0-alpha.1', desktop: '0.4.0-alpha.1' })
type Target = keyof typeof targets

// One row per independently switchable implementation. Content, gates and reviews own no flags.
const definitions = [
  ['2.1', 'blender-all only', 'additional modeling preset'],
  ['2.2', 'bundled Skill provider', 'validated native knowledge catalog'],
  ['2.3', 'published Skill entry', 'short reference router'],
  ['2.8', 'explicit reads only', 'optional foundation preload'],
  ['2.9', 'base persona and entry', 'task tree and feedback guidance'],
  ['3.1', 'session notes', 'versioned task events'],
  ['3.2', 'session history', 'durable task store'],
  ['3.3', 'host permissions', 'role-scoped ledger operations'],
  ['3.4', 'manual evidence review', 'resource-stamped evidence'],
  ['3.5', 'manual parent summary', 'recursive task status'],
  ['3.6', 'no ledger descriptors', 'local task actions'],
  ['3.7', 'legacy op dispatcher', 'trusted task invocation'],
  ['3.8', 'no task projection', 'read-only task projection'],
  ['3.9', 'no task transport', 'authorized projection transport'],
  ['3.10', 'no progress view', 'host progress view'],
  ['3.14', 'high-risk operation blocked', 'trusted user decision binding'],
  ['4.1', 'published op catalog', 'modeling registry and invoker'],
  ['4.2', 'legacy tool envelope', 'versioned modeling receipts'],
  ['4.3', 'existing Python domains', 'modeling domain startup'],
  ['4.4', 'legacy resource names', 'stable resource identity'],
  ['4.5', 'manual dependency checks', 'revision propagation'],
  ['4.6', 'existing mesh reports', 'base and evaluated observations'],
  ['4.7', 'existing bevel action', 'editable bevel stack'],
  ['4.8', 'existing modifier references', 'tracked dependencies'],
  ['4.9', 'legacy script receipts', 'external edit invalidation'],
  ['4.10', 'existing plan actions', 'kernel actions through blender_op'],
  ['5.1', 'untyped graph edits', 'validated graph handles'],
  ['5.2', 'manual node discovery', 'runtime node catalog'],
  ['5.3', 'manual node groups', 'persistent group ownership'],
  ['5.4', 'manual node edits', 'incremental node editing'],
  ['5.5', 'manual link edits', 'validated graph links'],
  ['5.6', 'manual group interfaces', 'interface and instance values'],
  ['5.7', 'manual type checks', 'typed value validation'],
  ['5.8', 'manual graph refresh', 'graph invalidation and readback'],
  ['5.9', 'legacy graph estimates', 'evaluated graph coverage'],
  ['5.10', 'legacy node tool surface', 'modeling graph actions'],
  ['6.1', 'legacy audit report', 'versioned observation and verdict'],
  ['6.2', 'published mesh audit', 'evaluated topology findings'],
  ['6.3', 'legacy edge facts', 'contextual subdivision risks'],
  ['6.4', 'unresolved findings stay blocked', 'validated exception overlay'],
  ['6.5', 'manual budgets', 'typed hard and planned budgets'],
  ['6.6', 'legacy normal report', 'shading diagnostics'],
  ['6.7', 'existing view receipt', 'view evidence associations'],
  ['6.8', 'existing rule versions', 'versioned evaluation rule packs'],
  ['6.9', 'manual evidence links', 'ledger evidence freshness'],
  ['6.10', 'existing delivery gate', 'modeling delivery checks'],
  ['7.1', 'existing lease scope', 'derived intent sets'],
  ['7.2', 'Gateway authorization', 'additional resource coordination'],
  ['7.4', 'manual rollback', 'actor checkpoints and compensation'],
  ['7.5', 'legacy recovery state', 'durable recovery status'],
  ['7.6', 'existing shared-data protection', 'additional shared-write checks'],
  ['7.7', 'existing pause rules', 'coordinated handover and expiry'],
  ['8.2', 'supported modifier operations', 'unified modifier effects'],
  ['8.3', 'supported primitives', 'kernel geometry operations'],
  ['8.4', 'published join semantics', 'world-space join'],
  ['8.5', 'supported repair operations', 'recoverable repair actions'],
  ['8.6', 'supported sculpt operations', 'recoverable sculpt actions'],
  ['8.7', 'supported surface calculations', 'pure modeling calculations'],
  ['8.8', 'supported recipe paths', 'recipes using public actions'],
  ['8.9', 'published discovery', 'capability-based discovery'],
  ['8.10', 'supported names in this build', 'reviewed retirement wave'],
  ['9.7', 'previous calibrated rules', 'approved calibration update'],
  ['9.8', 'existing vision consumers', 'validated DNN consumer adapter'],
] as const

type Slice = (typeof definitions)[number][0]
const alpha2OptIns = new Set<Slice>([
  '2.1',
  '2.2',
  '2.3',
  '2.8',
  '2.9',
  '4.1',
  '4.2',
  '3.6',
  '3.7',
  '3.8',
  '3.9',
  '3.10',
  '4.9',
  '4.10',
  '5.10',
  '6.9',
  '6.7',
  '8.2',
  '8.3',
  '8.4',
  '8.5',
  '8.6',
  '8.7',
  '8.8',
])

// Preserve the v1 target as the off-state baseline. Trial compatibility is scoped per slice.
function supportedVersions(id: Slice) {
  const forTarget = (target: Target): readonly string[] =>
    Object.freeze(alpha2OptIns.has(id) ? [targets[target], '0.4.0-alpha.2'] : [targets[target]])
  return Object.freeze({ web: forTarget('web'), desktop: forTarget('desktop') })
}
export const modelingMatrix = Object.freeze({
  version: 1,
  slices: Object.freeze(
    definitions.map(([id, legacy, capability]) =>
      Object.freeze({
        id,
        legacy,
        capability,
        targets,
        versions: supportedVersions(id),
        defaultEnabled: false as const,
      }),
    ),
  ),
})
const supported = new Map<string, ReturnType<typeof supportedVersions>>(
  modelingMatrix.slices.map((row) => [row.id, row.versions]),
)
type Rejection = 'unknown_target' | 'unknown_slice' | 'unsupported_version' | 'invalid_plan'
type Decision =
  { ok: false; code: Rejection } | { ok: true; target: Target; version: string; enabled: boolean }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function decide(target: Target, id: string, raw: string | undefined): Decision {
  const version = targets[target]
  const disabled = { ok: true, target, version, enabled: false } as const
  if (raw === undefined) return disabled
  let plans: unknown
  try {
    plans = JSON.parse(raw)
  } catch {
    return { ok: false, code: 'invalid_plan' }
  }
  if (!record(plans)) return { ok: false, code: 'invalid_plan' }
  if (!Object.hasOwn(plans, target)) return disabled
  const plan = plans[target]
  if (!record(plan) || !Array.isArray(plan.enable) || Object.keys(plan).length !== 2) {
    return { ok: false, code: 'invalid_plan' }
  }
  const requested = plan.version
  if (typeof requested !== 'string' || !supported.get(id)?.[target].includes(requested)) {
    return { ok: false, code: 'unsupported_version' }
  }
  const values: unknown[] = plan.enable
  if (new Set(values).size !== values.length) {
    return { ok: false, code: 'invalid_plan' }
  }
  for (const value of values) {
    if (typeof value !== 'string') return { ok: false, code: 'invalid_plan' }
    const versions = supported.get(value)
    if (!versions) return { ok: false, code: 'unknown_slice' }
    if (!versions[target].includes(requested)) return { ok: false, code: 'unsupported_version' }
  }
  return { ...disabled, version: requested, enabled: values.includes(id) }
}

/** Local settings select an explicit trial for this profile only. A supplied environment
 * always wins, including malformed or explicitly empty plans. Never mutate process.env. */
export function trialPolicy(
  profile: string | null | undefined,
  selectedVersion: unknown,
  source: NodeJS.ProcessEnv = process.env,
) {
  const target = profile === 'desktop' || profile === 'web' ? profile : undefined
  const configured = selectedVersion !== undefined && selectedVersion !== ''
  const version = selectedVersion === workflowVersion ? selectedVersion : 'unsupported'
  const fromSettings =
    target && configured
      ? JSON.stringify({ [target]: { version, enable: [...alpha2OptIns] } })
      : undefined
  const env: NodeJS.ProcessEnv = {
    get DSH_BLENDER_MODELING_ROLLOUT() {
      return source.DSH_BLENDER_MODELING_ROLLOUT ?? fromSettings
    },
  }
  function inspect() {
    const raw = env.DSH_BLENDER_MODELING_ROLLOUT
    const origin =
      source.DSH_BLENDER_MODELING_ROLLOUT !== undefined
        ? 'environment'
        : configured
          ? 'settings'
          : 'default'
    if (!target) return { origin, state: 'unknown_profile' }
    if (raw === undefined) return { origin, state: 'off' }
    const decision = decide(target, '4.1', raw)
    if (!decision.ok) return { origin, state: decision.code }
    const plans: unknown = JSON.parse(raw)
    if (!record(plans) || !Object.hasOwn(plans, target)) return { origin, state: 'other_profile' }
    const plan = plans[target]
    if (!record(plan) || !Array.isArray(plan.enable)) return { origin, state: 'invalid_plan' }
    return { origin, state: plan.enable.length ? 'enabled' : 'off', version: decision.version }
  }
  return { env, inspect, target: target ?? 'unknown' }
}

/** Binds two call paths, never persists a flag in a task or retries a failed side effect. */
export class ModelingRollout {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  inspect(target: string, id: string): Decision {
    if (target !== 'web' && target !== 'desktop') return { ok: false, code: 'unknown_target' }
    if (!supported.has(id)) return { ok: false, code: 'unknown_slice' }
    return decide(target, id, this.env.DSH_BLENDER_MODELING_ROLLOUT)
  }

  bind<A, B>(target: string, id: Slice, legacy: () => A, candidate: () => B): () => A | B {
    return () => {
      const decision = this.inspect(target, id)
      return decision.ok && decision.enabled ? candidate() : legacy()
    }
  }
}

/** Composition roots consume callbacks only. Policy and IDs stay private to this module. */
export function modelingSelectors(
  profile: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
) {
  const policy = new ModelingRollout(env)
  const select =
    (id: Slice) =>
    <A, B>(legacy: () => A, candidate: () => B) =>
      policy.bind(profile ?? '', id, legacy, candidate)()
  return Object.freeze({
    preset: select('2.1'),
    catalog: select('2.2'),
    router: select('2.3'),
    preload: select('2.8'),
    softNorms: select('2.9'),
    batchGuidance: workflowSelectors(profile, env).primitiveActions,
  })
}

export type ModelingSelectors = ReturnType<typeof modelingSelectors>

const operatorRequirements = Object.freeze({
  operators: Object.freeze(['4.1', '4.2'] as const),
  taskActions: Object.freeze(['4.1', '4.2', '3.6'] as const),
  taskInvocation: Object.freeze(['4.1', '4.2', '3.6', '3.7'] as const),
})

type OperatorSelector = <A, B>(legacy: () => A, candidate: () => B) => A | B

/** Cumulative operator opt-ins. Each call decides against one environment value. */
export function operatorSelectors(
  profile: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
) {
  const select =
    (ids: readonly Slice[]): OperatorSelector =>
    <A, B>(legacy: () => A, candidate: () => B): A | B => {
      if (profile !== 'web' && profile !== 'desktop') return legacy()
      const raw = env.DSH_BLENDER_MODELING_ROLLOUT
      const enabled = ids.every((id) => {
        const decision = decide(profile, id, raw)
        return decision.ok && decision.enabled
      })
      return enabled ? candidate() : legacy()
    }
  return Object.freeze({
    operators: select(operatorRequirements.operators),
    taskActions: select(operatorRequirements.taskActions),
    taskInvocation: select(operatorRequirements.taskInvocation),
  })
}

export type OperatorSelectors = ReturnType<typeof operatorSelectors>

const workflowRequirements = Object.freeze({
  taskProjection: Object.freeze(['4.1', '4.2', '3.6', '3.7', '3.8'] as const),
  taskTransport: Object.freeze(['4.1', '4.2', '3.6', '3.7', '3.8', '3.9'] as const),
  taskPanel: Object.freeze(['4.1', '4.2', '3.6', '3.7', '3.8', '3.9', '3.10'] as const),
  externalFence: Object.freeze(['4.1', '4.2', '4.9'] as const),
  kernelActions: Object.freeze(['4.1', '4.2', '4.9', '4.10'] as const),
  evaluationEvidence: Object.freeze(['4.1', '4.2', '3.6', '3.7', '4.9', '4.10', '6.9'] as const),
  graphActions: Object.freeze(['4.1', '4.2', '4.9', '4.10', '5.10'] as const),
  effectActions: Object.freeze(['4.1', '4.2', '4.9', '4.10', '8.2'] as const),
  primitiveActions: Object.freeze(['4.1', '4.2', '4.9', '4.10', '8.3'] as const),
  joinActions: Object.freeze(['4.1', '4.2', '4.9', '4.10', '8.4'] as const),
  meshActions: Object.freeze(['4.1', '4.2', '4.9', '4.10', '8.5'] as const),
  sculptActions: Object.freeze(['4.1', '4.2', '4.9', '4.10', '8.6'] as const),
  pureActions: Object.freeze(['4.1', '4.2', '8.7'] as const),
  recipeActions: Object.freeze(['4.1', '4.2', '4.9', '4.10', '8.2', '8.3', '8.8'] as const),
  viewEvidence: Object.freeze(['4.1', '4.2', '6.7'] as const),
})

type WorkflowSelector = <A, B>(legacy: () => A, candidate: () => B) => A | B
const workflowVersion = '0.4.0-alpha.2'

/** Cumulative read-view and SDK opt-ins at exact alpha.2. Each call decides against one environment value. */
export function workflowSelectors(
  profile: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
) {
  const select =
    (ids: readonly Slice[]): WorkflowSelector =>
    <A, B>(legacy: () => A, candidate: () => B): A | B => {
      if (profile !== 'web' && profile !== 'desktop') return legacy()
      const raw = env.DSH_BLENDER_MODELING_ROLLOUT
      const enabled = ids.every((id) => {
        const decision = decide(profile, id, raw)
        return decision.ok && decision.enabled && decision.version === workflowVersion
      })
      return enabled ? candidate() : legacy()
    }
  return Object.freeze({
    taskProjection: select(workflowRequirements.taskProjection),
    taskTransport: select(workflowRequirements.taskTransport),
    taskPanel: select(workflowRequirements.taskPanel),
    externalFence: select(workflowRequirements.externalFence),
    kernelActions: select(workflowRequirements.kernelActions),
    evaluationEvidence: select(workflowRequirements.evaluationEvidence),
    graphActions: select(workflowRequirements.graphActions),
    effectActions: select(workflowRequirements.effectActions),
    primitiveActions: select(workflowRequirements.primitiveActions),
    joinActions: select(workflowRequirements.joinActions),
    meshActions: select(workflowRequirements.meshActions),
    sculptActions: select(workflowRequirements.sculptActions),
    pureActions: select(workflowRequirements.pureActions),
    recipeActions: select(workflowRequirements.recipeActions),
    viewEvidence: select(workflowRequirements.viewEvidence),
  })
}

export type WorkflowSelectors = ReturnType<typeof workflowSelectors>
