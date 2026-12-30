// 宿主集成路由入口（拆分）
import type { EngineSurface } from '../../core/engine/index.js'
import type { SessionRegistry } from '../../core/sessions/registry.js'
import { handleHost } from './routes.js'
import type { RequestContext } from '../context.js'
import type { HttpStats } from '../config.js'
import type { JobQueue } from '../../services/jobs/queue.js'

export interface SelectionStoreView {
  put: (payload: unknown) => Record<string, unknown>
  snapshot: () => unknown
  consume: (seq: unknown, payload: Record<string, unknown>) => Record<string, unknown>
}
export interface HostRoutesDeps {
  engine: EngineSurface
  jobQueue: JobQueue
  selectionStore: SelectionStoreView
  hostErrText: (e: unknown) => string
  stats: HttpStats
  sessionRegistry?: SessionRegistry
  leaseView?: () => unknown
  events?: import('#shared/observability/types.js').EventLogger
}

export function createHostRoutes(E: HostRoutesDeps) {
  return {
    async host(ctx: RequestContext): Promise<void> {
      await handleHost(E, ctx)
    },
  }
}
