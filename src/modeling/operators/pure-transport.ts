/**
 * Pure-compute transport for blender_op.
 *
 * Filters generated C / pure-compute / read descriptors (never a second list),
 * checks the explicit workflow.pureActions slice, preflights the packaged worker
 * and trusted python, and runs each call through an independent OperatorRegistry,
 * the unified Invoker/Receipt and the Host process boundary. No GUI session,
 * Gateway connection or Blender write scope is required.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import {
  buildKernelModelingOpOutputSchema,
  buildKernelModelingOpParameters,
  type KernelModelingSurface,
} from '../../contracts/modeling-op.js'
import { callerFromExec } from '../../host/exec-context.js'
import {
  resolvePureComputeReadiness,
  runPureCompute,
  type PureComputeOutcome,
  type PureComputeReadiness,
  type PureComputeRequest,
} from '../../host/modeling-compute.js'
import type { ModelingOpBinding } from '../../tools/op/index.js'
import { MODELING_ACTION_DESCRIPTORS } from '#shared/protocol/tool-surface.generated.js'
import { createOperatorInvoker } from './invoker.js'
import { snapshotModelingInput } from './invoker-snapshot.js'
import { renderPureReceipt } from './pure-projection.js'
import { rejectedReceipt } from './receipt.js'
import { createOperatorRegistry, isPlainRecord } from './registry.js'
import type {
  OperatorCaller,
  OperatorContext,
  OperatorDomainResult,
  OperatorHandler,
  OperatorRole,
} from './types.js'
import type { WorkflowSelectors } from '../rollout.js'

type PureActionSelector = <A, B>(legacy: () => A, candidate: () => B) => A | B

// Bytes read from stdin by pure_modeling.py, including op and the input envelope.
const WORKER_INPUT_BYTES = 512 * 1024
const ALLOWED_KEYS = new Set(['action', 'op', 'modeling'])
const FORBIDDEN_KEYS = new Set(
  (
    'agentId agent_id role caller identity owner scope authorization authorized permissions permission ' +
    'version receipt_version write_scope trusted_context trustedContext decision_grant decisionGrant ' +
    'grant grant_token grantToken human_decision humanDecision decision decision_id request_sha256 ' +
    'public_key publicKey public_keys publicKeys verification_key verificationKey verification_keys ' +
    'verificationKeys alg kid typ iss aud sidecar decision_sidecar decisionSidecar user_accepted ' +
    'userAccepted dry_run args session session_id sessionId instance instance_id instanceId ' +
    'code script path paths file files python pythonPath python_path exe executable command cmd ' +
    'shell cwd env force wait lease timeout timeoutMs worker worker_path workerPath ' +
    'max_output maxOutput output_limit outputLimit'
  ).split(' '),
)
const PURE_OPS = MODELING_ACTION_DESCRIPTORS.filter((entry) => {
  const descriptor = entry as unknown as { owner: string; tier: string; effect: string }
  return (
    descriptor.owner === 'C' && descriptor.tier === 'pure-compute' && descriptor.effect === 'read'
  )
}).map((entry) => entry.op)

interface PureCallState {
  readonly numericDraftClass?: number
  readonly caller: OperatorCaller
  readonly signal?: AbortSignal
}

export interface PureTransportOptions {
  readonly readiness?: PureComputeReadiness
  readonly compute?: (request: PureComputeRequest) => Promise<PureComputeOutcome>
}

/** Local structural view: only requires the pureActions method added by its owner. */
interface PureWorkflowSelectors {
  readonly pureActions?: PureActionSelector
}

function pureSelector(workflow: WorkflowSelectors): PureActionSelector | undefined {
  const select = (workflow as unknown as PureWorkflowSelectors).pureActions
  return typeof select === 'function' ? select : undefined
}

