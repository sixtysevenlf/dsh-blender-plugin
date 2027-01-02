/**
 * 1.6 trusted modeling route helpers: closed envelope validation, fixed module
 * JSON invocation and strict result parsing. No dynamic Python is assembled.
 */
import { failure } from '#shared/protocol/failure.js'
import type { FailureCode } from '#shared/protocol/failure.js'
import { MODELING_ACTION_DESCRIPTORS } from '#shared/protocol/tool-surface.generated.js'
import {
  hasRecipeField,
  isLockedRecipe,
  recipeInstruction,
  validateRecipeRequest,
} from './recipe.js'

export const MODELING_PROTOCOL_VERSION = 1
export const MODELING_RESULT_MARKER = 'MODELING_RESULT '
export const MODELING_TIMEOUT_MS = 120000

export type ModelingEffect = 'read' | 'write'
type RouteKind = 'plan' | 'act'

export interface ModelingBoundContext {
  readonly caller: { readonly id: string; readonly role: 'main' | 'sub' }
  readonly session: { readonly id: string; readonly active: true; readonly authorized: true }
  readonly scope?: { readonly id: string; readonly kind: 'exclusive' }
}

export interface ModelingContextInput {
  callerId: unknown
  role: unknown
  sessionId: unknown
  effect: ModelingEffect
}

const REGISTERED_P = new Map<string, ModelingEffect>()
for (const descriptor of MODELING_ACTION_DESCRIPTORS) {
  if (descriptor.owner !== 'P' || descriptor.tier !== 'blender-session') continue
  if (descriptor.effect !== 'read' && descriptor.effect !== 'write') continue
  REGISTERED_P.set(descriptor.op, descriptor.effect)
}

export interface ModelingRequest {
  op: string
  input: Record<string, unknown>
  sessionId: string
  instanceId: string
  readonly recipe?: true
}

export type ModelingValidation =
  | { ok: true; request: ModelingRequest }
  | { ok: false; code: FailureCode; message: string; op?: string }

export type ModelingActOutcome =
  | { ok: true; op: string; result: Record<string, unknown> }
  | { ok: false; failure: Record<string, unknown> }

const OWN = Object.prototype.hasOwnProperty
const MODELING_KEYS = ['version', 'op', 'input'] as const
const READ_KEYS = ['modeling', 'sessionId', 'instanceId'] as const
const WRITE_KEYS = ['modeling', 'sessionId', 'instanceId', 'py', 'write_scope'] as const
const RESULT_KEYS = ['op', 'result'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value)
  return actual.length === keys.length && keys.every((key) => OWN.call(value, key))
}

function validIdentifier(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return false
  if (value.trim() !== value) return false
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return false
  }
  return true
}

export function hasModelingField(payload: Record<string, unknown>): boolean {
  return OWN.call(payload, 'modeling')
}

/** Build the closed Python call context from verified Gateway facts only. */
export function modelingBoundContext(input: ModelingContextInput): ModelingBoundContext | null {
  const callerId = input.callerId
  const sessionId = input.sessionId
  const role = input.role
  if (typeof callerId !== 'string' || !validIdentifier(callerId)) return null
  if (typeof sessionId !== 'string' || !validIdentifier(sessionId)) return null
  if (role !== 'main' && role !== 'sub') return null
  if (input.effect !== 'read' && input.effect !== 'write') return null
  const base = {
    caller: Object.freeze({ id: callerId, role }),
    session: Object.freeze({ id: sessionId, active: true as const, authorized: true as const }),
  }
  if (input.effect === 'write') {
    return Object.freeze({
      ...base,
      scope: Object.freeze({ id: sessionId, kind: 'exclusive' as const }),
    })
  }
  return Object.freeze(base)
}

export function modelingCallerRole(input: {
  callerRole?: unknown
  parentAgentId?: unknown
  proofRole?: unknown
  live: boolean
}): 'main' | 'sub' | null {
  if (!input.live) return null
  if (input.proofRole === 'main' && input.callerRole === 'main' && !input.parentAgentId) {
    return 'main'
  }
  if (input.proofRole === 'subagent' && input.callerRole === 'subagent' && input.parentAgentId) {
    return 'sub'
  }
  return null
}

function normalizeBoundContext(value: unknown): ModelingBoundContext | null {
  if (!isRecord(value)) return null
  if (Object.keys(value).some((key) => key !== 'caller' && key !== 'session' && key !== 'scope')) {
    return null
  }
  const caller = value.caller
  const session = value.session
  if (!isRecord(caller) || !exactKeys(caller, ['id', 'role'])) return null
  if (!isRecord(session) || !exactKeys(session, ['id', 'active', 'authorized'])) return null
  if (session.active !== true || session.authorized !== true) return null
  if (typeof caller.id !== 'string' || typeof session.id !== 'string') return null
  if (!OWN.call(value, 'scope')) {
    return modelingBoundContext({
      callerId: caller.id,
      role: caller.role,
      sessionId: session.id,
      effect: 'read',
    })
  }
  const scope = value.scope
  if (!isRecord(scope) || !exactKeys(scope, ['id', 'kind'])) return null
  if (scope.kind !== 'exclusive' || scope.id !== session.id) return null
  return modelingBoundContext({
    callerId: caller.id,
    role: caller.role,
    sessionId: session.id,
    effect: 'write',
  })
}

