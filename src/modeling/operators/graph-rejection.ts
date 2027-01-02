/** Only a guarded, unchanged GN validation failure may publish a current observation. */
import { AsyncLocalStorage } from 'node:async_hooks'
import { isDeepStrictEqual } from 'node:util'
import { snapshotModelingInput } from './invoker-snapshot.js'
import { isPlainRecord } from './registry.js'
import type { OperatorTrustedContext } from './receipt-recovery.js'
import type {
  OperatorArtifact,
  OperatorDomainResult,
  OperatorObservation,
  OperatorReceipt,
  OperatorResourceRef,
  OperatorTargetRef,
} from './types.js'

type Fields = Readonly<Record<string, unknown>>
interface Binding {
  op: string
  input: Fields
  sessionId: string | null
}
interface Evidence {
  targets: OperatorTargetRef[]
  affected: OperatorTargetRef[]
  observations: OperatorObservation[]
  artifacts: OperatorArtifact[]
}

// The general invoker extracts the primary target only. Keep the secondary tree,
// port and value local to this invocation, never on the model-facing input.
const active = new AsyncLocalStorage<Binding>()
const eligible = new Set([
  'modeling_gn_default',
  'modeling_gn_value',
  'modeling_gn_expose',
  'modeling_gn_connect',
])
const inputName = /^[\p{L}\p{N}_ .()-]{1,80}$/u
const unsafeName = /secret|token|passwd|password|api[_-]?key|bearer|sk-/i
const port = /^(?:n[1-9]\d*|group_output):input:[\p{L}\p{N}_ .()-]{1,80}$/u
const identifier =
  /^(?:Socket_(?:0|[1-9]\d*)(?:#[1-9]\d*)?|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/

export function withGraphRequest(
  op: string,
  input: Record<string, unknown>,
  sessionId: string | null,
  invoke: (args: Fields) => Promise<OperatorReceipt>,
): Promise<OperatorReceipt> {
  if (!eligible.has(op)) return invoke(input)
  const snapshot = snapshotModelingInput(input)
  if (!snapshot) return active.exit(() => invoke(input))
  return active.run({ op, input: snapshot, sessionId }, () => invoke(snapshot))
}

function numeric(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Math.abs(value) <= Number.MAX_SAFE_INTEGER
  )
}

function safeHint(op: string, code: string, raw: unknown): Fields | null {
  if (!isPlainRecord(raw) || raw.code !== code || typeof raw.input !== 'string') return null
  if (!inputName.test(raw.input) || unsafeName.test(raw.input) || !numeric(raw.value)) return null
  const result: Record<string, unknown> = { code, input: raw.input, value: raw.value }
  if (op === 'modeling_gn_value') {
    if (typeof raw.identifier !== 'string' || !identifier.test(raw.identifier)) return null
    result.identifier = raw.identifier
  } else if (op === 'modeling_gn_default' || op === 'modeling_gn_connect') {
    if (typeof raw.handle !== 'string' || !port.test(raw.handle) || unsafeName.test(raw.handle))
      return null
    result.handle = raw.handle
    if (op === 'modeling_gn_connect') {
      if (typeof raw.source !== 'string' || !/^group_input:output:Socket_\d+$/.test(raw.source))
        return null
      result.source = raw.source
    }
  } else if (op !== 'modeling_gn_expose' || raw.input !== 'default_value') return null
  if (
    op === 'modeling_gn_default' &&
    code === 'input_is_linked' &&
    raw.expected === 'unlinked_input'
  ) {
    return { ...result, expected: 'unlinked_input' }
  }
  if (op === 'modeling_gn_connect') {
    if (code !== 'invalid_params') return null
    if (raw.expected === 'integer' && !Number.isInteger(raw.value))
      return { ...result, expected: 'integer' }
  } else if (code !== 'out_of_range') return null
  if (!isPlainRecord(raw.domain)) return null
  const { minimum, maximum } = raw.domain
  if (minimum !== undefined && !numeric(minimum)) return null
  if (maximum !== undefined && !numeric(maximum)) return null
  if (numeric(minimum) && numeric(maximum) && minimum > maximum) return null
  if (!(numeric(minimum) && raw.value < minimum) && !(numeric(maximum) && raw.value > maximum))
    return null
  const domain = {
    ...(numeric(minimum) ? { minimum } : {}),
    ...(numeric(maximum) ? { maximum } : {}),
  }
  return { ...result, domain }
}

function matchesRequest(op: string, input: Fields, hint: Fields): boolean {
  if (op === 'modeling_gn_connect')
    return hint.source === input.source && hint.handle === input.destination
  if (op === 'modeling_gn_expose') return hint.value === input.default_value
  if (hint.value !== input.value) return false
  if (op === 'modeling_gn_value') return hint.identifier === input.identifier
  if (typeof input.node !== 'string' || typeof input.socket !== 'string') return false
  const prefix = `${input.node}:input:`
  return hint.handle === (input.socket.startsWith(prefix) ? input.socket : prefix + input.socket)
}

function currentEvidence(input: Fields, arrays: Evidence, modifier: OperatorResourceRef): boolean {
  const { targets, observations, artifacts, affected } = arrays
  if (
    affected.length ||
    observations.length !== 1 ||
    artifacts.length !== 1 ||
    modifier.kind !== 'modifier'
  )
    return false
  const expected = input.tree ? [input.target, input.tree] : [input.target]
  if (!isDeepStrictEqual(targets, expected)) return false
  const tree = targets.at(-1)
  if (!tree || !('kind' in tree) || tree.kind !== 'node_tree') return false
  const observation = observations[0]
  const owner = observation.target
  if (owner.kind !== 'object' || (input.tree && !isDeepStrictEqual(owner, input.target)))
    return false
  if (
    observation.view !== 'evaluated' ||
    observation.coverage !== 'complete' ||
    !isDeepStrictEqual(observation.data, {})
  )
    return false
  if (new Set([tree.id, modifier.id, owner.id]).size !== 3) return false
  const vector = observation.revisions
  if (![tree, modifier, owner].every((ref) => vector[ref.id] === ref.revision)) return false
  const artifact = artifacts[0]
  return (
    artifact.kind === 'observation' &&
    artifact.id === `obs-${owner.id}` &&
    artifact.reference === observation.digest
  )
}

export function checkedGraphHint(
  op: string,
  code: string,
  domain: OperatorDomainResult,
  context: OperatorTrustedContext,
  arrays: Evidence | null,
  modifier: OperatorResourceRef | null,
): Fields | null {
  const bound = active.getStore()
  const { caller, scope, session } = context
  if (!bound || bound.op !== op || !caller?.id || !session?.active || !session.authorized)
    return null
  if (
    scope?.kind !== 'exclusive' ||
    scope.id !== session.id ||
    (bound.sessionId && bound.sessionId !== session.id)
  )
    return null
  if (
    domain.ok !== false ||
    domain.committed !== false ||
    domain.complete !== false ||
    domain.persistence !== null ||
    Object.hasOwn(domain, 'compensation')
  )
    return null
  if (
    ![domain.targets, domain.affected, domain.observations, domain.artifacts].every(
      (a) => Array.isArray(a) && a.length === 0,
    )
  )
    return null
  if (
    !isPlainRecord(domain.gn) ||
    !arrays ||
    !modifier ||
    !currentEvidence(bound.input, arrays, modifier)
  )
    return null
  const hint = safeHint(op, code, domain.gn.error)
  return hint && matchesRequest(op, bound.input, hint) ? hint : null
}

export function projectGraphRejection(value: Fields): Fields | null {
  if (value.ok !== false || typeof value.op !== 'string' || !isPlainRecord(value.failure))
    return null
  const { code, scene_changed, recovery } = value.failure
  if (typeof code !== 'string' || scene_changed !== false || recovery !== 'rejected_before_write')
    return null
  if (
    !isPlainRecord(value.domain) ||
    value.domain.ok !== false ||
    value.domain.committed !== false ||
    value.domain.complete !== false ||
    !isPlainRecord(value.domain.gn)
  )
    return null
  if (
    !isDeepStrictEqual(value.domain.failure, value.failure) ||
    !Array.isArray(value.targets) ||
    !value.targets.length
  )
    return null
  if (
    !Array.isArray(value.affected) ||
    value.affected.length ||
    !Array.isArray(value.observations) ||
    value.observations.length !== 1
  )
    return null
  const observed = value.observations[0]
  if (
    !isPlainRecord(observed) ||
    observed.coverage !== 'complete' ||
    observed.view !== 'evaluated' ||
    !isPlainRecord(observed.revisions)
  )
    return null
  if (
    !Array.isArray(value.artifacts) ||
    value.artifacts.length !== 1 ||
    value.artifacts[0]?.reference !== observed.digest
  )
    return null
  for (const target of [...value.targets, observed.target]) {
    if (
      !isPlainRecord(target) ||
      typeof target.id !== 'string' ||
      observed.revisions[target.id] !== target.revision
    )
      return null
  }
  const error = safeHint(value.op, code, value.domain.gn.error)
  return error ? { error } : null
}
