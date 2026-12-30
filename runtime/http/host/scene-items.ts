// /host 状态视图 + @ 提及数据源
import { clampItemsLimit } from '../response.js'
import type { HostRoutesDeps } from './index.js'

const defaultHostRender = { busy: false, ageMs: null, scene: null as unknown }

function hostErrorText(e: unknown): string {
  return e instanceof Error ? e.message : typeof e === 'string' ? e : String(e)
}
function logHostDegraded(E: HostRoutesDeps, errors: string[]): void {
  if (!errors.length) return
  try {
    E.events?.error('host_state_degraded', { errors: errors.slice(0, 10), degraded: true })
  } catch {
    /* logging must not break host state */
  }
}
function safeSection<T>(
  errors: string[],
  label: string,
  fn: () => T,
  fallback: (error?: unknown) => T,
): T {
  try {
    return fn()
  } catch (e) {
    errors.push(label + ': ' + hostErrorText(e))
    return fallback(e)
  }
}

/**
 * v2.6.1：GET /host/state 的响应体（纯内存，零 Blender 往返；任何一块取不到都给保守默认值，不抛）。
 * 「AI 已暂停」只能在 addon 拒掉一条命令之后才知道（后端不为它轮询 Blender），成功一次就清空。
 */
function buildHostStateOutput(input: {
  now: number
  age: (t: unknown) => number | null
  metrics: Record<string, unknown>
  metricsFailed: boolean
  guiCounts: { total: number; userGui: number; virtualGui: number }
  guiCapabilities: Record<string, unknown>
  virtualGuiError?: string
  presence: unknown
  presenceError?: string
  lease: unknown
  leaseError?: string
  render: unknown
  jobsError?: string
  running: number | null
  errors: string[]
  stats: { startedAt: number }
}): Record<string, unknown> {
  const {
    now,
    age,
    metrics,
    metricsFailed,
    guiCounts,
    guiCapabilities,
    virtualGuiError,
    presence,
    presenceError,
    lease,
    leaseError,
    render,
    jobsError,
    running,
    errors,
    stats,
  } = input
  const channel = metricsFailed
    ? {
        lastOkAgeMs: null,
        lastCmd: null,
        lastCmdAgeMs: null,
        inflight: null,
        lastError: null,
        lastErrorAgeMs: null,
        diagnosis: null,
        aiPaused: null,
        error: 'metrics unavailable',
      }
    : {
        lastOkAgeMs: age(metrics.lastOkAt),
        lastCmd: metrics.lastCmd || null,
        lastCmdAgeMs: age(metrics.lastCmdAt),
        inflight: Number(metrics.inflight) || 0,
        lastError: metrics.lastError ? String(metrics.lastError).slice(0, 200) : null,
        lastErrorAgeMs: age(metrics.lastErrorAt),
        diagnosis:
          metrics.lastDiagnosis && (metrics.lastDiagnosis as { kind?: unknown }).kind
            ? String((metrics.lastDiagnosis as { kind?: unknown }).kind)
            : null,
        aiPaused: !!metrics.aiPausedAt,
      }
  return {
    ok: true,
    presence: presenceError ? { sessions: [], error: presenceError } : presence,
    virtualGui: {
      guiConnections: virtualGuiError ? null : guiCounts.total,
      total: virtualGuiError ? null : guiCounts.total,
      userGui: virtualGuiError ? null : guiCounts.userGui,
      virtualGui: virtualGuiError ? null : guiCounts.virtualGui,
      ...(virtualGuiError ? { error: virtualGuiError } : {}),
      ...guiCapabilities,
    },
    channel,
    lease: leaseError ? null : lease,
    render,
    jobs: jobsError ? { running: null, error: jobsError } : { running: running ?? 0 },
    backend: { pid: process.pid, uptimeMs: now - stats.startedAt },
    diagnostics: {
      degraded: errors.length > 0,
      errors,
      ...(leaseError ? { leaseError } : {}),
    },
  }
}

function readHostRender(E: HostRoutesDeps, errors: string[]): unknown {
  return safeSection(
    errors,
    'render',
    () => {
      const g = E.engine.renderFlag() as {
        present?: unknown
        stale?: unknown
        ageMs?: unknown
        info?: unknown
      } | null
      if (g && g.present)
        return {
          busy: !g.stale,
          ageMs: g.ageMs as number | null,
          scene: (g.info as Record<string, unknown> | null)?.['scene'] || null,
        }
      return defaultHostRender
    },
    (e) => ({ ...defaultHostRender, error: hostErrorText(e) }),
  )
}

