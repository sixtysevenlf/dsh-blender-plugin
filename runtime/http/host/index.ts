// 宿主集成路由入口（拆分）
import type { ServerResponse } from 'node:http'
import type { EngineSurface } from '../../core/engine/index.js'
import type { SessionRegistry } from '../../core/sessions/registry.js'
import { handleHost } from './routes.js'
import type { RequestContext } from '../context.js'

export interface SelectionStoreView {
  put: (payload: unknown) => Record<string, unknown>
  snapshot: () => unknown
  consume: (seq: unknown, payload: Record<string, unknown>) => Record<string, unknown>
}
export interface HostRoutesDeps {
  engine: EngineSurface
  selectionStore: SelectionStoreView
  hostJson: (res: ServerResponse, code: number, obj: unknown, origin?: unknown) => void
  hostErrText: (e: unknown) => string
  sessionRegistry?: SessionRegistry
  leaseView?: () => unknown
}

export function createHostRoutes(E: HostRoutesDeps) {
  return {
    async host(ctx: RequestContext): Promise<void> {
      await handleHost(E, ctx)
    },
  }
}