// Only this binding decodes these external forms. Canonical action schemas stay unchanged.
const SHAPE_INPUTS = [
  {
    op: 'modeling_shape_draft',
    field: 'object_class',
    alternative: 'number',
    note: '草稿类别可用数字，未知值按原类型回显。',
  },
  { op: 'modeling_shape_draft', field: 'hint', note: '空提示按省略处理。' },
  {
    op: 'modeling_shape_plan',
    field: 'object_class',
    note: '空类别按省略处理，数字类别仅供草稿使用。',
  },
  {
    op: 'modeling_shape_draft_check',
    field: 'record',
    alternative: 'string',
    note: '可传对象或编码同一对象的 JSON 字符串，空白草稿会逐项列错。',
  },
] as const

function hasForbidden(value: unknown, op: string, path: (string | null)[] = []): boolean {
  if (path.length > 32) return true
  if (Array.isArray(value)) return value.some((item) => hasForbidden(item, op, [...path, null]))
  if (!isPlainRecord(value)) return false
  for (const [key, child] of Object.entries(value)) {
    // The legacy form records a part's geometric role, not a caller role.
    if (
      op === 'modeling_shape_draft_check' &&
      key === 'role' &&
      path.length === 3 &&
      path[0] === 'record' &&
      path[1] === 'parts' &&
      path[2] === null &&
      (child === null ||
        (typeof child === 'string' && ['', '主体', '配件', '重复件'].includes(child)))
    )
      continue
    if (FORBIDDEN_KEYS.has(key) || hasForbidden(child, op, [...path, key])) return true
  }
  return false
}

interface PureEnvelope {
  input: Record<string, unknown>
  numericDraftClass?: number
}

function decodeInput(op: string, raw: Record<string, unknown>): PureEnvelope | null {
  const input = { ...raw }
  if (op === 'modeling_shape_draft_check' && typeof input.record === 'string') {
    // Bound the encoded form before parsing. The worker repeats the byte limit on decoded input.
    if (Buffer.byteLength(input.record, 'utf8') > WORKER_INPUT_BYTES) return null
    try {
      const record = snapshotModelingInput(JSON.parse(input.record))
      if (!record) return null
      input.record = record
    } catch {
      return null
    }
  }
  if (Object.hasOwn(input, 'op') || hasForbidden(input, op)) return null
  if (op === 'modeling_shape_plan' && input.object_class === '') delete input.object_class
  if (op === 'modeling_shape_draft') {
    if (input.hint === '') delete input.hint
    if (typeof input.object_class === 'number') {
      // The strict snapshot checked the number. Validate its text form against the frozen
      // action, then preserve the original type for the formula and its content digest.
      const numericDraftClass = input.object_class
      input.object_class = String(numericDraftClass)
      return { input, numericDraftClass }
    }
  }
  return { input }
}

function validEnvelope(
  source: Record<string, unknown>,
  ops: readonly string[],
): PureEnvelope | null {
  const args = snapshotModelingInput(source)
  if (!args) return null
  const op = args.op
  if (typeof op !== 'string' || !ops.includes(op)) return null
  for (const key of Object.keys(args)) if (!ALLOWED_KEYS.has(key)) return null
  if (Object.hasOwn(args, 'action') && args.action !== 'plan') return null
  if (!Object.hasOwn(args, 'modeling') || !isPlainRecord(args.modeling)) return null
  return decodeInput(op, args.modeling)
}

function resolveCaller(exec: unknown): { caller: OperatorCaller; signal?: AbortSignal } | null {
  if (!isPlainRecord(exec) || !isPlainRecord(exec.agent)) return null
  let info
  try {
    info = callerFromExec(exec)
  } catch {
    return null
  }
  if (!info.agentId || info.agentId === 'unknown-agent') return null
  const role: OperatorRole = info.role === 'main' ? 'main' : 'sub'
  const signal = exec.signal
  return {
    caller: { id: info.agentId, role },
    ...(signal instanceof AbortSignal ? { signal } : {}),
  }
}

function failureDomain(code: string): OperatorDomainResult {
  return {
    ok: false,
    committed: false,
    complete: false,
    targets: [],
    affected: [],
    persistence: null,
    observations: [],
    artifacts: [],
    failure: { code, scene_changed: false, recovery: 'rejected_before_write' },
  }
}

