/**
 * 建模算子适配器：把已启用的 H host-local 注册表与受信调用接到 blender_op 的
 * ModelingOpBinding；开关在注册时与每次调用时各判一次，动态关闭拒绝且不回放。
 * 回执直接保留结构化 OperatorReceipt（含原始 domain）；渲染只投影已知安全字段。
 */
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  buildKernelModelingOpOutputSchema,
  buildKernelModelingOpParameters,
  createKernelModelingSurface,
  legalModelingOps,
  type KernelModelingSurface,
  type KernelRuntimeFacts,
} from '../../contracts/modeling-op.js'
import type { ModelingOpBinding } from '../../tools/op/index.js'
import { rejectedReceipt } from './receipt.js'
import {
  actionDescriptor,
  fullSchema,
  isCreationOp,
  isPlainRecord,
  policyFor,
  resolveRegistered,
  sdkSchema,
} from './registry.js'
import type { OperatorSelectors, WorkflowSelectors } from '../rollout.js'
import { projectGnData } from './graph-projection.js'
import { withGraphRequest } from './graph-rejection.js'
import { projectMigrationData } from './migration-projection.js'
import * as batches from './object-batch.js'
import { recoverBatchRepair } from './batch-recovery.js'
import { filterGatedKernelOps } from './migration-readiness.js'
import type { OperatorContext, OperatorReceipt, OperatorRegistry } from './types.js'

export type OperatorAdapterInvoke = (
  op: string,
  input: unknown,
  exec: unknown,
) => Promise<OperatorReceipt>

const ALLOWED_KEYS = new Set(['action', 'op', 'modeling'])
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const MAX_ITEMS = 32
const MAX_REVISIONS = 32
const MAX_TEXT = 200

interface Envelope {
  op: string
  modeling: Record<string, unknown>
}

function discoverHostOps(registry: OperatorRegistry): string[] {
  const discovered = registry.discover({ owner: 'H', tier: 'host-local' }).map((entry) => entry.op)
  return legalModelingOps(discovered)
}

function validEnvelope(args: Record<string, unknown>, ops: readonly string[]): Envelope | null {
  if (!isPlainRecord(args)) return null
  const op = args.op
  if (typeof op !== 'string' || !ops.includes(op)) return null
  for (const key of Object.keys(args)) {
    if (!ALLOWED_KEYS.has(key)) return null
  }
  if (Object.hasOwn(args, 'action') && args.action !== 'plan') return null
  if (!Object.hasOwn(args, 'modeling')) return null
  const modeling = args.modeling
  if (!isPlainRecord(modeling)) return null
  if (Object.hasOwn(modeling, 'op')) return null
  return { op, modeling }
}

function safeString(value: unknown, max = MAX_TEXT): string | null {
  return typeof value === 'string' ? value.slice(0, max) : null
}

function safeCount(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function projectPersistence(value: unknown): 'keep_live' | 'bake' | null {
  return value === 'keep_live' || value === 'bake' ? value : null
}

function projectRef(value: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(value)) return null
  if (typeof value.task_id === 'string' && typeof value.acceptance_version === 'number') {
    return {
      task_id: value.task_id.slice(0, MAX_TEXT),
      acceptance_version: Number.isSafeInteger(value.acceptance_version)
        ? value.acceptance_version
        : 0,
    }
  }
  if (typeof value.id === 'string' && typeof value.kind === 'string') {
    return {
      id: value.id.slice(0, MAX_TEXT),
      kind: value.kind.slice(0, 80),
      revision: safeCount(value.revision),
      generation: safeCount(value.generation),
    }
  }
  return null
}

function projectRefs(value: unknown): unknown[] {
  if (!Array.isArray(value)) return []
  const out: unknown[] = []
  for (const entry of value.slice(0, MAX_ITEMS)) {
    const ref = projectRef(entry)
    if (ref) out.push(ref)
  }
  return out
}

function projectRevisions(value: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (!isPlainRecord(value)) return out
  let count = 0
  for (const [key, revision] of Object.entries(value)) {
    if (count >= MAX_REVISIONS) break
    if (!UUID_PATTERN.test(key)) continue
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) continue
    out[key] = revision
    count += 1
  }
  return out
}

