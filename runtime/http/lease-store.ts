// One write lease per App. The logic matches the 3.0 global lease byte for
// byte; only the storage moved from a module constant to an instance.
import { DEFAULT_LEASE_TTL_MS } from '../config/defaults.js'
import type { HttpStats } from './config.js'
import { gateResponse, sessionReadGateFor, sessionWriteGateFor } from './session-gate.js'
import { failure } from '#shared/protocol/failure.js'
import type { CallerIdentity } from '../core/sessions/types.js'
import type { SessionRegistry } from '../core/sessions/registry.js'

export interface ScopeEntry {
  kind: 'collection' | 'prefix'
  value: string
}
export interface LeaseRec {
  holder: string | null
  token: string | null
  acquiredAt: number | null
  expiresAt: number | null
  ttlMs: number
  renewals: number
  scope: ScopeEntry[] | null
}
export interface LeaseView {
  active: boolean
  holder: string | null
  expiresInMs: number
  ttlMs: number
  since: number | null
  renewals: number
  holderAlive: boolean | null
  scope: ScopeEntry[] | null
  staleReclaimed: number
}

export function normalizeScope(scope: unknown): ScopeEntry[] | null {
  const raw: unknown[] = Array.isArray(scope)
    ? scope
    : String(scope == null ? '' : scope).split(',')
  const out: ScopeEntry[] = []
  for (const item of raw) {
    const s0 = String(item || '').trim()
    if (!s0) continue
    if (/^collection:/i.test(s0)) {
      out.push({ kind: 'collection', value: s0.slice(11).trim() })
      continue
    }
    if (/^prefix:/i.test(s0)) {
      out.push({ kind: 'prefix', value: s0.slice(7).trim() })
      continue
    }
    if (s0.endsWith('*') || s0.includes('-')) {
      out.push({ kind: 'prefix', value: s0.replace(/\*$/, '') })
      continue
    }
    out.push({ kind: 'collection', value: s0 })
  }
  return out.length ? out : null
}

export function holderAlive(holder: unknown): boolean | null {
  const m = /^plugin-pid-(\d+)$/.exec(String(holder || ''))
  if (!m) return null
  const pid = Number(m[1])
  if (!Number.isInteger(pid) || pid < 2 || pid > 4194304) return null
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    const code =
      e !== null && typeof e === 'object' && 'code' in e
        ? String((e as { code: unknown }).code)
        : ''
    return code === 'EPERM' ? true : false
  }
}

export class LeaseStore {
  readonly rec: LeaseRec
  private readonly stats: HttpStats

  constructor(ttlMs: number, stats: HttpStats) {
    this.stats = stats
    this.rec = {
      holder: null,
      token: null,
      acquiredAt: null,
      expiresAt: null,
      ttlMs: Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : DEFAULT_LEASE_TTL_MS,
      renewals: 0,
      scope: null,
    }
  }

  configure(ttlMs: unknown): void {
    const value = Number(ttlMs)
    if (Number.isFinite(value) && value > 0) this.rec.ttlMs = value
  }

  view(): LeaseView {
    const now = Date.now()
    const L = this.rec
    const active = !!(L.holder && L.expiresAt && L.expiresAt > now)
    return {
      active,
      holder: active ? L.holder : null,
      expiresInMs: active && L.expiresAt ? L.expiresAt - now : 0,
      ttlMs: L.ttlMs,
      since: L.acquiredAt,
      renewals: L.renewals,
      holderAlive: active ? holderAlive(L.holder) : null,
      scope: active ? L.scope : null,
      staleReclaimed: Number(this.stats.staleLeasesReclaimed) || 0,
    }
  }

  releaseStale(why: unknown): string | null {
    const v = this.view()
    if (!v.active || v.holderAlive !== false) return null
    const dead = v.holder
    const L = this.rec
    L.holder = null
    L.token = null
    L.expiresAt = null
    L.acquiredAt = null
    L.renewals = 0
    this.stats.staleLeasesReclaimed = (Number(this.stats.staleLeasesReclaimed) || 0) + 1
    this.stats.lastLeaseNote =
      '已回收死会话的写租约（holder=' + dead + '，' + String(why || '') + '）'
    return dead
  }

  acquire(
    holder: unknown,
    ttlMs: unknown,
    force?: unknown,
    scope?: unknown,
  ):
    | { denied: true; holder: string | null; expiresInMs: number }
    | { granted: true; lease: LeaseView } {
    const L = this.rec
    const now = Date.now()
    const h = String(holder || 'anonymous')
    const v = this.view()
    if (v.active && v.holder !== h && !force) {
      return { denied: true, holder: v.holder, expiresInMs: v.expiresInMs }
    }
    if (!v.active || v.holder !== h) {
      L.token = 'lk_' + Math.random().toString(16).slice(2, 10)
      L.acquiredAt = now
      L.renewals = 0
    } else {
      L.renewals++
    }
    L.holder = h
    if (ttlMs) L.ttlMs = Math.max(5000, Math.min(86400000, Number(ttlMs) || L.ttlMs))
    if (scope !== undefined) L.scope = normalizeScope(scope)
    L.expiresAt = now + L.ttlMs
    return { granted: true, lease: this.view() }
  }

  release(holder: string): string | null {
    const L = this.rec
    if (!L.holder || (holder && L.holder !== holder)) return null
    const released = L.holder
    L.holder = null
    L.token = null
    L.expiresAt = null
    L.acquiredAt = null
    return released
  }

  gate(
    caller: CallerIdentity | null,
    registry: SessionRegistry | null,
    payload: Record<string, unknown>,
    opts: { readOnly?: boolean; pyLock?: boolean } = {},
  ): Record<string, unknown> | null {
    if (opts.readOnly) {
      const readFailure = sessionReadGateFor(caller, registry, payload)
      return readFailure ? gateResponse(readFailure) : null
    }
    const sessionFailure = sessionWriteGateFor(caller, registry, payload, 'exclusive', {
      pyLock: opts.pyLock,
    })
    if (sessionFailure) return gateResponse(sessionFailure)
    const h = String(payload.holder || payload.lease || '')
    const force = !!payload.force
    this.releaseStale('写请求到达时按 plugin-pid-<pid> 探活发现进程不存在')
    const v = this.view()
    if (v.active && v.holder !== h && !force) {
      return failure(
        'leased',
        {
          holder: v.holder,
          expiresInMs: v.expiresInMs,
          holderAlive: v.holderAlive,
          holderScope: v.scope || null,
          error: 'leased',
          hint:
            '另一个会话正在驱动这个 Blender。要么等它（剩余 ' +
            Math.round(v.expiresInMs / 1000) +
            's），要么 body 加 force:true 抢占，或 blender_session op=lease force=true',
        },
        { legacyAliases: true },
      )
    }
    if (!h) return null
    const r = this.acquire(h, null, force)
    if ('denied' in r) {
      return failure(
        'leased',
        { holder: r.holder, expiresInMs: r.expiresInMs, error: 'leased', hint: '租约已被占用' },
        { legacyAliases: true },
      )
    }
    return null
  }
}
