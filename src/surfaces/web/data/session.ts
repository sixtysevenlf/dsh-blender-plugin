/** SessionInput fallback lookup (host ctx -> conversation input). */
import { asRecord } from '../../../contracts/dynamic.js'
import type { WebCtx } from '../context.js'
import type { TransportApi } from './transport.js'
import type { FallbackLike } from './types.js'

export interface SessionApi {
  sessionFallback(
    ctx: WebCtx | null | undefined,
    sessionId: string,
  ): { blenderSessionId: string; blenderInput: FallbackLike | null }
}

function sessionFallback(
  transport: TransportApi,
  ctx: WebCtx | null | undefined,
  sessionId: string,
): { blenderSessionId: string; blenderInput: FallbackLike | null } {
  const out: { blenderSessionId: string; blenderInput: FallbackLike | null } = {
    blenderSessionId: sessionId,
    blenderInput: null,
  }
  try {
    const sessions = transport.serviceOf(ctx, 'sessions')
    const scope = asRecord(sessions).scope
    const actx =
      typeof scope === 'function'
        ? asRecord((scope as (id: string) => unknown).call(sessions, sessionId))
        : null
    const get = actx?.get
    if (actx && typeof get === 'function') {
      const conversation = asRecord((get as (name: string) => unknown).call(actx, 'conversation'))
      const input = asRecord(conversation.input)
      if (input && typeof input.for === 'function')
        out.blenderInput = (input.for as (scope: unknown) => FallbackLike)(actx)
    }
  } catch {
    out.blenderInput = null
  }
  return out
}

export function createSessionFallback(transport: TransportApi): SessionApi {
  return { sessionFallback: (ctx, sessionId) => sessionFallback(transport, ctx, sessionId) }
}
