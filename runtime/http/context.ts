// Per-request context: route identity, caller, parsed body, and the response
// primitives bound to this request. Handlers receive this object instead of
// the socket or process-wide caller/registry state.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { CallerIdentity } from '../core/sessions/types.js'
import type { CallerHeaderSnapshot } from './caller.js'
import type { RouteSpec } from './routes.generated.js'
import { json, streamJson } from './response.js'

export interface RequestContext {
  id: number
  caller: CallerIdentity | null
  /** Raw caller/host header values and presence (host-scoped switch gate). */
  headerSnapshot: CallerHeaderSnapshot
  route: RouteSpec
  body: string
  payload: Record<string, unknown>
  query: URLSearchParams
  signal: AbortSignal | null
  deadline: number
  url: URL
  path: string
  method: string
  origin: string | null
  json: (code: number, obj: unknown) => void
  stream: (producer: () => Promise<unknown>, hbMs?: number) => Promise<unknown>
  raw: (code: number, headers: Record<string, string>, body?: string | Buffer) => void
}

export type ContextInit = Omit<RequestContext, 'json' | 'stream' | 'raw' | 'method' | 'origin'>

/** Bind the response helpers to this request's response; req/res stay private. */
export function createContext(
  req: IncomingMessage,
  res: ServerResponse,
  init: ContextInit,
): RequestContext {
  const origin = req.headers.origin
  return {
    ...init,
    method: req.method || '',
    origin: typeof origin === 'string' ? origin : null,
    json: (code, obj) => json(res, code, obj),
    stream: (producer, hbMs) => streamJson(res, producer, hbMs),
    raw: (code, headers, body) => {
      res.writeHead(code, headers)
      res.end(body)
    },
  }
}