function pureHandler(
  op: string,
  callScope: AsyncLocalStorage<PureCallState>,
  getReadiness: () => PureComputeReadiness,
  options: PureTransportOptions,
): OperatorHandler {
  return async (input) => {
    const state = callScope.getStore()
    if (!state || !state.caller) return failureDomain('caller_identity_required')
    const readiness = getReadiness()
    if (!readiness.ready || state.signal?.aborted) return failureDomain('unsupported')
    const compute = options.compute ?? runPureCompute
    const workerInput = { ...input }
    if (state.numericDraftClass !== undefined) {
      if (op !== 'modeling_shape_draft' || input.object_class !== String(state.numericDraftClass))
        return failureDomain('invalid_params')
      workerInput.object_class = state.numericDraftClass
    }
    if (Buffer.byteLength(JSON.stringify({ op, input: workerInput }), 'utf8') > WORKER_INPUT_BYTES)
      return failureDomain('invalid_params')
    const outcome = await compute({
      op,
      input: workerInput,
      readiness,
      ...(state.signal ? { signal: state.signal } : {}),
    })
    return outcome.ok ? (outcome.domain as OperatorDomainResult) : failureDomain(outcome.code)
  }
}

function buildPureBinding(
  workflow: WorkflowSelectors,
  select: PureActionSelector,
  options: PureTransportOptions,
): ModelingOpBinding | undefined {
  if (PURE_OPS.length === 0) return undefined
  const getReadiness = (): PureComputeReadiness =>
    options.readiness ?? resolvePureComputeReadiness()
  if (!getReadiness().ready) return undefined
  const callScope = new AsyncLocalStorage<PureCallState>()
  const registry = createOperatorRegistry()
  const invoker = createOperatorInvoker(registry)
  const registered: string[] = []
  for (const op of PURE_OPS) {
    try {
      registry.register(op, pureHandler(op, callScope, getReadiness, options))
      registered.push(op)
    } catch {
      /* missing generated schema: fail closed for this op */
    }
  }
  if (registered.length === 0) return undefined
  const legalOps = (): string[] =>
    select(
      () => [],
      () => (getReadiness().ready ? [...registered] : []),
    )
  const binding: ModelingOpBinding = {
    ops: [...registered],
    async invoke(args, exec) {
      const rawOp = isPlainRecord(args) && typeof args.op === 'string' ? args.op : ''
      return select(
        () => Promise.resolve(rejectedReceipt(rawOp, 'unsupported')),
        () => {
          if (!registered.includes(rawOp)) {
            return Promise.resolve(rejectedReceipt(rawOp, 'unsupported'))
          }
          const envelope = validEnvelope(args, registered)
          if (!envelope) return Promise.resolve(rejectedReceipt(rawOp, 'invalid_params'))
          const resolved = resolveCaller(exec)
          if (!resolved) {
            return Promise.resolve(rejectedReceipt(rawOp, 'caller_identity_required'))
          }
          const context: OperatorContext = {
            caller: resolved.caller,
            session: null,
            scope: null,
            checkpoint: null,
          }
          return callScope.run(
            {
              ...(envelope.numericDraftClass === undefined
                ? {}
                : { numericDraftClass: envelope.numericDraftClass }),
              caller: resolved.caller,
              ...(resolved.signal ? { signal: resolved.signal } : {}),
            },
            () => invoker.invoke(rawOp, envelope.input, context),
          )
        },
      )
    },
    render(value) {
      return renderPureReceipt(value, legalOps())
    },
  }
  const surface: KernelModelingSurface = {
    legalOps,
    inputEncodings: SHAPE_INPUTS,
    parameters: (hostOps: readonly string[] = []) =>
      buildKernelModelingOpParameters(hostOps, surface),
    outputSchema: (hostOps: readonly string[] = []) =>
      buildKernelModelingOpOutputSchema(hostOps, surface),
  }
  binding.kernel = surface
  return binding
}

/** Explicit workflow.pureActions gate; missing property, closed slice or missing worker => undefined. */
export function createPureBinding(
  workflow: WorkflowSelectors,
  options: PureTransportOptions = {},
): ModelingOpBinding | undefined {
  const select = pureSelector(workflow)
  if (!select) return undefined
  return select(
    () => undefined,
    () => buildPureBinding(workflow, select, options),
  )
}
