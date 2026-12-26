import type { HostContext } from '../../host/context.js'
import type { ModelingSelectors } from '../rollout.js'
import type { KnowledgeSurface } from './native-catalog.js'
import { guidanceService } from './service.js'
import { createPreloader } from './preload.js'

// 1.3 establishes native discovery, not a supported task-scoped injection hook.
// Keep the unverified adapter explicit and never infer consent or support from systemPrompt.
function unavailable(surface: KnowledgeSurface, isCurrent: () => boolean) {
  // Both the plugin registration and the late-mounted Skill must still be live.
  const current = () =>
    guidanceService(isCurrent() && surface.routed ? (surface.catalog?.modules ?? []) : [])
  const service = {
    query: (tags: readonly string[]) => current().query(tags),
    read: (id: string) => current().read(id),
    has: (id: string) => current().has(id),
  }
  return {
    capability: 'unavailable' as const,
    query: service.query,
    preload: createPreloader(service, { available: false }),
  }
}
const services = new WeakMap<HostContext, ReturnType<typeof unavailable>>()

export function guidanceFor(ctx: HostContext) {
  return services.get(ctx)
}

/** One optional service per plugin context, with no process-wide fallback across profiles. */
export function registerGuidance(
  ctx: HostContext,
  policy: ModelingSelectors,
  surface: KnowledgeSurface,
): void {
  policy.preload(
    () => services.delete(ctx),
    () => {
      const isCurrent = (): boolean => services.get(ctx) === service
      const service = unavailable(surface, isCurrent)
      const dispose = () => {
        if (isCurrent()) services.delete(ctx)
      }
      try {
        ctx.effect(() => {
          services.set(ctx, service)
          return dispose
        }, 'modeling guidance')
      } catch {
        dispose()
        return
      }
      try {
        const name = ctx.profileContext?.name
        const target = name === 'web' || name === 'desktop' ? name : 'unknown'
        const reason = surface.routed ? 'unverified_host_hook' : 'catalog_not_routed'
        ctx.logger?.info?.(
          `modeling.preload target=${target} capability=${service.capability} reason=${reason}`,
        )
      } catch {
        // Optional diagnostics must not roll back a working registration.
      }
    },
  )
}