export function hostStateView(E: HostRoutesDeps): Record<string, unknown> {
  const { engine, stats } = E
  const now = Date.now()
  const age = (t: unknown): number | null => (typeof t === 'number' && t ? now - t : null)
  const errors: string[] = []
  let metricsFailed = false
  const m = safeSection(
    errors,
    'metrics',
    () => (engine.metrics() || {}) as Record<string, unknown>,
    () => {
      metricsFailed = true
      return {}
    },
  )
  const render = readHostRender(E, errors)
  let jobsError: string | undefined
  let running: number | null = null
  try {
    running = E.jobQueue.list().filter((j) => j && j.state === 'running').length
  } catch (e) {
    errors.push('jobs: ' + hostErrorText(e))
    jobsError = hostErrorText(e)
  }
  let virtualGuiError: string | undefined
  const gui = safeSection(
    errors,
    'virtualGui',
    () => {
      const registry = E.sessionRegistry
      if (!registry)
        return {
          counts: { total: 0, userGui: 0, virtualGui: 0 },
          capabilities: {} as Record<string, unknown>,
        }
      const counts =
        typeof registry.guiConnectionCounts === 'function'
          ? registry.guiConnectionCounts()
          : { total: registry.guiConnections(), userGui: registry.guiConnections(), virtualGui: 0 }
      const capabilities = registry.display()
      const prerequisites = Array.isArray(capabilities.prerequisites)
        ? capabilities.prerequisites
        : []
      const missingRequired = prerequisites
        .filter((row) => row && row.ok !== true && row.optional !== true)
        .map((row) => row.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
      return {
        counts,
        capabilities: {
          enabled: capabilities.enabled,
          ready: capabilities.ready,
          missing: capabilities.missing,
          missingRequired,
          reason: capabilities.reason,
        },
      }
    },
    (e) => {
      virtualGuiError = hostErrorText(e)
      return { counts: { total: 0, userGui: 0, virtualGui: 0 }, capabilities: {} }
    },
  )
  let presenceError: string | undefined
  const presence = safeSection(
    errors,
    'presence',
    () => ({
      sessions: (E.sessionRegistry ? E.sessionRegistry.list() : []).map((row) => ({
        id: row.id,
        kind: row.kind,
        instanceId: row.instanceId,
        status: row.status,
        lastActivityAt: row.lastActivityAt,
        notice: row.notice || null,
        agents: Array.isArray(row.agents) ? row.agents : [],
      })),
    }),
    (e) => {
      presenceError = hostErrorText(e)
      return { sessions: [], error: presenceError }
    },
  )
  let leaseError: string | undefined
  const lease = safeSection(
    errors,
    'lease',
    () => (E.leaseView ? E.leaseView() : null),
    (e) => {
      leaseError = hostErrorText(e)
      return null
    },
  )
  logHostDegraded(E, errors)
  return buildHostStateOutput({
    now,
    age,
    metrics: (m || {}) as Record<string, unknown>,
    metricsFailed,
    guiCounts: gui.counts,
    guiCapabilities: gui.capabilities,
    virtualGuiError,
    presence,
    presenceError,
    lease,
    leaseError,
    render,
    jobsError,
    running,
    errors,
    stats,
  })
}

/** 契约 §1.6 @ 提及数据源（GET /host/scene-items） */
export async function handleSceneItems(
  E: HostRoutesDeps,
  ctx: import('../context.js').RequestContext,
  respond: (code: number, obj: unknown) => void,
): Promise<void> {
  const { engine, hostErrText } = E
  let out: Record<string, unknown>
  try {
    out = (await engine.hostSceneItems({
      q: ctx.url.searchParams.get('q') || '',
      limit: clampItemsLimit(ctx.url.searchParams.get('limit')),
    })) as Record<string, unknown>
  } catch (e) {
    E.stats.lastError = hostErrText(e)
    respond(502, { ok: false, error: hostErrText(e) })
    return
  }
  respond(200, {
    ok: true,
    objects: out.objects || [],
    materials: out.materials || [],
    collections: out.collections || [],
  })
}
