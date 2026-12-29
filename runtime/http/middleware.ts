// Request pipeline pieces shared by the generated router: one body read with
// the 4 MiB cap, then a single gate decision.
import type { IncomingMessage } from 'node:http'
import { readBody } from './response.js'
import type { LeaseStore } from './lease-store.js'
import type { SessionRegistry } from '../core/sessions/registry.js'
import { isReadOnlyRouteOp } from '#shared/protocol/op-policy.generated.js'
import { COMMAND_CATALOG } from '../catalog/commands.generated.js'
import { isSessionFreePlanOp, planGateMode } from '#shared/protocol/op-policy.generated.js'
import type { RequestContext } from './context.js'
import type { RouteSpec } from './routes.generated.js'
import {
  hasModelingField,
  isLegacyModelingOp,
  modelingFailure,
  validateModelingRequest,
} from '../core/dispatcher/modeling.js'
import { verifiedModelingCall } from './delegation-channel.js'

export class BodyTooLarge extends Error {}

export async function readRequestBody(req: IncomingMessage): Promise<string> {
  try {
    return await readBody(req, 4 << 20)
  } catch (e) {
    if (e instanceof Error && /too large|limit/i.test(e.message)) throw new BodyTooLarge(e.message)
    throw e
  }
}

export type JsonBodyResult =
  { ok: true; payload: Record<string, unknown> } | { ok: false; error: string }

/** Explicit JSON body parse: empty bodies remain {}, malformed JSON is visible. */
export function parseJsonBody(body: string): JsonBodyResult {
  if (!body || !body.trim()) return { ok: true, payload: {} }
  try {
    const v: unknown = JSON.parse(body)
    return {
      ok: true,
      payload:
        v !== null && typeof v === 'object' && !Array.isArray(v)
          ? (v as Record<string, unknown>)
          : {},
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** @deprecated use parseJsonBody(); kept only for external callers of old helper. */
export function payloadOf(body: string): Record<string, unknown> {
  const parsed = parseJsonBody(body)
  return parsed.ok ? parsed.payload : {}
}

function opOf(payload: Record<string, unknown>): string {
  const raw = payload.op ?? payload.action ?? payload.command
  return raw === undefined || raw === null ? '' : String(raw)
}

/** Route-level gate: read, write, or the op-policy decision for this route. */
type ModelingGateDeps = {
  leases: LeaseStore
  sessions: SessionRegistry
}

function gateModelingRead(
  payload: Record<string, unknown>,
  caller: RequestContext['caller'],
  deps: ModelingGateDeps,
): Record<string, unknown> | null {
  if (!caller) {
    return modelingFailure(
      'caller_identity_required',
      'modeling requires complete Host caller identity',
    )
  }
  const proof = verifiedModelingCall(caller)
  if (!proof) return modelingFailure('scope_forbidden', 'unverified supervised modeling call')
  const validated = validateModelingRequest(payload, 'plan')
  if (!validated.ok) {
    return modelingFailure(
      validated.code,
      validated.message,
      validated.op ? { op: validated.op } : {},
    )
  }
  return deps.leases.gate(
    caller,
    deps.sessions,
    { sessionId: validated.request.sessionId, instanceId: validated.request.instanceId },
    { readOnly: true },
  )
}

function gateModelingWrite(
  payload: Record<string, unknown>,
  caller: RequestContext['caller'],
  deps: ModelingGateDeps,
): Record<string, unknown> | null {
  if (!caller) {
    return modelingFailure(
      'caller_identity_required',
      'modeling requires complete Host caller identity',
    )
  }
  const proof = verifiedModelingCall(caller)
  if (!proof) return modelingFailure('scope_forbidden', 'unverified supervised modeling call')
  const validated = validateModelingRequest(payload, 'act')
  if (!validated.ok) {
    return modelingFailure(
      validated.code,
      validated.message,
      validated.op ? { op: validated.op } : {},
    )
  }
  const leasePayload: Record<string, unknown> = {
    sessionId: validated.request.sessionId,
    instanceId: validated.request.instanceId,
    py: true,
    write_scope: 'exclusive',
  }
  if (proof.holder !== undefined) leasePayload.holder = proof.holder
  return deps.leases.gate(caller, deps.sessions, leasePayload, {
    readOnly: false,
    pyLock: true,
  })
}

export function createRouteGate(deps: {
  leases: LeaseStore
  sessions: SessionRegistry
}): (spec: RouteSpec, ctx: RequestContext) => Record<string, unknown> | null {
  return (spec, ctx) => {
    if (spec.gate === 'none') return null
    let payload = ctx.payload
    if (spec.id === 'plan') {
      if (hasModelingField(payload)) return gateModelingRead(payload, ctx.caller, deps)
      const legacyOp = opOf(payload)
      if (isLegacyModelingOp(legacyOp)) {
        return modelingFailure(
          'unsupported',
          'legacy /plan cannot call modeling_*; use the closed modeling envelope',
          { op: legacyOp },
        )
      }
    }
    if (spec.id === 'act' && hasModelingField(payload)) {
      return gateModelingWrite(payload, ctx.caller, deps)
    }
    if (spec.id === 'frame') {
      const sessionId = ctx.query.get('sessionId') || ''
      const instanceId = ctx.query.get('instanceId') || ''
      payload = {
        ...(sessionId ? { sessionId } : {}),
        ...(instanceId ? { instanceId } : {}),
      }
    }
    if (spec.id === 'job') {
      // /job is caller-only; ownership is enforced by JobSurface on every op.
      if (ctx.caller) return null
      return { ok: false, error: 'caller_identity_required', hint: 'send X-DSH-* headers' }
    }
    const op = spec.id === 'cmd' ? String(payload.name || '') : opOf(payload)
    if (spec.opPolicy === 'plan') {
      const rawArgs = payload.args
      const args =
        rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {}
      if (isSessionFreePlanOp(op, args)) return null
      const dryRun = args.dry_run === true
      const mode = planGateMode(op, dryRun, args)
      if (dryRun && !mode.sessionRead) return null
      if (mode.sessionRead)
        return deps.leases.gate(ctx.caller, deps.sessions, payload, { readOnly: true })
    }
    if (spec.opPolicy === 'worker' && payload.isolated === true) {
      return deps.leases.gate(ctx.caller, deps.sessions, payload, { readOnly: true })
    }
    const readOnly =
      spec.gate === 'read' ||
      (spec.gate === 'policy' &&
        (spec.opPolicy === 'cmd'
          ? op === 'ping' || COMMAND_CATALOG[op]?.access === 'read'
          : isReadOnlyRouteOp(spec.opPolicy || spec.id, op)))
    if (spec.opPolicy === 'txn' && !readOnly) payload = { ...payload, write_scope: 'exclusive' }
    return deps.leases.gate(ctx.caller, deps.sessions, payload, {
      readOnly,
      pyLock: payload.py === true && !(Number(payload.waitMs) > 0),
    })
  }
}
