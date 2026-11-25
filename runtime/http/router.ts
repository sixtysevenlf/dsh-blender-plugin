// Legacy route dispatcher kept for the route-matrix harness until it moves to
// createApp. It now builds the same RequestContext and applies the same gate,
// so handlers never re-read the body or re-authorize per route.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { json } from './response.js'
import { errorDetail } from '../core/json.js'
import { callerFromRequest } from './caller.js'
import { payloadOf, readRequestBody } from './middleware.js'
import type { RequestContext } from './context.js'
export interface RouteDef {
  method?: string | null
  paths?: string[]
  exact?: string
  prefix?: string
  fn: (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    p: string,
    ctx?: RequestContext,
  ) => Promise<unknown> | unknown
}

export interface RouterDeps {
  HOST: string
  PORT: number
  bump: (p: string) => void
  routes: RouteDef[]
  leaseGate?: (
    payload: Record<string, unknown>,
    opts?: { readOnly?: boolean; pyLock?: boolean },
  ) => Record<string, unknown> | null
  isReadOnly?: (path: string, op: unknown) => boolean
}

const GATED = new Set([
  '/act',
  '/cmd',
  '/loop',
  '/perf',
  '/opt',
  '/headless',
  '/plan',
  '/worker',
  '/txn',
  '/preset',
  '/job',
  '/view',
  '/frame',
  '/frame.png',
])

function readOnlyFor(path: string, payload: Record<string, unknown>, deps: RouterDeps): boolean {
  if (path === '/frame' || path === '/frame.png' || path === '/view') return true
  if (path === '/cmd') return payload.name === 'ping'
  const op = payload.op ?? payload.action ?? payload.command
  return Boolean(deps.isReadOnly && deps.isReadOnly(path, op === undefined ? '' : op))
}

export function createRouter(E: RouterDeps) {
  const routes = E.routes
  let seq = 0
  return async function router(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url || '/', 'http://' + E.HOST + ':' + String(E.PORT))
    const p = url.pathname
    E.bump(p)
    try {
      for (const r of routes) {
        if (r.method && req.method !== r.method) continue
        const matched = r.paths
          ? r.paths.indexOf(p) >= 0
          : p === r.exact || (r.prefix && p.startsWith(r.prefix))
        if (!matched) continue
        const body = req.method === 'GET' || req.method === 'HEAD' ? '' : await readRequestBody(req)
        const payload = payloadOf(body)
        seq += 1
        const ctx: RequestContext = {
          id: seq,
          caller: callerFromRequest(req),
          route: { id: p, handler: p, gate: 'none', method: null } as never,
          body,
          payload,
          query: url.searchParams,
          signal: null,
          deadline: Date.now() + 30000,
          req,
          res,
          url,
          path: p,
        }
        const gate =
          E.leaseGate && GATED.has(p)
            ? E.leaseGate(payload, {
                readOnly: readOnlyFor(p, payload, E),
                pyLock: payload.py === true && !(Number(payload.waitMs) > 0),
              })
            : null
        if (gate) {
          json(res, 409, gate)
          return
        }
        await r.fn(req, res, url, p, ctx)
        return
      }
      json(res, 404, { ok: false, error: 'not found', path: p })
    } catch (e) {
      json(res, 500, { ok: false, error: errorDetail(e) })
    }
  }
}
