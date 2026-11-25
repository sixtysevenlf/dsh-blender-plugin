// Request pipeline pieces shared by the generated router: one body read with
// the 4 MiB cap, then a single gate decision.
import type { IncomingMessage } from 'node:http'
import { readBody } from './response.js'
import type { LeaseStore } from './lease-store.js'
import type { SessionRegistry } from '../core/sessions/registry.js'
import { isReadOnlyRouteOp } from '#shared/protocol/op-policy.generated.js'
import type { RequestContext } from './context.js'
import type { RouteSpec } from './routes.generated.js'

export class BodyTooLarge extends Error {}

export async function readRequestBody(req: IncomingMessage): Promise<string> {
  try {
    return await readBody(req, 4 << 20)
  } catch (e) {
    if (e instanceof Error && /too large|limit/i.test(e.message)) throw new BodyTooLarge(e.message)
    throw e
  }
}

export function payloadOf(body: string): Record<string, unknown> {
  if (!body) return {}
  try {
    const v: unknown = JSON.parse(body)
    return v !== null && typeof v === 'object' && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {}
  } catch (e) {
    return {}
  }
}

function opOf(payload: Record<string, unknown>): string {
  const raw = payload.op ?? payload.action ?? payload.command
  return raw === undefined || raw === null ? '' : String(raw)
}

/** Route-level gate: read, write, or the op-policy decision for this route. */
export function createRouteGate(deps: {
  leases: LeaseStore
  sessions: SessionRegistry
}): (spec: RouteSpec, ctx: RequestContext) => Record<string, unknown> | null {
  return (spec, ctx) => {
    if (spec.gate === 'none') return null
    const payload = ctx.payload
    const readOnly =
      spec.gate === 'read' || (spec.gate === 'policy' && isReadOnlyRouteOp(spec.id, opOf(payload)))
    return deps.leases.gate(ctx.caller, deps.sessions, payload, {
      readOnly,
      pyLock: payload.py === true,
    })
  }
}