export type ModelingHolderResult = { ok: true; holder?: string } | { ok: false }

function validHolder(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return false
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return false
  }
  return true
}

/** Extract a Host-injected holder only after the modeling IPC proof verified the body. */
export function readModelingHolder(payload: Record<string, unknown>): ModelingHolderResult {
  if (!OWN.call(payload, 'holder')) return { ok: true }
  const holder = payload.holder
  return validHolder(holder) ? { ok: true, holder } : { ok: false }
}

/** Remove the verified transport holder so the modeling envelope stays closed. */
export function stripModelingHolder(payload: Record<string, unknown>): Record<string, unknown> {
  if (!OWN.call(payload, 'holder')) return payload
  const { holder: _holder, ...rest } = payload
  return rest
}

export function isLegacyModelingOp(op: unknown): boolean {
  return typeof op === 'string' && op.startsWith('modeling_')
}

export function modelingFailure(
  code: FailureCode,
  message: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return failure(code, { ...extra, error: message }, { legacyAliases: true })
}

function recipeModelingRequest(
  payload: Record<string, unknown>,
  route: RouteKind,
): ModelingValidation | null {
  if (!hasRecipeField(payload)) return null
  if (route === 'plan') {
    return { ok: false, code: 'unsupported', message: 'recipe calls require the /act write route' }
  }
  const recipe = validateRecipeRequest(payload)
  if (!recipe.ok) return recipe
  return {
    ok: true,
    request: {
      op: recipe.request.recipe,
      input: recipe.request.input,
      sessionId: recipe.request.sessionId,
      instanceId: recipe.request.instanceId,
      recipe: true,
    },
  }
}

function validEvaluationContext(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !exactKeys(value, ['target', 'user_id', 'attempts']) ||
    (value.target !== 'web' && value.target !== 'desktop') ||
    !Array.isArray(value.attempts)
  )
    return false
  if (!value.attempts.length) return value.user_id === null
  return (
    validIdentifier(value.user_id) &&
    value.attempts.every((row) => {
      if (
        !isRecord(row) ||
        !exactKeys(row, ['request', 'reference', 'sidecar']) ||
        !isRecord(row.request) ||
        !isRecord(row.reference) ||
        !isRecord(row.sidecar)
      )
        return false
      const sidecar = row.sidecar
      if (
        !exactKeys(sidecar, [
          'version',
          'grant',
          'public_keys',
          'decision_id',
          'request_sha256',
          'kid',
        ]) ||
        !isRecord(sidecar.public_keys)
      )
        return false
      return Object.values(sidecar.public_keys).every(
        (key) => isRecord(key) && exactKeys(key, ['kty', 'n', 'e']),
      )
    })
  )
}

/** Validate the closed read (/plan) or write (/act) modeling envelope. */
export function validateModelingRequest(
  payload: Record<string, unknown>,
  route: RouteKind,
): ModelingValidation {
  const recipe = recipeModelingRequest(payload, route)
  if (recipe) return recipe
  const hasDecision = OWN.call(payload, 'decision_context')
  const keys =
    route === 'plan' ? (hasDecision ? [...READ_KEYS, 'decision_context'] : READ_KEYS) : WRITE_KEYS
  if (
    !exactKeys(payload, keys) ||
    (hasDecision &&
      (!isRecord(payload.modeling) ||
        payload.modeling.op !== 'modeling_evaluate' ||
        !validEvaluationContext(payload.decision_context)))
  ) {
    return {
      ok: false,
      code: 'invalid_params',
      message: 'modeling request must use the closed envelope',
    }
  }
  if (route === 'act' && (payload.py !== true || payload.write_scope !== 'exclusive')) {
    return {
      ok: false,
      code: 'invalid_params',
      message: 'modeling write requires py:true and write_scope:exclusive',
    }
  }
  const modeling = payload.modeling
  if (!isRecord(modeling) || !exactKeys(modeling, MODELING_KEYS)) {
    return { ok: false, code: 'invalid_params', message: 'modeling must be a closed object' }
  }
  if (modeling.version !== MODELING_PROTOCOL_VERSION) {
    return { ok: false, code: 'invalid_params', message: 'modeling.version must be 1' }
  }
  const op = modeling.op
  if (typeof op !== 'string' || op.length === 0) {
    return { ok: false, code: 'invalid_params', message: 'modeling.op is required' }
  }
  if (!isRecord(modeling.input)) {
    return { ok: false, code: 'invalid_params', message: 'modeling.input must be an object', op }
  }
  if (!validIdentifier(payload.sessionId) || !validIdentifier(payload.instanceId)) {
    return {
      ok: false,
      code: 'invalid_params',
      message: 'sessionId and instanceId are required',
      op,
    }
  }
  const effect = REGISTERED_P.get(op)
  if (!effect) {
    return {
      ok: false,
      code: 'unsupported',
      message: 'modeling op is not a registered P action',
      op,
    }
  }
  const expected: ModelingEffect = route === 'plan' ? 'read' : 'write'
  if (effect !== expected) {
    return {
      ok: false,
      code: 'unsupported',
      message: 'modeling op does not match the ' + route + ' route effect',
      op,
    }
  }
  return {
    ok: true,
    request: {
      op,
      input: modeling.input,
      sessionId: payload.sessionId,
      instanceId: payload.instanceId,
    },
  }
}

