// Generated router: resolve RouteSpec -> read body once -> RequestContext ->
// one gate -> handler. Matching order is ROUTE_SPECS order.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { json } from './response.js'
import { errorDetail } from '../core/json.js'
import { callerFromRequest, callerHeaderSnapshot } from './caller.js'
import { createContext } from './context.js'
import { legacyEnvelope } from './legacy-envelope.js'
import { BodyTooLarge, payloadOf, readRequestBody } from './middleware.js'
import type { RequestContext } from './context.js'
import type { RouteSpec } from './routes.generated.js'
import type { RouteTableEntry } from './route-handlers.js'
import type { HttpState } from './state.js'
import { bindVerifiedModeling, type DelegationChannel } from './delegation-channel.js'
import {
  hasModelingField,
  readModelingHolder,
  stripModelingHolder,
} from '../core/dispatcher/modeling.js'

export interface RouteDef {
  method?: string | null
  paths?: string[]
  exact?: string
  prefix?: string
  fn: (ctx: RequestContext) => Promise<unknown> | unknown
}

export interface RouterDeps {
  HOST: string
  PORT: number
  table: readonly RouteTableEntry[]
  state: HttpState
  delegation?: DelegationChannel
  gate: (spec: RouteSpec, ctx: RequestContext) => Record<string, unknown> | null
}

type ProofCheck = { ok: true; payload: Record<string, unknown> } | { ok: false; error: string }

function matches(spec: RouteSpec, req: IncomingMessage, path: string): boolean {
  if (spec.method && req.method !== spec.method) return false
  if (spec.paths) return spec.paths.includes(path)
  return path === spec.exact || Boolean(spec.prefix && path.startsWith(spec.prefix))
}

function methodAllowed(spec: RouteSpec, path: string): boolean {
  if (spec.paths) return spec.paths.includes(path)
  return path === spec.exact || Boolean(spec.prefix && path.startsWith(spec.prefix))
}

function isModelingRequest(path: string, payload: Record<string, unknown>): boolean {
  return (path === '/plan' || path === '/act') && hasModelingField(payload)
}

function unverified(res: ServerResponse, error: string): void {
  json(res, 409, legacyEnvelope({ ok: false, code: 'scope_forbidden', error, stage: 'session' }))
}

async function readBodyOrReply(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<{ ok: true; body: string } | { ok: false }> {
  if (req.method === 'GET' || req.method === 'HEAD') return { ok: true, body: '' }
  try {
    return { ok: true, body: await readRequestBody(req) }
  } catch (e) {
    if (e instanceof BodyTooLarge) {
      json(res, 413, legacyEnvelope({ ok: false, error: 'payload too large' }))
    } else {
      json(res, 400, legacyEnvelope({ ok: false, error: errorDetail(e) }))
    }
    return { ok: false }
  }
}

async function checkModelingProof(
  deps: RouterDeps,
  req: IncomingMessage,
  caller: RequestContext['caller'],
  body: string,
  payload: Record<string, unknown>,
): Promise<ProofCheck> {
  const key = req.headers['x-dsh-delegation']
  const verified =
    caller && typeof key === 'string' && key
      ? await deps.delegation?.verifyModeling(caller, key, req.method || '', req.url || '/', body)
      : null
  if (!caller || !verified) return { ok: false, error: 'unverified supervised modeling call' }
  const holder = readModelingHolder(payload)
  if (!holder.ok || holder.holder === undefined) {
    bindVerifiedModeling(caller, verified)
    return { ok: true, payload }
  }
  bindVerifiedModeling(caller, { ...verified, holder: holder.holder })
  return { ok: true, payload: stripModelingHolder(payload) }
}

async function checkLegacyProof(
  deps: RouterDeps,
  req: IncomingMessage,
  caller: RequestContext['caller'],
  body: string,
): Promise<boolean> {
  const key = req.headers['x-dsh-delegation']
  if (key === undefined) return true
  return (
    !!caller &&
    typeof key === 'string' &&
    !!(await deps.delegation?.verify(caller, key, req.method || '', req.url || '/', body))
  )
}

export function createRouter(deps: RouterDeps) {
  let seq = 0
  return async function router(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url || '/', 'http://' + deps.HOST + ':' + String(deps.PORT))
    const path = url.pathname
    deps.state.bump(path)
    let pathMatched = false
    for (const entry of deps.table) {
      const spec = entry.spec
      if (!methodAllowed(spec, path)) continue
      pathMatched = true
      if (!matches(spec, req, path)) continue
      const read = await readBodyOrReply(req, res)
      if (!read.ok) return
      const body = read.body
      const caller = callerFromRequest(req)
      let payload = payloadOf(body)
      if (isModelingRequest(path, payload)) {
        const checked = await checkModelingProof(deps, req, caller, body, payload)
        if (!checked.ok) {
          unverified(res, checked.error)
          return
        }
        payload = checked.payload
      } else if (!(await checkLegacyProof(deps, req, caller, body))) {
        unverified(res, 'unverified native delegation')
        return
      }
      seq += 1
      const ctx = createContext(req, res, {
        id: seq,
        caller,
        headerSnapshot: callerHeaderSnapshot(req),
        route: spec,
        body,
        payload,
        query: url.searchParams,
        signal: null,
        deadline: Date.now() + 30000,
        url,
        path,
      })
      try {
        const failure = deps.gate(spec, ctx)
        if (failure) {
          json(res, 409, failure)
          return
        }
        await entry.fn(ctx)
      } catch (e) {
        json(res, 500, legacyEnvelope({ ok: false, error: errorDetail(e) }))
      }
      return
    }
    if (pathMatched) {
      json(res, 405, legacyEnvelope({ ok: false, error: 'method not allowed', path }))
      return
    }
    json(res, 404, legacyEnvelope({ ok: false, error: 'not found', path }))
  }
}
