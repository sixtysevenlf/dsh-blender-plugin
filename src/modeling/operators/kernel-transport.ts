/**
 * 1.8 Host→Gateway trusted kernel transport.
 *
 * Registers the frozen P actions only when the packaged runtime contains the
 * supervised Gateway proof/bound-call capability and the packaged Python kernel
 * dispatch is present. Calls reuse the 1.4 registry/surface/Invoker, the real
 * Host session resolution, the 1.9 withSupervisedModelingCall IPC proof and the
 * 1.10 Gateway call binding. The Gateway remains the sole authority for GUI
 * session, lease, exclusive write scope and revocation checks.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import {
  isGraphModelingOp,
  issueKernelRouteEvidence,
  type KernelRouteEvidence,
} from '../../contracts/modeling-op.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'
import { callerFromExec } from '../../host/exec-context.js'
import { activeDelegation, type Delegation } from '../../host/native-delegation.js'
import {
  withSupervisedModelingCall,
  type SupervisedModelingCallGuard,
} from '../../host/backend/delegation-channel.js'
import type { ModelingOpBinding } from '../../tools/op/index.js'
import {
  KERNEL_ACT_TIMEOUT_MS,
  KERNEL_PLAN_TIMEOUT_MS,
  kernelRuntimePaths,
} from '../../tools/op/plan.js'
import { requireReadySession } from '../../tools/shared/session.js'
import { MODELING_ACTION_DESCRIPTORS } from '#shared/protocol/tool-surface.generated.js'
import {
  createOperatorAdapter,
  primitiveCreationReady,
  type KernelOperatorContextProvider,
} from './adapters.js'
import { graphImplementationOps } from './graph-readiness.js'
import { createOperatorInvoker, type OperatorCoordinationOptions } from './invoker.js'
import { rejectedReceipt } from './receipt.js'
import {
  actionDescriptor,
  createOperatorRegistry,
  isCreationOp,
  isDeclaredFailure,
  isPlainRecord,
} from './registry.js'
import type { OperatorSelectors, WorkflowSelectors } from '../rollout.js'
import type { OperatorCaller, OperatorDomainResult, OperatorHandler } from './types.js'
const P_DESCRIPTORS = MODELING_ACTION_DESCRIPTORS.filter(
  (entry) =>
    entry.owner === 'P' &&
    entry.tier === 'blender-session' &&
    (entry.effect === 'read' || entry.effect === 'write'),
)
const BASE_P_OPS = P_DESCRIPTORS.filter(
  (entry) =>
    !entry.op.startsWith('modeling_gn_') &&
    entry.op !== 'modeling_evaluate' &&
    !isCreationOp(entry.op),
).map((entry) => entry.op)
const CREATION_P_OPS = P_DESCRIPTORS.filter((entry) => isCreationOp(entry.op)).map(
  (entry) => entry.op,
)
const GRAPH_P_OPS = P_DESCRIPTORS.filter((entry) => entry.op.startsWith('modeling_gn_')).map(
  (entry) => entry.op,
)
export interface KernelReadinessOptions {
  readonly gatewayPath?: string
  readonly kernelPath?: string
  readonly exists?: (file: string) => boolean
  readonly readText?: (file: string) => string
  readonly env?: NodeJS.ProcessEnv
}
export interface KernelReadiness {
  readonly ready: boolean
  readonly gateway: boolean
  readonly kernel: boolean
  readonly ops: readonly string[]
}
export interface KernelTransportOptions {
  readonly binding: GatewayBinding
  readonly selectors: OperatorSelectors
  readonly workflow: WorkflowSelectors
  readonly coordination?: OperatorCoordinationOptions
  readonly readiness?: KernelReadinessOptions
}
interface KernelCallState {
  readonly exec: unknown
  caller: OperatorCaller | null
  link: Delegation | null
  sessionId: string | null
  instanceId: string | null
}
interface ResolvedSession {
  readonly ok: true
  readonly id: string
  readonly instanceId: string
}
const GATEWAY_CAPABILITY_FILES = [
  ['http/delegation-channel.js', 'verifyModeling'],
  ['core/dispatcher/modeling.js', 'bound_call'],
  ['http/middleware.js', 'verifiedModelingCall'],
  ['http/router.js', 'checkModelingProof'],
] as const
export function kernelDispatchPath(here?: string): string {
  if (here === undefined) return kernelRuntimePaths().kernelPath
  return path.join(
    path.resolve(here, '..'),
    'blender',
    'python',
    'dsh_blender_runtime',
    'modeling',
    'actions',
    'dispatch.py',
  )
}
function gatewayCapabilityReady(
  gatewayPath: string,
  exists: (file: string) => boolean,
  readText: (file: string) => string,
): boolean {
  if (!exists(gatewayPath)) return false
  const runtimeDir = path.dirname(gatewayPath)
  return GATEWAY_CAPABILITY_FILES.every(([relative, marker]) => {
    const file = path.join(runtimeDir, ...relative.split('/'))
    if (!exists(file)) return false
    try {
      return readText(file).includes(marker)
    } catch {
      return false
    }
  })
}
function kernelImplementationOps(
  dispatchPath: string,
  exists: (file: string) => boolean,
  readText: (file: string) => string,
): string[] {
  if (!exists(dispatchPath)) return []
  const domain = path.dirname(path.dirname(dispatchPath))
  const needed = [
    'actions/guarded_write.py',
    'modifier_stack.py',
    'intents.py',
    'resources.py',
    'observe.py',
    'revisions.py',
    'dependencies.py',
    'geometry_stats.py',
    'writesets.py',
    'coordination.py',
    'checkpoint.py',
    'recovery.py',
    '../generated/registry.py',
  ]
  if (!needed.every((relative) => exists(path.resolve(domain, relative)))) return []
  let text: string
  try {
    text = readText(dispatchPath)
  } catch {
    return []
  }
  if (!text.includes('def bound_call(') || !text.includes('def execute(')) return []
  return BASE_P_OPS.filter((op) => text.includes('"' + op + '"') || text.includes("'" + op + "'"))
}
/** Read the real packaged runtime and kernel implementation; fail closed when unready. */
export function resolveKernelReadiness(options: KernelReadinessOptions = {}): KernelReadiness {
  const exists = options.exists ?? existsSync
  const readText = options.readText ?? ((file: string) => readFileSync(file, 'utf8'))
  const defaults = kernelRuntimePaths(options.env ?? process.env, exists)
  const gatewayPath = options.gatewayPath ?? defaults.gatewayPath
  const dispatchPath = options.kernelPath ?? defaults.kernelPath
  const gateway = gatewayCapabilityReady(gatewayPath, exists, readText)
  const baseOps = kernelImplementationOps(dispatchPath, exists, readText)
  let graphOps: string[] = []
  if (baseOps.length > 0) {
    let dispatchText: string
    try {
      dispatchText = readText(dispatchPath)
    } catch {
      dispatchText = ''
    }
    if (dispatchText.length > 0) {
      graphOps = graphImplementationOps(dispatchPath, dispatchText, exists, readText, GRAPH_P_OPS)
    }
  }
  const ops = [...baseOps, ...graphOps]
  if (baseOps.length && evaluationReady(dispatchPath, exists, readText))
    ops.push('modeling_evaluate')
  if (baseOps.length > 0) {
    for (const op of CREATION_P_OPS) {
      if (
        actionDescriptor(op)?.effect === 'write' &&
        primitiveCreationReady(dispatchPath, exists, readText, op)
      ) {
        ops.push(op)
      }
    }
  }
  const kernel = baseOps.length > 0
  return { ready: gateway && kernel, gateway, kernel, ops }
}
function evaluationReady(
  dispatch: string,
  exists: (file: string) => boolean,
  read: (file: string) => string,
) {
  const root = path.resolve(path.dirname(dispatch), '../evaluation')
  const required = [
    'action',
    'evidence',
    'assess',
    'assessment_result',
    'assessment_policy',
    'rulepacks',
    'approved_policy',
    'delivery_policy',
    'assessment_evidence',
    'assessment_rules',
    'topology',
    'topology_advanced',
  ]
  if (!required.every((name) => exists(path.join(root, name + '.py')))) return false
  try {
    const code = read(dispatch)
    return (
      /^def execute_read\(/m.test(read(path.join(root, 'action.py'))) &&
      /^ {4}"modeling_evaluate": "read",$/m.test(code) &&
      /^ {8}result = action\.execute_read\(value\)$/m.test(code)
    )
  } catch {
    return false
  }
}
function resolveCaller(
  exec: unknown,
): { readonly caller: OperatorCaller; readonly link: Delegation | null } | null {
  if (!isPlainRecord(exec)) return null
  const agent = exec.agent
  if (!isPlainRecord(agent)) return null
  const signal = exec.signal
  if (signal instanceof AbortSignal && signal.aborted) return null
  const info = callerFromExec(exec)
  if (!info.agentId || info.agentId === 'unknown-agent') return null
  if (!info.dshSessionId || info.dshSessionId === 'unknown-session') return null
  if (info.role === 'main') {
    if (info.parentAgentId || activeDelegation(agent) !== undefined) return null
    return { caller: { id: info.agentId, role: 'main' }, link: null }
  }
  if (info.dshSessionId !== info.agentId) return null
  const link = activeDelegation(agent)
  if (!link || !link.live()) return null
  if (
    !info.parentAgentId ||
    link.parentId !== info.parentAgentId ||
    link.childId !== info.agentId
  ) {
    return null
  }
  return { caller: { id: info.agentId, role: 'sub' }, link }
}
async function resolveKernelSession(
  binding: GatewayBinding,
  requested: string | null,
): Promise<ResolvedSession | { ok: false }> {
  try {
    const ready = await requireReadySession(binding, undefined, requested ?? undefined)
    if (!ready.ok) return { ok: false }
    const id = String(ready.session.id || '')
    const instanceId = String(ready.instanceId || '')
    if (!id || !instanceId) return { ok: false }
    return { ok: true, id, instanceId }
  } catch {
    return { ok: false }
  }
}
function kernelContextProvider(
  binding: GatewayBinding,
  callScope: AsyncLocalStorage<KernelCallState>,
): KernelOperatorContextProvider {
  return async (request) => {
    const state = callScope.getStore()
    if (!state) return null
    const resolved = resolveCaller(state.exec)
    if (!resolved) return null
    state.caller = resolved.caller
    state.link = resolved.link
    const session = await resolveKernelSession(binding, request.sessionId)
    if (!session.ok) {
      if (request.sessionId) {
        return {
          caller: resolved.caller,
          session: { id: request.sessionId, active: false, authorized: false },
          scope: null,
          checkpoint: null,
        }
      }
      return { caller: resolved.caller, session: null, scope: null, checkpoint: null }
    }
    state.sessionId = session.id
    state.instanceId = session.instanceId
    const descriptor = actionDescriptor(request.op)
    const scope =
      descriptor?.effect === 'write' ? { id: session.id, kind: 'exclusive' as const } : null
    return {
      caller: resolved.caller,
      session: { id: session.id, active: true, authorized: true },
      scope,
      checkpoint: null,
    }
  }
}
function callLive(state: KernelCallState): boolean {
  const exec = isPlainRecord(state.exec) ? state.exec : null
  const signal = exec?.signal
  if (signal instanceof AbortSignal && signal.aborted) return false
  if (state.caller?.role === 'sub') return state.link !== null && state.link.live()
  return state.link === null
}

function failureDomain(
  code: string,
  sceneChanged: boolean | 'unknown' = false,
  recovery: 'rejected_before_write' | 'compensated' | 'needs_recovery' = 'rejected_before_write',
): OperatorDomainResult {
  return {
    ok: false,
    committed: false,
    complete: false,
    targets: [],
    affected: [],
    persistence: null,
    observations: [],
    artifacts: [],
    failure: { code, scene_changed: sceneChanged, recovery },
  }
}

function mapGatewayCode(
  raw: string,
  effect: 'read' | 'write',
): {
  code: string
  scene: boolean | 'unknown'
  recovery: 'rejected_before_write' | 'needs_recovery'
} {
  const rejected = { scene: false as const, recovery: 'rejected_before_write' as const }
  if (raw === 'caller_identity_required') return { code: 'caller_identity_required', ...rejected }
  if (raw === 'invalid_params') return { code: 'invalid_params', ...rejected }
  if (raw === 'unsupported') return { code: 'unsupported', ...rejected }
  if (raw === 'session_unavailable' || raw === 'session_not_found') {
    return { code: 'session_required', ...rejected }
  }
  if (raw === 'session_not_ready' || raw === 'session_ambiguous') {
    return { code: 'session_not_ready', ...rejected }
  }
  if (raw === 'leased' || raw === 'py_busy' || raw === 'scope_conflict') {
    return { code: effect === 'write' ? 'scope_conflict' : 'scope_forbidden', ...rejected }
  }
  if (
    [
      'scope_required',
      'scope_forbidden',
      'human_paused',
      'human_modified',
      'permission_denied',
      'session_not_owner',
      'not_attached',
      'grant_expired',
    ].includes(raw)
  ) {
    return { code: 'scope_forbidden', ...rejected }
  }
  return effect === 'write'
    ? { code: 'modeling_recovery_required', scene: 'unknown', recovery: 'needs_recovery' }
    : { code: 'unsupported', ...rejected }
}

function mapGatewayFailure(
  op: string,
  effect: 'read' | 'write',
  reply: Record<string, unknown>,
): OperatorDomainResult {
  const raw =
    typeof reply.code === 'string' ? reply.code : typeof reply.error === 'string' ? reply.error : ''
  if (
    effect === 'write' &&
    (reply.ok === true ||
      reply.committed === true ||
      reply.scene_changed === true ||
      reply.scene_changed === 'unknown' ||
      reply.recovery === 'needs_recovery' ||
      raw === 'modeling_recovery_required')
  ) {
    return failureDomain(
      'modeling_recovery_required',
      reply.committed === true || reply.scene_changed === true ? true : 'unknown',
      'needs_recovery',
    )
  }
  if (raw && isDeclaredFailure(op, raw)) {
    const scene =
      reply.scene_changed === true || reply.scene_changed === 'unknown'
        ? reply.scene_changed
        : false
    const recovery =
      reply.recovery === 'compensated' || reply.recovery === 'needs_recovery'
        ? reply.recovery
        : 'rejected_before_write'
    return failureDomain(raw, scene, recovery)
  }
  const mapped = mapGatewayCode(raw, effect)
  return failureDomain(mapped.code, mapped.scene, mapped.recovery)
}

function kernelHandler(
  op: string,
  effect: 'read' | 'write',
  binding: GatewayBinding,
  callScope: AsyncLocalStorage<KernelCallState>,
): OperatorHandler {
  return async (input) => {
    const state = callScope.getStore()
    if (!state || !state.caller || !state.sessionId || !state.instanceId) {
      return failureDomain('session_required')
    }
    const body =
      effect === 'read'
        ? {
            modeling: { version: 1, op, input },
            sessionId: state.sessionId,
            instanceId: state.instanceId,
          }
        : {
            modeling: { version: 1, op, input },
            sessionId: state.sessionId,
            instanceId: state.instanceId,
            py: true,
            write_scope: 'exclusive',
          }
    const pathText = effect === 'read' ? '/plan' : '/act'
    const timeoutMs = effect === 'read' ? KERNEL_PLAN_TIMEOUT_MS : KERNEL_ACT_TIMEOUT_MS
    let reply: Record<string, unknown>
    try {
      const guard: SupervisedModelingCallGuard = {
        isLive: () => callLive(state),
        ...(state.link ? { link: state.link } : {}),
      }
      const result = await withSupervisedModelingCall(guard, () =>
        binding.client.requestJson<Record<string, unknown>>({
          method: 'POST',
          path: pathText,
          body,
          timeoutMs,
        }),
      )
      reply = result.ok
        ? isPlainRecord(result.value)
          ? result.value
          : { ok: false, code: 'backend_error' }
        : { ...result.failure }
    } catch {
      // Once the transport is called, failure to receive a reply cannot prove no edit ran.
      return effect === 'write'
        ? failureDomain('modeling_recovery_required', 'unknown', 'needs_recovery')
        : failureDomain('scope_forbidden')
    }
    if (reply.ok === true && reply.op === op && isPlainRecord(reply.result)) {
      return reply.result as unknown as OperatorDomainResult
    }
    return mapGatewayFailure(op, effect, reply)
  }
}

export function createKernelTransportBinding(
  options: KernelTransportOptions,
): ModelingOpBinding | undefined {
  return options.workflow.kernelActions(
    () => undefined,
    () => buildKernelTransportBinding(options),
  )
}

function buildKernelTransportBinding(
  options: KernelTransportOptions,
): ModelingOpBinding | undefined {
  const readiness = resolveKernelReadiness(options.readiness)
  if (!readiness.ready) return undefined
  const coreOps = readiness.ops.filter((op) => !isCreationOp(op))
  const baseOps = coreOps.filter((op) => !isGraphModelingOp(op))
  const graphSelection = options.workflow.graphActions(
    () => baseOps,
    () => coreOps,
  )
  const creationOps = readiness.ops.filter(isCreationOp)
  const primitiveSelection = options.workflow.primitiveActions(
    () => graphSelection,
    () => [...graphSelection, ...creationOps],
  )
  const allowedOps = options.workflow.evaluationEvidence(
    () => primitiveSelection.filter((op) => op !== 'modeling_evaluate'),
    () => primitiveSelection,
  )
  const evidence: KernelRouteEvidence[] = []
  for (const op of allowedOps) {
    const descriptor = actionDescriptor(op)
    if (!descriptor || descriptor.owner !== 'P' || descriptor.tier !== 'blender-session') continue
    if (descriptor.effect !== 'read' && descriptor.effect !== 'write') continue
    const issued = issueKernelRouteEvidence({
      op,
      route: 'gateway.modeling',
      version: 1,
      owner: descriptor.owner,
      tier: descriptor.tier,
      effect: descriptor.effect,
      roles: [...descriptor.roles],
      receiptVersion: 1,
    })
    if (issued.ok) evidence.push(issued.evidence)
  }
  if (evidence.length === 0) return undefined
  const callScope = new AsyncLocalStorage<KernelCallState>()
  const registry = createOperatorRegistry()
  const invoker = createOperatorInvoker(
    registry,
    options.coordination ? { coordination: options.coordination } : {},
  )
  for (const item of evidence) {
    const descriptor = actionDescriptor(item.op)
    if (!descriptor || (descriptor.effect !== 'read' && descriptor.effect !== 'write')) continue
    registry.register(
      item.op,
      kernelHandler(item.op, descriptor.effect, options.binding, callScope),
    )
  }
  const base = createOperatorAdapter(
    options.selectors,
    registry,
    (op) => Promise.resolve(rejectedReceipt(op, 'unsupported')),
    {
      workflow: options.workflow,
      evidence,
      context: kernelContextProvider(options.binding, callScope),
      invoke: (op, input, context) => invoker.invoke(op, input, context),
    },
  )
  if (!base) return undefined
  return {
    ops: base.ops,
    ...(base.kernel ? { kernel: base.kernel } : {}),
    invoke(args, exec) {
      const state: KernelCallState = {
        exec,
        caller: null,
        link: null,
        sessionId: null,
        instanceId: null,
      }
      return callScope.run(state, () => base.invoke(args, exec))
    },
    render: base.render,
  }
}

/** Merge independent H ledger and P kernel bindings without sharing their gates. */
export function mergeModelingOpBindings(
  host: ModelingOpBinding | undefined,
  kernel: ModelingOpBinding | undefined,
): ModelingOpBinding | undefined {
  if (!host) return kernel
  if (!kernel) return host
  const hostOps = new Set(host.ops)
  const kernelOps = new Set(kernel.ops)
  const merged: ModelingOpBinding = {
    ops: [...new Set([...host.ops, ...kernel.ops])],
    invoke(args, exec) {
      const op = typeof args.op === 'string' ? args.op : ''
      if (kernelOps.has(op) && !hostOps.has(op)) return kernel.invoke(args, exec)
      if (hostOps.has(op)) return host.invoke(args, exec)
      if (kernelOps.has(op)) return kernel.invoke(args, exec)
      return host.invoke(args, exec)
    },
    render(value) {
      if (isPlainRecord(value) && value.op === 'modeling_evaluate' && kernelOps.has(value.op)) {
        return kernel.render(value)
      }
      return host.render(value)
    },
  }
  const surface = kernel.kernel ?? host.kernel
  if (surface) merged.kernel = surface
  return merged
}