/** Build the fixed protected Python call; op/input and context travel as separate JSON data. */
export function modelingInstruction(
  request: ModelingRequest,
  context: ModelingBoundContext,
  evaluation?: unknown,
): string {
  const bound = normalizeBoundContext(context)
  if (!bound) throw new Error('modeling instruction requires a verified bound context')
  if (
    evaluation !== undefined &&
    (request.op !== 'modeling_evaluate' ||
      bound.caller.role !== 'main' ||
      bound.scope ||
      !validEvaluationContext(evaluation))
  )
    throw new Error('invalid protected evaluation context')
  if (request.recipe === true) {
    if (!isLockedRecipe(request.op) || !bound.scope) {
      throw new Error('recipe instruction requires a locked recipe and exclusive write scope')
    }
    return recipeInstruction(
      {
        recipe: request.op,
        input: request.input,
        sessionId: request.sessionId,
        instanceId: request.instanceId,
      },
      {
        caller: bound.caller,
        session: bound.session,
        scope: bound.scope,
      },
    )
  }
  const literal = JSON.stringify(JSON.stringify({ op: request.op, input: request.input }))
  const contextLiteral = JSON.stringify(JSON.stringify(bound))
  return [
    'import json as _dsh_modeling_json',
    'from dsh_blender_runtime.modeling.actions import dispatch as _dsh_modeling_dispatch',
    '_dsh_modeling_payload = _dsh_modeling_json.loads(' + literal + ')',
    '_dsh_modeling_context = _dsh_modeling_json.loads(' + contextLiteral + ')',
    evaluation === undefined
      ? 'with _dsh_modeling_dispatch.bound_call(_dsh_modeling_context):'
      : 'with _dsh_modeling_dispatch.bound_call(_dsh_modeling_context, evaluation=_dsh_modeling_json.loads(' +
        JSON.stringify(JSON.stringify(evaluation)) +
        ')):',
    '    _dsh_modeling_result = _dsh_modeling_dispatch.execute(_dsh_modeling_payload["op"], _dsh_modeling_payload["input"])',
    'print("MODELING_RESULT " + _dsh_modeling_json.dumps({"op": _dsh_modeling_payload["op"], "result": _dsh_modeling_result}, ensure_ascii=False))',
  ].join('\n')
}

const MODELING_SECRET_PATTERN =
  /\b(?:sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,}|(?:api[_-]?key|token|password|secret)\s*[:=]\s*\S+)/gi
const MODELING_PATH_PATTERN = /(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s"'`，。；：、]+/g

/** Keep backend errors to a safe code plus a short redacted description. */
export function safeModelingError(value: unknown): string {
  const raw =
    typeof value === 'string'
      ? value
      : isRecord(value) && typeof value.message === 'string'
        ? value.message
        : 'modeling execution failed'
  const cleaned = raw
    .replace(MODELING_SECRET_PATTERN, '[redacted]')
    .replace(MODELING_PATH_PATTERN, '[path]')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
  return cleaned ? cleaned.slice(0, 200) : 'modeling execution failed'
}

function errorText(value: unknown): string {
  if (typeof value === 'string' && value) return safeModelingError(value)
  if (isRecord(value)) {
    const message = value.message ?? value.error
    if (typeof message === 'string' && message) return safeModelingError(message)
  }
  return 'modeling execution failed'
}

/** Parse the engine act reply into the unified success shape or explicit failure. */
export function modelingActOutcome(out: unknown, op: string): ModelingActOutcome {
  if (!isRecord(out) || out.ok !== true || out.marker_missing === true) {
    return {
      ok: false,
      failure: modelingFailure(
        'backend_error',
        isRecord(out) ? errorText(out.error) : 'modeling execution failed',
        { op },
      ),
    }
  }
  const stdout = typeof out.stdout === 'string' ? out.stdout : ''
  const matches = stdout.split(/\r?\n/).filter((line) => line.startsWith(MODELING_RESULT_MARKER))
  if (matches.length !== 1) {
    return {
      ok: false,
      failure: modelingFailure('backend_error', 'modeling result marker missing or ambiguous', {
        op,
      }),
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(matches[0].slice(MODELING_RESULT_MARKER.length))
  } catch {
    return {
      ok: false,
      failure: modelingFailure('backend_error', 'modeling result is not valid JSON', { op }),
    }
  }
  if (
    !isRecord(parsed) ||
    !exactKeys(parsed, RESULT_KEYS) ||
    parsed.op !== op ||
    !isRecord(parsed.result)
  ) {
    return {
      ok: false,
      failure: modelingFailure('backend_error', 'modeling result envelope is invalid', { op }),
    }
  }
  return { ok: true, op, result: parsed.result }
}
