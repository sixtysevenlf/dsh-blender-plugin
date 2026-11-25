// Static handler inventory. ROUTE_SPECS is the source of truth for method,
// path and gate; createRoutes supplies the implementation in the same order.
import { createRoutes } from './routes/index.js'
import { ROUTE_SPECS } from './routes.generated.js'
import type { RouteSpec } from './routes.generated.js'
import type { HttpRouteDeps } from './routes/deps.js'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { RequestContext } from './context.js'

export type RouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  path: string,
  ctx: RequestContext,
) => Promise<unknown> | unknown

export interface RouteTableEntry {
  spec: RouteSpec
  fn: RouteHandler
}

export const ROUTE_HANDLER_NAMES: readonly string[] = ROUTE_SPECS.map((s) => s.handler)

export function createRouteTable(E: HttpRouteDeps): RouteTableEntry[] {
  const defs = createRoutes(E)
  if (defs.length !== ROUTE_SPECS.length) {
    throw new Error(
      'route table drift: ' +
        String(defs.length) +
        ' handlers for ' +
        String(ROUTE_SPECS.length) +
        ' specs',
    )
  }
  return defs.map((def, i) => ({
    spec: ROUTE_SPECS[i],
    fn: def.fn as RouteHandler,
  }))
}
