/**
 * Resource-level WritePlan derivation, validation and short single-writer claims for
 * modeling P actions. Pure in-memory module: no bpy, no Gateway process and no
 * model-supplied authorization booleans. The trusted host authorizes each plan at the
 * invocation boundary; this module only consumes validated plans.
 */

export interface WriteRequestFacts {
  primary: { id: string } | null
  modifier: { id: string } | null
  cutter: { id: string } | null
  consuming: boolean
  persistence?: unknown
  taskId?: string | null
  acceptanceVersion?: number | null
  revises?: boolean
}

export interface ResourceWritePlan {
  version: 1
  validated: boolean
  verb: string
  reads: string[]
  writes: string[]
  consumes: string[]
  deletes: string[]
  affected: string[]
  scope: { kind: 'exclusive' } | { kind: 'resources'; resources: string[] }
  exclusive_scope: boolean
}

export interface ResourceScopeFacts {
  kind: 'exclusive' | 'resources'
  resources?: string[]
}

export interface ResourceLease {
  ok: true
  token: symbol
  release(): void
}

export interface ResourceLeaseFailure {
  ok: false
  code: string
}

export interface PlanCheckOptions {
  op?: string
  request?: WriteRequestFacts
  scope?: ResourceScopeFacts | null
}

export interface ResourceCoordinator {
  validate(
    plan: unknown,
    options?: PlanCheckOptions,
  ): { ok: true; plan: ResourceWritePlan } | { ok: false; code: string }
  acquire(
    plan: unknown,
    actorId: string,
    options?: PlanCheckOptions & { waitMs?: number },
  ): Promise<ResourceLease | ResourceLeaseFailure>
}

function uniqueIds(ids: readonly string[]): string[] {
  const out: string[] = []
  for (const id of ids) if (typeof id === 'string' && id && !out.includes(id)) out.push(id)
  return out
}

function isNonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function deriveResourcePlan(op: string, request: WriteRequestFacts): ResourceWritePlan {
  const primary = request.primary
  const reads: string[] = []
  if (primary) reads.push(primary.id)
  if (request.modifier) reads.push(request.modifier.id)
  if (request.cutter) reads.push(request.cutter.id)
  const writes = primary ? [primary.id, ...(request.modifier ? [request.modifier.id] : [])] : []
  const consumes = request.consuming && request.cutter ? [request.cutter.id] : []
  const removes = op === 'modeling_modifier_remove' || op === 'modeling_modifier_bake'
  const deletes = [...consumes, ...(removes && request.modifier ? [request.modifier.id] : [])]
  const affected = uniqueIds([...writes, ...consumes])
  const resources = uniqueIds([...writes, ...consumes, ...deletes, ...affected]).sort()
  return {
    version: 1,
    validated: true,
    verb: op,
    reads: uniqueIds(reads),
    writes,
    consumes,
    deletes,
    affected,
    scope: { kind: 'resources', resources },
    exclusive_scope: false,
  }
}

function readIdList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const out: string[] = []
  for (const item of value) {
    if (!isNonBlank(item) || out.includes(item)) return null
    out.push(item)
  }
  return out
}

function readPlanScope(
  value: unknown,
): { kind: 'exclusive' } | { kind: 'resources'; resources: string[] } | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (record.kind === 'exclusive') return { kind: 'exclusive' }
  if (record.kind !== 'resources') return null
  const resources = readIdList(record.resources)
  return resources ? { kind: 'resources', resources } : null
}

function validBooleanConsumption(
  op: string,
  plan: ResourceWritePlan,
  request: WriteRequestFacts,
): boolean {
  if (op !== 'modeling_boolean_add' || !request.cutter) return true
  const cutterId = request.cutter.id
  if (request.consuming) {
    if (!plan.consumes.includes(cutterId) || !plan.deletes.includes(cutterId)) return false
    if (!plan.affected.includes(cutterId)) return false
    return plan.scope.kind === 'exclusive' || plan.scope.resources.includes(cutterId)
  }
  return ![plan.writes, plan.consumes, plan.deletes, plan.affected].some((list) =>
    list.includes(cutterId),
  )
}

function validModifierTargets(
  op: string,
  plan: ResourceWritePlan,
  request: WriteRequestFacts,
): boolean {
  if (!request.modifier || op === 'modeling_boolean_add') return true
  const modifierId = request.modifier.id
  if (!plan.writes.includes(modifierId)) return false
  if (plan.scope.kind === 'resources' && !plan.scope.resources.includes(modifierId)) return false
  const removes = op === 'modeling_modifier_remove' || op === 'modeling_modifier_bake'
  return removes ? plan.deletes.includes(modifierId) : !plan.deletes.includes(modifierId)
}

