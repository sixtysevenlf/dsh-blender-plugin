/**
 * Optional remote-session lifecycle seam.
 *
 * The Blender plugin never talks to Kubernetes. A lifecycle adapter (for
 * example the Kubernetes session bridge) registers a provider here. The host
 * tools can then ask that provider to ensure and stop an externally managed
 * session without knowing what a BlenderSession, Pod, or CRD is.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { CallerInfo } from '../contracts/exec-context.js'

export interface RemoteSessionCaller {
  hostId: string
  dshSessionId: string
  agentId: string
  role: 'main' | 'subagent'
}

export interface RemoteSessionHandle {
  providerId: string
  /** Adapter-side session name (for example the BlenderSession metadata.name). */
  name: string
  /** Stable correlation id and expected add-on instance id. */
  targetId: string
  instanceId: string
}

export interface RemoteSessionEnsureRequest {
  caller: RemoteSessionCaller
}

export type RemoteSessionEnsureResult =
  { ok: true; session: RemoteSessionHandle } | { ok: false; code: string; message: string }

export type RemoteSessionStopResult = { ok: true } | { ok: false; code: string; message: string }

export interface RemoteSessionStopRequest {
  targetId: string
}

export interface RemoteSessionProvider {
  id: string
  ensure(request: RemoteSessionEnsureRequest): Promise<RemoteSessionEnsureResult>
  stop(request: RemoteSessionStopRequest): Promise<RemoteSessionStopResult>
  /** Optional activity notification for adapters with idle cleanup. */
  touch?(targetId: string): Promise<void> | void
}

export function remoteCaller(caller: CallerInfo | null): RemoteSessionCaller | null {
  if (!caller) return null
  return {
    hostId: caller.hostId,
    dshSessionId: caller.dshSessionId,
    agentId: caller.agentId,
    role: caller.role,
  }
}

/** Live registry shared by the host tools and the cordis service. */
export class RemoteSessionRegistry {
  private readonly providers = new Map<string, RemoteSessionProvider>()

  registerProvider(provider: RemoteSessionProvider): () => void {
    const id = String(provider.id || '').trim()
    if (!id) throw new TypeError('remote session provider id must be a non-empty string')
    if (this.providers.has(id))
      throw new Error(`remote session provider "${id}" is already registered`)
    this.providers.set(id, provider)
    return () => {
      if (this.providers.get(id) === provider) this.providers.delete(id)
    }
  }

  providerIds(): string[] {
    return [...this.providers.keys()]
  }

  async ensure(caller: RemoteSessionCaller): Promise<RemoteSessionEnsureResult> {
    const providers = [...this.providers.values()]
    if (providers.length === 0) {
      return {
        ok: false,
        code: 'no_provider',
        message: 'No remote Blender session provider is registered.',
      }
    }
    if (providers.length > 1) {
      return {
        ok: false,
        code: 'provider_ambiguous',
        message: 'More than one remote Blender session provider is registered.',
      }
    }
    try {
      return await providers[0]!.ensure({ caller })
    } catch (error) {
      return {
        ok: false,
        code: 'ensure_failed',
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async stopByTarget(targetId: string): Promise<RemoteSessionStopResult> {
    let last: RemoteSessionStopResult | null = null
    for (const provider of this.providers.values()) {
      try {
        const result = await provider.stop({ targetId })
        if (result.ok) return result
        last = result
        if (result.code !== 'target_not_found') return result
      } catch (error) {
        last = {
          ok: false,
          code: 'stop_failed',
          message: error instanceof Error ? error.message : String(error),
        }
      }
    }
    return (
      last ?? {
        ok: false,
        code: 'no_provider',
        message: 'No remote Blender session provider is registered.',
      }
    )
  }

  async touch(targetId: string): Promise<void> {
    for (const provider of this.providers.values()) {
      try {
        await provider.touch?.(targetId)
      } catch {
        // Activity hints must never fail a tool call.
      }
    }
  }
}

let current: RemoteSessionRegistry | null = null

export function configureRemoteSessions(registry: RemoteSessionRegistry | null): void {
  current = registry
}

export function currentRemoteSessions(): RemoteSessionRegistry | null {
  return current
}

/** Create the live registry, expose it as a cordis service, and reset on disposal. */
export function registerRemoteSessionService(ctx: Context): void {
  const registry = new RemoteSessionRegistry()
  configureRemoteSessions(registry)
  const provide = (ctx as unknown as { provide?: (name: string, value: unknown) => unknown })
    .provide
  if (typeof provide === 'function') provide.call(ctx, 'blenderRemoteSessions', registry)
  ctx.effect(
    () => () => configureRemoteSessions(null),
    'dsh-blender-plugin: remote session providers',
  )
}
