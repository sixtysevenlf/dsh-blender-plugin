// Per-request context: route identity, caller, parsed body, and deadline.
// Handlers receive this object instead of re-reading the socket or consulting
// process-wide caller/registry state.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { CallerIdentity } from '../core/sessions/types.js'
import type { RouteSpec } from './routes.generated.js'

export interface RequestContext {
  id: number
  caller: CallerIdentity | null
  route: RouteSpec
  body: string
  payload: Record<string, unknown>
  query: URLSearchParams
  signal: AbortSignal | null
  deadline: number
  req: IncomingMessage
  res: ServerResponse
  url: URL
  path: string
}
