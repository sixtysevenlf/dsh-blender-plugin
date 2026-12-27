/**
 * 建模算子适配器：把已启用的 H host-local 注册表与受信调用接到 blender_op 的
 * ModelingOpBinding；开关在注册时与每次调用时各判一次，动态关闭拒绝且不回放。
 * 回执直接保留结构化 OperatorReceipt（含原始 domain）；渲染只投影已知安全字段。
 */
import { legalModelingOps } from '../../contracts/modeling-op.js'
import type { ModelingOpBinding } from '../../tools/op/index.js'
import { rejectedReceipt } from './receipt.js'
import { isPlainRecord } from './registry.js'
import type { OperatorSelectors } from '../rollout.js'
import type { OperatorReceipt, OperatorRegistry } from './types.js'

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
  return {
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
  }
}

function renderReceipt(value: unknown): unknown {
  return [{ type: 'text', text: JSON.stringify(projectReceipt(value)) }]
}

function buildBinding(
  ops: string[],
  selectors: OperatorSelectors,
  invoke: OperatorAdapterInvoke,
): ModelingOpBinding {
  return {
    ops: [...ops],
    async invoke(args, exec) {
      const rawOp = isPlainRecord(args) && typeof args.op === 'string' ? args.op : ''
      return selectors.operators(
        () => Promise.resolve(rejectedReceipt(rawOp, 'unsupported')),
        () => {
          const envelope = validEnvelope(args, ops)
          if (!envelope) return Promise.resolve(rejectedReceipt(rawOp, 'invalid_params'))
          return invoke(envelope.op, envelope.modeling, exec)
        },
      )
    },
    render(value) {
      return renderReceipt(value)
    },
  }
}

export function createOperatorAdapter(
  selectors: OperatorSelectors,
  registry: OperatorRegistry,
  invoke: OperatorAdapterInvoke,
): ModelingOpBinding | undefined {
  return selectors.operators(
    () => undefined,
    () => {
      const ops = discoverHostOps(registry)
      if (ops.length === 0) return undefined
      return buildBinding(ops, selectors, invoke)
    },
  )
}
