export interface BpyEvidence {
  instanceId: string
  ok: boolean
  checkedAt: number
  source: string
  errorCode?: string
  error?: string
}

export interface BpyEvidenceSnapshot {
  inFlight: number
  lastStartedAt: number | null
  entries: BpyEvidence[]
}

export class BpyEvidenceCache {
  inFlight = 0
  lastStartedAt: number | null = null
  private readonly entries = new Map<string, BpyEvidence>()
  private readonly listeners = new Set<() => void>()
  private readonly clock: () => number

  constructor(options: { clock?: () => number } | (() => number) = {}) {
    this.clock = typeof options === 'function' ? options : (options.clock ?? (() => Date.now()))
  }

  begin(instanceId?: string, meta?: { source?: string }): void {
    void instanceId
    void meta
    this.inFlight += 1
    this.lastStartedAt = this.now()
    this.notify()
  }

  start = this.begin.bind(this)
  startOperation = this.begin.bind(this)

  finish(
    instanceId: string | null | undefined,
    result: { ok: boolean; source?: string; errorCode?: string; error?: string } | boolean,
    meta?: { source?: string; errorCode?: string; error?: string },
  ): void {
    this.inFlight = Math.max(0, this.inFlight - 1)
    const id = instanceId || 'unknown'
    const normalized =
      typeof result === 'boolean'
        ? { ok: result, source: meta?.source, errorCode: meta?.errorCode, error: meta?.error }
        : result
    const at = this.now()
    this.entries.set(id, {
      instanceId: id,
      ok: normalized.ok === true,
      checkedAt: at,
      source: normalized.source || meta?.source || 'engine',
      ...(normalized.errorCode || meta?.errorCode
        ? { errorCode: normalized.errorCode || meta?.errorCode }
        : {}),
      ...(normalized.error || meta?.error ? { error: normalized.error || meta?.error } : {}),
    })
    this.notify()
  }

  complete = this.finish.bind(this)
  record = this.finish.bind(this)
  recordResult = this.finish.bind(this)

  recordSuccess(instanceId: string, source = 'engine'): void {
    this.inFlight = Math.max(0, this.inFlight - 1)
    this.entries.set(instanceId, {
      instanceId,
      ok: true,
      checkedAt: this.now(),
      source,
    })
    this.notify()
  }

  recordFailure(instanceId: string, errorCode?: string, error?: string, source = 'engine'): void {
    this.inFlight = Math.max(0, this.inFlight - 1)
    this.entries.set(instanceId, {
      instanceId,
      ok: false,
      checkedAt: this.now(),
      source,
      ...(errorCode ? { errorCode } : {}),
      ...(error ? { error } : {}),
    })
    this.notify()
  }

  clear(instanceId?: string): void {
    if (instanceId === undefined) this.entries.clear()
    else this.entries.delete(instanceId)
    this.notify()
  }

  remove = this.clear.bind(this)

  get(instanceId?: string): BpyEvidence | null {
    if (instanceId !== undefined) return this.entries.get(instanceId) ?? null
    let latest: BpyEvidence | null = null
    for (const entry of this.entries.values()) {
      if (!latest || entry.checkedAt >= latest.checkedAt) latest = entry
    }
    return latest ? { ...latest } : null
  }

  latest(): BpyEvidence | null {
    return this.get()
  }

  snapshot(): BpyEvidenceSnapshot {
    return {
      inFlight: this.inFlight,
      lastStartedAt: this.lastStartedAt,
      entries: [...this.entries.values()].map((e) => ({ ...e })),
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  notify(): void {
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        /* cache listeners must not break engine */
      }
    }
  }

  private now(): number {
    try {
      return this.clock()
    } catch {
      return Date.now()
    }
  }
}

export function createBpyEvidenceCache(clock?: () => number): BpyEvidenceCache {
  return new BpyEvidenceCache({ clock })
}