export function validateResourcePlan(
  value: unknown,
  op?: string,
  request?: WriteRequestFacts,
): ResourceWritePlan | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (raw.version !== 1 || raw.validated !== true || !isNonBlank(raw.verb)) return null
  if (op !== undefined && raw.verb !== op) return null
  const reads = readIdList(raw.reads)
  const writes = readIdList(raw.writes)
  const consumes = readIdList(raw.consumes)
  const deletes = readIdList(raw.deletes)
  const affected = readIdList(raw.affected)
  const scope = readPlanScope(raw.scope)
  if (!reads || !writes || !consumes || !deletes || !affected || !scope) return null
  if (typeof raw.exclusive_scope !== 'boolean' || writes.length === 0) return null
  if (scope.kind === 'exclusive') {
    if (!raw.exclusive_scope) return null
  } else {
    if (raw.exclusive_scope) return null
    const required = uniqueIds([...writes, ...consumes, ...deletes, ...affected])
    if (!required.every((id) => scope.resources.includes(id))) return null
  }
  const plan: ResourceWritePlan = {
    version: 1,
    validated: true,
    verb: raw.verb,
    reads,
    writes,
    consumes,
    deletes,
    affected,
    scope,
    exclusive_scope: raw.exclusive_scope,
  }
  if (request && op && !validBooleanConsumption(op, plan, request)) return null
  if (request && op && !validModifierTargets(op, plan, request)) return null
  return plan
}

export function planRequiredIds(plan: ResourceWritePlan): string[] {
  return uniqueIds([
    ...(plan.scope.kind === 'resources' ? plan.scope.resources : []),
    ...plan.writes,
    ...plan.consumes,
    ...plan.deletes,
    ...plan.affected,
  ])
}

export function planScopeAllowed(
  scope: ResourceScopeFacts | null | undefined,
  plan: ResourceWritePlan,
): boolean {
  if (plan.exclusive_scope || plan.scope.kind === 'exclusive') {
    return scope !== null && scope !== undefined && scope.kind === 'exclusive'
  }
  if (!scope || (scope.kind !== 'exclusive' && scope.kind !== 'resources')) return false
  if (scope.kind === 'exclusive') return true
  const resources = scope.resources
  if (!Array.isArray(resources)) return false
  return planRequiredIds(plan).every((id) => resources.includes(id))
}

function checkPlan(plan: unknown, options?: PlanCheckOptions) {
  const validated = validateResourcePlan(plan, options?.op, options?.request)
  if (!validated) return { ok: false as const, code: 'invalid_params' }
  if (options?.scope !== undefined && !planScopeAllowed(options.scope, validated)) {
    return { ok: false as const, code: 'scope_forbidden' }
  }
  return { ok: true as const, plan: validated }
}

export function createResourceCoordinator(): ResourceCoordinator {
  const claims = new Map<string, symbol>()
  const waiters = new Set<() => void>()
  function canAcquire(keys: string[] | null): boolean {
    if (keys === null) return claims.size === 0
    if (claims.has('*')) return false
    return keys.every((key) => !claims.has(key))
  }
  function releaseToken(token: symbol, keys: string[]): void {
    for (const key of keys) if (claims.get(key) === token) claims.delete(key)
    for (const wake of [...waiters]) {
      waiters.delete(wake)
      wake()
    }
  }
  function acquireNow(plan: ResourceWritePlan, actorId: string): ResourceLease | null {
    const exclusive = plan.exclusive_scope || plan.scope.kind === 'exclusive'
    const keys = exclusive ? null : planRequiredIds(plan)
    const leaseKeys = keys === null ? ['*'] : keys
    if (!canAcquire(keys)) return null
    const token = Symbol(actorId)
    for (const key of leaseKeys) claims.set(key, token)
    let released = false
    return {
      ok: true,
      token,
      release() {
        if (released) return
        released = true
        releaseToken(token, leaseKeys)
      },
    }
  }
  function waitForRelease(waitMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      let done = false
      const finish = (value: boolean) => {
        if (done) return
        done = true
        clearTimeout(timer)
        waiters.delete(wake)
        resolve(value)
      }
      const wake = () => finish(true)
      const timer = setTimeout(() => finish(false), waitMs)
      waiters.add(wake)
    })
  }
  return {
    validate(plan, options) {
      return checkPlan(plan, options)
    },
    async acquire(plan, actorId, options) {
      if (!isNonBlank(actorId)) return { ok: false, code: 'caller_identity_required' }
      const checked = checkPlan(plan, options)
      if (!checked.ok) return checked
      const waitMs = Math.max(0, options?.waitMs ?? 0)
      const deadline = Date.now() + waitMs
      for (;;) {
        const lease = acquireNow(checked.plan, actorId)
        if (lease) return lease
        const remaining = deadline - Date.now()
        if (remaining <= 0) return { ok: false, code: 'scope_conflict' }
        await waitForRelease(remaining)
      }
    },
  }
}