function projectFailure(value: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(value)) return null
  const recovery =
    value.recovery === 'compensated' ||
    value.recovery === 'needs_recovery' ||
    value.recovery === 'rejected_before_write'
      ? value.recovery
      : 'needs_recovery'
  return {
    code: safeString(value.code, 80) ?? 'unknown',
    scene_changed:
      value.scene_changed === true || value.scene_changed === 'unknown'
        ? value.scene_changed
        : false,
    recovery,
  }
}

function projectSummary(value: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(value)) return null
  return {
    ok: value.ok === true,
    op: safeString(value.op, 80) ?? '',
    persistence: projectPersistence(value.persistence),
    targets: safeCount(value.targets),
    affected: safeCount(value.affected),
    observations: safeCount(value.observations),
    artifacts: safeCount(value.artifacts),
    failure: projectFailure(value.failure),
  }
}

function projectObservation(value: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(value)) return null
  return {
    target: projectRef(value.target),
    view: value.view === 'base' || value.view === 'evaluated' ? value.view : null,
    digest: safeString(value.digest, 128),
    coverage:
      value.coverage === 'complete' ||
      value.coverage === 'partial' ||
      value.coverage === 'unavailable'
        ? value.coverage
        : null,
    revisions: projectRevisions(value.revisions),
  }
}

function projectObservationList(value: unknown): unknown[] {
  if (!Array.isArray(value)) return []
  const out: unknown[] = []
  for (const entry of value.slice(0, MAX_ITEMS)) {
    const observation = projectObservation(entry)
    if (observation) out.push(observation)
  }
  return out
}

function projectArtifact(value: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(value)) return null
  const id = safeString(value.id)
  const kind = safeString(value.kind, 80)
  const reference = safeString(value.reference)
  if (id === null || kind === null || reference === null) return null
  return { id, kind, reference }
}

function projectArtifactList(value: unknown): unknown[] {
  if (!Array.isArray(value)) return []
  const out: unknown[] = []
  for (const entry of value.slice(0, MAX_ITEMS)) {
    const artifact = projectArtifact(entry)
    if (artifact) out.push(artifact)
  }
  return out
}

function projectReceipt(value: unknown): Record<string, unknown> {
  if (!isPlainRecord(value)) {
    return {
      version: null,
      ok: false,
      op: '',
      persistence: null,
      failure: null,
      summary: null,
      targets: [],
      affected: [],
      observations: [],
      artifacts: [],
    }
  }
  const gn = projectGnData(value)
  const batch = batches.batchProjection(value)
  const decimation = batches.decimationProjection(value)
  return {
    ...(batch ? { batch } : {}),
    ...(decimation ? { decimation } : {}),
    version: value.version === 1 ? 1 : null,
    ok: value.ok === true,
    op: safeString(value.op, 80) ?? '',
    persistence: projectPersistence(value.persistence),
    failure: projectFailure(value.failure),
    summary: projectSummary(value.summary),
    targets: projectRefs(value.targets),
    affected: projectRefs(value.affected),
    observations: projectObservationList(value.observations),
    artifacts: projectArtifactList(value.artifacts),
    ...(gn ? { gn } : {}),
  }
}

function renderReceipt(value: unknown): unknown {
  const migration = projectMigrationData(value)
  return [
    {
      type: 'text',
      text: JSON.stringify({ ...projectReceipt(value), ...(migration ? { migration } : {}) }),
    },
  ]
}

export interface KernelContextRequest {
  readonly op: string
  readonly sessionId: string | null
  readonly exec: unknown
  readonly modeling: Readonly<Record<string, unknown>>
}

export type KernelOperatorContextProvider = (
  request: KernelContextRequest,
) => OperatorContext | null | Promise<OperatorContext | null>

export type KernelOperatorInvoke = (
  op: string,
  input: unknown,
  context: OperatorContext,
) => Promise<OperatorReceipt>

export interface KernelOperatorAdapterOptions {
  readonly workflow: WorkflowSelectors
  readonly evidence: readonly unknown[] | (() => readonly unknown[] | undefined)
  readonly context: KernelOperatorContextProvider
  readonly invoke: KernelOperatorInvoke
}

