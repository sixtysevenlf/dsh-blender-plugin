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
import type { DelegationChannel } from './delegation-channel.js'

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

function matches(spec: RouteSpec, req: IncomingMessage, path: string): boolean {
  if (spec.method && req.method !== spec.method) return false
  if (spec.paths) return spec.paths.includes(path)
  return path === spec.exact || Boolean(spec.prefix && path.startsWith(spec.prefix))
}

function methodAllowed(spec: RouteSpec, path: string): boolean {
  if (spec.paths) return spec.paths.includes(path)
  return path === spec.exact || Boolean(spec.prefix && path.startsWith(spec.prefix))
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
      let body = ''
      try {
        if (req.method !== 'GET' && req.method !== 'HEAD') body = await readRequestBody(req)
      } catch (e) {
        if (e instanceof BodyTooLarge) {
          json(res, 413, legacyEnvelope({ ok: false, error: 'payload too large' }))
          return
        }
        json(res, 400, legacyEnvelope({ ok: false, error: errorDetail(e) }))
        return
      }
      const caller = callerFromRequest(req)
      const key = req.headers['x-dsh-delegation']
      if (
        key !== undefined &&
        (!caller ||
          typeof key !== 'string' ||
          !(await deps.delegation?.verify(caller, key, req.method || '', req.url || '/', body)))
      ) {
        json(
          res,
          409,
          legacyEnvelope({
            ok: false,
            code: 'scope_forbidden',
            error: 'unverified native delegation',
            stage: 'session',
          }),
        )
        return
      }
      const payload = payloadOf(body)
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
