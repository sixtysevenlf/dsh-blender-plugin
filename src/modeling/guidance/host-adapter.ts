import type { HostContext } from '../../host/context.js'
import type { ModelingSelectors } from '../rollout.js'
import type { KnowledgeSurface } from './native-catalog.js'
import { guidanceService } from './service.js'
import { createPreloader } from './preload.js'

// 1.3 establishes native discovery, not a supported task-scoped injection hook.
// Keep the unverified adapter explicit and never infer consent or support from systemPrompt.
function unavailable(surface: KnowledgeSurface) {
  // Cordis may attach the optional Skill service after the plugin has returned from apply.
  const current = () => guidanceService(surface.routed ? (surface.catalog?.modules ?? []) : [])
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
    () => undefined,
    () => {
      const service = unavailable(surface)
      const reason = surface.routed ? 'unverified_host_hook' : 'catalog_not_routed'
      try {
        ctx.effect(() => {
          services.set(ctx, service)
          return () => {
            if (services.get(ctx) === service) services.delete(ctx)
          }
        }, 'modeling guidance')
        ctx.logger?.info?.(
          `modeling.preload target=${ctx.profileContext?.name} capability=${service.capability} reason=${reason}`,
        )
      } catch {
        // Logging or an optional Cordis effect may be missing. Never block native Skill reads.
        services.delete(ctx)
      }
    },
  )
}