const KERNEL_ALLOWED_KEYS = new Set(['action', 'op', 'modeling', 'session_id'])
const KERNEL_SESSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const KERNEL_FORBIDDEN_KEYS = new Set(
  (
    'agentId agent_id role caller identity scope authorization authorized permissions permission ' +
    'version receipt_version write_scope trusted_context trustedContext decision_grant decisionGrant ' +
    'grant grant_token grantToken human_decision humanDecision decision decision_id request_sha256 ' +
    'public_key publicKey public_keys publicKeys verification_key verificationKey verification_keys ' +
    'verificationKeys alg kid typ iss aud sidecar decision_sidecar decisionSidecar user_accepted ' +
    'userAccepted dry_run args session'
  ).split(' '),
)

interface KernelEnvelope {
  op: string
  modeling: Record<string, unknown>
  sessionId: string | null
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/** 运行时真实 handler 注册与生成 v1 声明对照；任何漂移失败关闭。 */
export function registryKernelFacts(registry: OperatorRegistry): KernelRuntimeFacts {
  return {
    registered(op) {
      const entry = resolveRegistered(registry, op)
      const descriptor = actionDescriptor(op)
      const described = registry.describe(op)
      const sdk = sdkSchema(op)
      const full = fullSchema(op)
      const policy = policyFor(op)
      if (!entry || !descriptor || !described || !sdk || !full || !policy) return undefined
      if (typeof entry.handler !== 'function') return undefined
      const policyOk =
        described.owner === descriptor.owner &&
        described.tier === descriptor.tier &&
        described.effect === descriptor.effect &&
        sameStrings(described.roles, descriptor.roles)
      if (!policyOk) return undefined
      const v1Ok =
        isDeepStrictEqual(described.input.sdk, sdk) &&
        isDeepStrictEqual(described.input.validation, full) &&
        isDeepStrictEqual(described.policy, policy)
      if (!v1Ok) return undefined
      return {
        owner: described.owner,
        tier: described.tier,
        effect: described.effect,
        roles: [...described.roles],
        schemaVersion: 1,
      }
    },
  }
}

function hasForbiddenKernelKey(value: unknown, depth = 0): boolean {
  if (depth > 32 || !isPlainRecord(value)) return false
  for (const key of Object.keys(value)) {
    if (KERNEL_FORBIDDEN_KEYS.has(key)) return true
    const child = value[key]
    if (Array.isArray(child)) {
      if (child.some((entry) => hasForbiddenKernelKey(entry, depth + 1))) return true
    } else if (hasForbiddenKernelKey(child, depth + 1)) return true
  }
  return false
}

function validKernelEnvelope(
  args: Record<string, unknown>,
  ops: readonly string[],
): KernelEnvelope | null {
  if (!isPlainRecord(args)) return null
  const op = args.op
  if (typeof op !== 'string' || !ops.includes(op)) return null
  for (const key of Object.keys(args)) if (!KERNEL_ALLOWED_KEYS.has(key)) return null
  if (Object.hasOwn(args, 'action') && args.action !== 'plan') return null
  if (!Object.hasOwn(args, 'modeling') || !isPlainRecord(args.modeling)) return null
  if (Object.hasOwn(args.modeling, 'op') || hasForbiddenKernelKey(args.modeling)) return null
  let sessionId: string | null = null
  if (Object.hasOwn(args, 'session_id')) {
    const raw = args.session_id
    if (typeof raw !== 'string' || !KERNEL_SESSION_PATTERN.test(raw)) return null
    sessionId = raw
  }
  return { op, modeling: args.modeling, sessionId }
}

function kernelGate<T>(
  operators: OperatorSelectors,
  workflow: WorkflowSelectors,
  legacy: () => T,
  candidate: () => T,
): T {
  return operators.operators(legacy, () => workflow.kernelActions(legacy, candidate))
}

function gatedSurface(
  selectors: OperatorSelectors,
  workflow: WorkflowSelectors,
  source: KernelModelingSurface,
): KernelModelingSurface {
  const gated: KernelModelingSurface = {
    objectBatch: { ops: batches.OBJECT_BATCH_OPS, limit: batches.OBJECT_BATCH_LIMIT },
    legalOps: () =>
      kernelGate(
        selectors,
        workflow,
        () => [],
        () => filterGatedKernelOps(source.legalOps(), workflow),
      ),
    parameters: (hostOps: readonly string[] = []) =>
      buildKernelModelingOpParameters(hostOps, gated),
    outputSchema: (hostOps: readonly string[] = []) =>
      buildKernelModelingOpOutputSchema(hostOps, gated),
  }
  return gated
}

async function invokeKernel(
  rawOp: string,
  args: Record<string, unknown>,
  exec: unknown,
  kernelOps: readonly string[],
  selectors: OperatorSelectors,
  kernel: KernelOperatorAdapterOptions,
  surface: KernelModelingSurface,
  batchItem = false,
): Promise<OperatorReceipt> {
  return kernelGate(
    selectors,
    kernel.workflow,
    () => Promise.resolve(rejectedReceipt(rawOp, 'unsupported')),
    async () => {
      if (!surface.legalOps().includes(rawOp)) return rejectedReceipt(rawOp, 'unsupported')
      const envelope = validKernelEnvelope(args, kernelOps)
      if (!envelope) return rejectedReceipt(rawOp, 'invalid_params')
      if (batches.acceptsBatch(rawOp) && Object.hasOwn(envelope.modeling, 'targets')) {
        if (!envelope.sessionId) return rejectedReceipt(rawOp, 'session_required')
        const session_id = envelope.sessionId
        return batches.runObjectBatch(rawOp, envelope.modeling, (modeling) => {
          const single = { op: rawOp, session_id, modeling }
          return invokeKernel(rawOp, single, exec, kernelOps, selectors, kernel, surface, true)
        })
      }
      if (isCreationOp(rawOp) && envelope.sessionId === null) {
        return rejectedReceipt(rawOp, 'session_required')
      }
      let context: OperatorContext | null
      try {
        context = await kernel.context({ ...envelope, exec })
      } catch {
        return rejectedReceipt(rawOp, 'caller_identity_required')
      }
      if (!context) return rejectedReceipt(rawOp, 'caller_identity_required')
      const result = await withGraphRequest(rawOp, envelope.modeling, envelope.sessionId, (input) =>
        kernel.invoke(rawOp, input, context),
      )
      if (!batchItem || rawOp !== 'modeling_mesh_repair' || result.ok) return result
      return recoverBatchRepair(result, envelope.modeling.target, context, (target) => {
        const op = 'modeling_observe'
        const modeling = { targets: [target], view: 'base' }
        const read = { op, modeling, session_id: envelope.sessionId }
        return invokeKernel(op, read, exec, kernelOps, selectors, kernel, surface)
      })
    },
  )
}

function buildBinding(
  hostOps: string[],
  kernelOps: string[],
  selectors: OperatorSelectors,
  invoke: OperatorAdapterInvoke,
  kernel?: KernelOperatorAdapterOptions,
  surface?: KernelModelingSurface,
): ModelingOpBinding {
  const binding: ModelingOpBinding = {
    ops: [...hostOps, ...kernelOps],
    async invoke(args, exec) {
      const rawOp = isPlainRecord(args) && typeof args.op === 'string' ? args.op : ''
      if (kernel && surface && kernelOps.includes(rawOp)) {
        return invokeKernel(rawOp, args, exec, kernelOps, selectors, kernel, surface)
      }
      return selectors.operators(
        () => Promise.resolve(rejectedReceipt(rawOp, 'unsupported')),
        () => {
          const envelope = validEnvelope(args, hostOps)
          if (!envelope) return Promise.resolve(rejectedReceipt(rawOp, 'invalid_params'))
          return invoke(envelope.op, envelope.modeling, exec)
        },
      )
    },
    render(value) {
      return renderReceipt(value)
    },
  }
  if (kernel && surface) {
    binding.kernel = {
      ...(surface.objectBatch ? { objectBatch: surface.objectBatch } : {}),
      legalOps: () => surface.legalOps(),
      parameters: (hostOpsArg: readonly string[] = hostOps) =>
        buildKernelModelingOpParameters(hostOpsArg, surface),
      outputSchema: (hostOpsArg: readonly string[] = hostOps) =>
        buildKernelModelingOpOutputSchema(hostOpsArg, surface),
    }
  }
  return binding
}

export function createOperatorAdapter(
  selectors: OperatorSelectors,
  registry: OperatorRegistry,
  invoke: OperatorAdapterInvoke,
  kernel?: KernelOperatorAdapterOptions,
): ModelingOpBinding | undefined {
  return selectors.operators(
    () => undefined,
    () => {
      const hostOps = discoverHostOps(registry)
      let kernelOps: string[] = []
      let surface: KernelModelingSurface | undefined
      if (kernel) {
        const source = createKernelModelingSurface(kernel.evidence, registryKernelFacts(registry))
        surface = gatedSurface(selectors, kernel.workflow, source)
        kernelOps = surface.legalOps()
      }
      const ops = [...hostOps, ...kernelOps]
      if (ops.length === 0) return undefined
      return buildBinding(hostOps, kernelOps, selectors, invoke, kernel, surface)
    },
  )
}

const CREATION_DEPENDENCY_FILES = [
  'actions/create_primitive.py',
  'immediate/primitives.py',
  'immediate/common.py',
  'immediate/mesh_ops.py',
] as const
const PY_BLOCK_SPECS = [
  ['IMPLEMENTED_ACTIONS', '(', ')'],
  ['EXPECTED_EFFECTS', '{', '}'],
] as const
function readPyBlocks(text: string): Map<string, string[]> {
  const lines = text.split(/\r?\n/)
  const blocks = new Map<string, string[]>()
  let triple: string | null = null
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (triple) {
      if (line.includes(triple)) triple = null
      continue
    }
    if (line.trim().startsWith('#')) continue
    for (const mark of ['"""', "'''"]) {
      if ((line.split(mark).length - 1) % 2 === 1) triple = mark
    }
    if (triple) continue
    for (const [name, opener, closer] of PY_BLOCK_SPECS) {
      if (line !== name + ' = ' + opener) continue
      const body: string[] = []
      index += 1
      while (index < lines.length && lines[index].trim() !== closer) {
        body.push(lines[index])
        index += 1
      }
      if (index >= lines.length) return new Map()
      blocks.set(name, body)
    }
  }
  return blocks
}
function parsePyTupleBody(body: readonly string[]): string[] | null {
  const values: string[] = []
  for (const line of body) {
    if (line.trim() === '') continue
    const match = /^[ \t]*"([^"]+)"[ \t]*,?[ \t]*$/.exec(line)
    if (!match) return null
    values.push(match[1])
  }
  return values
}
function parsePyEffectsBody(body: readonly string[]): Record<string, string> | null {
  const out: Record<string, string> = {}
  for (const line of body) {
    if (line.trim() === '') continue
    const match = /^[ \t]*"([^"]+)"[ \t]*:[ \t]*"(read|write)"[ \t]*,?[ \t]*$/.exec(line)
    if (!match || Object.hasOwn(out, match[1])) return null
    out[match[1]] = match[2]
  }
  return out
}
export function primitiveCreationReady(
  dispatchPath: string,
  exists: (file: string) => boolean,
  readText: (file: string) => string,
  op: string,
): boolean {
  if (!isCreationOp(op)) return false
  const domain = path.dirname(path.dirname(dispatchPath))
  if (!CREATION_DEPENDENCY_FILES.every((relative) => exists(path.resolve(domain, relative)))) {
    return false
  }
  let text: string
  try {
    text = readText(dispatchPath)
  } catch {
    return false
  }
  const blocks = readPyBlocks(text)
  const tuple = blocks.has('IMPLEMENTED_ACTIONS')
    ? parsePyTupleBody(blocks.get('IMPLEMENTED_ACTIONS')!)
    : null
  const effects = blocks.has('EXPECTED_EFFECTS')
    ? parsePyEffectsBody(blocks.get('EXPECTED_EFFECTS')!)
    : null
  const descriptor = actionDescriptor(op)
  if (!tuple || !effects || !descriptor) return false
  return tuple.includes(op) && effects[op] === descriptor.effect
}
