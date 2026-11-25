// Handler inventory: one entry per RouteSpec, in spec order. ROUTE_SPECS is
// the source of truth for method, path and gate.
import { createHealthRoutes } from './routes/health.js'
import { createSessionRoutes } from './routes/session/index.js'
import { createFrameRoutes } from './routes/frame.js'
import { createActRoutes } from './routes/act.js'
import { createCommandsRoutes } from './routes/commands.js'
import { createLoopRoutes } from './routes/loop.js'
import { createPerfRoutes } from './routes/perf.js'
import { createOptRoutes } from './routes/opt.js'
import { createViewRoutes } from './routes/view.js'
import { createHeadlessRoutes } from './routes/headless.js'
import { createPlanRoutes } from './routes/plan.js'
import { createWorkerRoutes } from './routes/worker.js'
import { createTxnRoutes } from './routes/txn.js'
import { createPresetRoutes } from './routes/preset.js'
import { createJobRoutes } from './routes/job.js'
import { createHostRoutes } from './host/index.js'
import type { RouteSpec } from './routes.generated.js'
import { ROUTE_SPECS } from './routes.generated.js'
import type { RouteDef } from './router.js'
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

export function createRoutes(E: HttpRouteDeps): RouteDef[] {
  const host = createHostRoutes(E)
  const health = createHealthRoutes(E)
  const session = createSessionRoutes(E)
  const frame = createFrameRoutes(E)
  const act = createActRoutes(E)
  const commands = createCommandsRoutes(E)
  const loop = createLoopRoutes(E)
  const perf = createPerfRoutes(E)
  const opt = createOptRoutes(E)
  const view = createViewRoutes(E)
  const headless = createHeadlessRoutes(E)
  const plan = createPlanRoutes(E)
  const worker = createWorkerRoutes(E)
  const txn = createTxnRoutes(E)
  const preset = createPresetRoutes(E)
  const job = createJobRoutes(E)
  return [
    { method: null, exact: '/host', prefix: '/host/', fn: host.host },
    { method: 'GET', paths: ['/health'], fn: health.health },
    {
      method: null,
      paths: ['/', '/index.html', '/stream.mjpg', '/input', '/frame'],
      fn: health.gone,
    },
    { method: 'GET', paths: ['/status'], fn: health.status },
    { method: 'GET', paths: ['/doctor'], fn: health.doctor },
    { method: 'POST', paths: ['/launch'], fn: session.launch },
    { method: 'GET', paths: ['/frame.png'], fn: frame.frame },
    { method: 'POST', paths: ['/act'], fn: act.act },
    { method: 'GET', paths: ['/commands'], fn: commands.commands },
    { method: 'POST', paths: ['/cmd'], fn: commands.cmd },
    { method: 'POST', paths: ['/loop'], fn: loop.loop },
    { method: 'POST', paths: ['/perf'], fn: perf.perf },
    { method: 'POST', paths: ['/opt'], fn: opt.opt },
    { method: 'GET', paths: ['/who'], fn: session.who },
    { method: 'POST', paths: ['/lease'], fn: session.lease },
    { method: 'POST', paths: ['/release'], fn: session.release },
    { method: 'POST', paths: ['/view'], fn: view.view },
    { method: 'POST', paths: ['/headless'], fn: headless.headless },
    { method: 'POST', paths: ['/plan'], fn: plan.plan },
    { method: 'POST', paths: ['/worker'], fn: worker.worker },
    { method: 'POST', paths: ['/txn'], fn: txn.txn },
    { method: 'POST', paths: ['/preset'], fn: preset.preset },
    { method: 'POST', paths: ['/job'], fn: job.job },
  ]
}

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
