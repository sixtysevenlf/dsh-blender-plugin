/**
 * 1.6 trusted modeling route helpers: closed envelope validation, fixed module
 * JSON invocation and strict result parsing. No dynamic Python is assembled.
 */
import { failure } from '#shared/protocol/failure.js'
import type { FailureCode } from '#shared/protocol/failure.js'
import { MODELING_ACTION_DESCRIPTORS } from '#shared/protocol/tool-surface.generated.js'

export const MODELING_PROTOCOL_VERSION = 1
export const MODELING_RESULT_MARKER = 'MODELING_RESULT '
export const MODELING_TIMEOUT_MS = 120000

type ModelingEffect = 'read' | 'write'
type RouteKind = 'plan' | 'act'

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

/** Validate the closed read (/plan) or write (/act) modeling envelope. */
export function validateModelingRequest(
  payload: Record<string, unknown>,
  route: RouteKind,
): ModelingValidation {
  const keys = route === 'plan' ? READ_KEYS : WRITE_KEYS
  if (!exactKeys(payload, keys)) {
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

/** Build the fixed protected Python call; op/input travel only as JSON data. */
export function modelingInstruction(request: ModelingRequest): string {
  const literal = JSON.stringify(JSON.stringify({ op: request.op, input: request.input }))
  return [
    'import json as _dsh_modeling_json',
    'from dsh_blender_runtime.modeling.actions import dispatch as _dsh_modeling_dispatch',
    '_dsh_modeling_payload = _dsh_modeling_json.loads(' + literal + ')',
    '_dsh_modeling_result = _dsh_modeling_dispatch.execute(_dsh_modeling_payload["op"], _dsh_modeling_payload["input"])',
    'print("MODELING_RESULT " + _dsh_modeling_json.dumps({"op": _dsh_modeling_payload["op"], "result": _dsh_modeling_result}, ensure_ascii=False))',
  ].join('\n')
}

function errorText(value: unknown): string {
  if (typeof value === 'string' && value) return value.slice(0, 300)
  if (isRecord(value)) {
    const message = value.message ?? value.error
    if (typeof message === 'string' && message) return message.slice(0, 300)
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
