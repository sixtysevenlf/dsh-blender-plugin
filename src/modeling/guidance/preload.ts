import type { GuidanceService } from './service.js'

export type GuidanceHostAdapter =
  | { readonly available: false }
  | {
      readonly available: boolean
      inject(session: object, item: { id: string; body: string }): Promise<boolean>
    }
export interface FoundationRequest {
  session: object
  tags: readonly string[]
  alreadyRead?: readonly string[]
}
interface State {
  seen: Set<string>
  documents: number
  bytes: number
  pending: Promise<void>
}
interface Limits {
  maxDocuments: number
  maxBytes: number
}
export interface Result {
  status: 'loaded' | 'unavailable' | 'unchanged' | 'limited'
  loaded: string[]
  limited: string[]
}
// Safety caps for optional context, independent of geometry or task budgets.
const maxima = { maxDocuments: 3, maxBytes: 12 * 1024 }

async function deliver(
  service: GuidanceService,
  adapter: GuidanceHostAdapter,
  limits: Limits,
  state: State,
  request: FoundationRequest,
): Promise<Result> {
  const loaded: string[] = [],
    limited: string[] = []
  const unavailable = (): Result => ({ status: 'unavailable', loaded, limited })
  try {
    // Explicit reads survive a failed capability probe and never consume preload budget.
    for (const id of request.alreadyRead ?? []) if (service.has(id)) state.seen.add(id)
    if (adapter.available !== true || !('inject' in adapter)) return unavailable()
    for (const id of service.query(request.tags)) {
      if (state.seen.has(id)) continue
      if (state.documents >= limits.maxDocuments) {
        limited.push(id)
        continue
      }
      const body = service.read(id)
      if (!body?.trim()) return unavailable()
      const size = Buffer.byteLength(body, 'utf8')
      if (size + state.bytes > limits.maxBytes) {
        limited.push(id)
        continue
      }
      if ((await adapter.inject(request.session, { id, body })) !== true) return unavailable()
      state.seen.add(id)
      state.documents++
      state.bytes += size
      loaded.push(id)
    }
    return {
      status: limited.length ? 'limited' : loaded.length ? 'loaded' : 'unchanged',
      loaded,
      limited,
    }
  } catch {
    return unavailable()
  }
}

/** A host session owns the queue, so concurrent node changes cannot preload a leaf twice. */
export function createPreloader(
  service: GuidanceService,
  adapter: GuidanceHostAdapter,
  limits: Limits = maxima,
) {
  const { maxBytes, maxDocuments } = limits
  if (
    ![maxBytes, maxDocuments].every((n) => Number.isSafeInteger(n) && n > 0) ||
    maxBytes > maxima.maxBytes ||
    maxDocuments > maxima.maxDocuments
  )
    throw new RangeError('invalid preload limits')
  const bounds = { maxBytes, maxDocuments }
  const sessions = new WeakMap<object, State>()
  return (request: FoundationRequest) => {
    const current: State = sessions.get(request.session) ?? {
      seen: new Set<string>(),
      documents: 0,
      bytes: 0,
      pending: Promise.resolve(),
    }
    sessions.set(request.session, current)
    const snapshot = {
      session: request.session,
      tags: [...request.tags],
      alreadyRead: [...(request.alreadyRead ?? [])],
    }
    const result = current.pending.then(() => deliver(service, adapter, bounds, current, snapshot))
    current.pending = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }
}
