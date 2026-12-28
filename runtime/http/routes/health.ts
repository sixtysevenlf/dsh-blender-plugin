import { objArg } from './deps.js'
import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { errorMessage, errorField } from '../../core/json.js'
import { legacyEnvelope } from '../legacy-envelope.js'
import { refreshQueueMetrics } from '../../core/observability/metrics-wiring.js'
import type { HealthSnapshot } from '../../core/observability/health.js'
import type { BpyEvidenceCache } from '../../core/observability/bpy-evidence.js'
// HTTP 路由 /health：健康/状态/医生 + 已移除面板 410
function loggerStatusOf(E: HttpRouteDeps): Record<string, unknown> | null {
  try {
    const logger = E.events as { status?: () => unknown } | undefined
    const status = logger && typeof logger.status === 'function' ? logger.status() : null
    return status && typeof status === 'object' ? (status as Record<string, unknown>) : null
  } catch (e) {
    return { degraded: true, error: errorMessage(e) }
  }
}

function addonLogsOf(E: HttpRouteDeps): Array<Record<string, unknown>> {
  const gateway = (E.addonGateway ?? {}) as { instances?: unknown }
  const instances =
    gateway.instances instanceof Map
      ? Array.from(gateway.instances.values())
      : Array.isArray(gateway.instances)
        ? gateway.instances
        : []
  return (instances as Array<Record<string, unknown>>)
    .filter((view) => view && view.logState)
    .map((view) => ({
      instanceId: view.instanceId,
      ...(view.logState as Record<string, unknown>),
    }))
}

function probeInstanceId(E: HttpRouteDeps): string {
  const gateway = (E.addonGateway ?? {}) as { instances?: unknown }
  const instances =
    gateway.instances instanceof Map
      ? Array.from(gateway.instances.values())
      : Array.isArray(gateway.instances)
        ? gateway.instances
        : []
  const ready = (instances as Array<{ ready?: boolean; instanceId?: string }>).find((x) => x.ready)
  return ready?.instanceId || 'unknown'
}

function recordStatusProbe(
  E: HttpRouteDeps,
  status: Record<string, unknown>,
  cache?: BpyEvidenceCache,
): void {
  if (!cache) return
  try {
    const instanceId = probeInstanceId(E)
    const addonError = status.addonError
    if (addonError) {
      cache.finish(instanceId, {
        ok: false,
        source: 'status_probe',
        error: String(addonError).slice(0, 300),
      })
    } else if (
      (status.region !== null && status.region !== undefined) ||
      (status.readiness &&
        typeof status.readiness === 'object' &&
        (status.readiness as { bpy?: { ok?: unknown } }).bpy?.ok === true)
    ) {
      cache.finish(instanceId, { ok: true, source: 'status_probe' })
    }
  } catch {
    /* probe evidence must not break status */
  }
}

function recordDoctorProbe(
  E: HttpRouteDeps,
  doctor: Record<string, unknown>,
  cache?: BpyEvidenceCache,
): void {
  if (!cache) return
  try {
    const bpy = (doctor.bpy && typeof doctor.bpy === 'object' ? doctor.bpy : null) as {
      ok?: unknown
      error?: unknown
    } | null
    if (!bpy) return
    const instanceId =
      typeof doctor.instanceId === 'string' && doctor.instanceId
        ? doctor.instanceId
        : probeInstanceId(E)
    if (bpy.ok === true) cache.finish(instanceId, { ok: true, source: 'doctor_probe' })
    else
      cache.finish(instanceId, {
        ok: false,
        source: 'doctor_probe',
        error: typeof bpy.error === 'string' ? bpy.error.slice(0, 300) : undefined,
      })
  } catch {
    /* probe evidence must not break doctor */
  }
}

function diagnosticsOf(
  E: HttpRouteDeps,
  health: HealthSnapshot | null,
  metricsSnapshot: { collectedAt: string; metrics: unknown[] } | null,
  includeMetrics = true,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    ...(health ? { health } : {}),
    log: loggerStatusOf(E),
    addonLogs: addonLogsOf(E),
    storage: {
      queue: (() => {
        try {
          const q = E.jobQueue as unknown as { stats?: () => unknown } | undefined
          return q && typeof q.stats === 'function' ? q.stats() : null
        } catch (e) {
          return { error: errorMessage(e) }
        }
      })(),
    },
    trajectory: {
      status:
        (E.engine as unknown as { trajectoryStatus?: unknown })?.trajectoryStatus ??
        (E.engine as unknown as { trajectory?: { status?: unknown } })?.trajectory?.status ??
        null,
    },
  }
  if (includeMetrics && metricsSnapshot) out.metrics = metricsSnapshot
  return out
}

async function handleStatus(E: HttpRouteDeps, ctx: RequestContext): Promise<void> {
  const { engine, stats } = E
  try {
    const now = E.clock ? E.clock() : Date.now()
    refreshQueueMetrics(now)
    if (E.metrics && E.jobQueue) {
      try {
        E.metrics.refreshQueue(E.jobQueue.stats(), now)
      } catch {
        /* queue stats failure must not break status */
      }
    }
    const metricsSnapshot = E.metrics != null ? await E.metrics.snapshot(now) : null
    const s = objArg(await engine.status())
    recordStatusProbe(E, s, E.bpyEvidence)
    let health: HealthSnapshot | null = null
    try {
      health = E.health ? await E.health.snapshot({ fresh: true }) : null
    } catch {
      health = null
    }
    const m = objArg(engine.metrics())
    const legacyReadiness = objArg(s.readiness)
    ctx.json(200, {
      ok: true,
      region: s.region,
      // statusView 已经把 addon 失败收进 addonError；路由必须透出，否则
      // presenter 的 addonError / addon_unresponsive 判定在生产里是死代码。
      addonError: s.addonError || null,
      readiness: health
        ? {
            ...legacyReadiness,
            ...health,
            ...(Object.keys(legacyReadiness).length ? { legacy: legacyReadiness } : {}),
          }
        : s.readiness || null,
      ...(health
        ? {
            ready: health.ready,
            status: health.status,
            checkedAt: health.checkedAt,
            issues: health.issues,
            collectors: health.collectors,
          }
        : {}),
      plugin: s.plugin || null,
      runs: s.runs || [],
      jobs: s.jobs || [],
      ledger: s.ledger || null,
      stats: stats,
      metrics: m,
      diagnosis: m.lastError && m.lastDiagnosis ? m.lastDiagnosis : null,
      diagnostics: diagnosticsOf(E, health, metricsSnapshot, true),
    })
  } catch (e) {
    const m2 = objArg(engine.metrics())
    ctx.json(200, {
      ok: false,
      error: errorMessage(e),
      stats: stats,
      metrics: m2,
      diagnosis: errorField(e, 'diagnosis') || m2.lastDiagnosis || null,
    })
  }
}

async function handleDoctor(E: HttpRouteDeps, ctx: RequestContext): Promise<void> {
  const { describeConfig, engine, stats } = E
  try {
    const now = E.clock ? E.clock() : Date.now()
    refreshQueueMetrics(now)
    const d = objArg(await engine.doctor())
    recordDoctorProbe(E, d, E.bpyEvidence)
    let health: HealthSnapshot | null = null
    try {
      health = E.health ? await E.health.snapshot({ fresh: true }) : null
    } catch {
      health = null
    }
    const legacyReadiness = objArg(d.readiness)
    ctx.json(
      200,
      legacyEnvelope({
        ok: true,
        ...d,
        ...(health
          ? {
              ready: health.ready,
              status: health.status,
              checkedAt: health.checkedAt,
              issues: health.issues,
              collectors: health.collectors,
              readiness: {
                ...legacyReadiness,
                ...health,
                ...(Object.keys(legacyReadiness).length ? { legacy: legacyReadiness } : {}),
              },
            }
          : {}),
        diagnostics: diagnosticsOf(E, health, null, false),
        config: describeConfig({ httpPort: E.PORT }),
        metrics: engine.metrics(),
        stats: stats,
      }),
    )
  } catch (e) {
    ctx.json(200, legacyEnvelope({ ok: false, error: errorMessage(e), metrics: engine.metrics() }))
  }
}

export function createHealthRoutes(E: HttpRouteDeps) {
  const { engineProvenance, leaseView, reqCounts, rttView, stats } = E
  return {
    async health(ctx: RequestContext): Promise<void> {
      let snapshot: HealthSnapshot | null
      try {
        snapshot = E.health ? await E.health.snapshot() : null
      } catch (e) {
        snapshot = null
      }
      ctx.json(200, {
        ok: true,
        live: true,
        ...(snapshot
          ? {
              ready: snapshot.ready,
              status: snapshot.status,
              checkedAt: snapshot.checkedAt,
              readiness: snapshot,
              issues: snapshot.issues,
              collectors: snapshot.collectors,
            }
          : { ready: false, status: 'not_ready' }),
        stats: stats,
        lease: leaseView(),
        requests: Object.fromEntries(reqCounts),
        // v0.9.4：分布 + 后端自身内存。⚠ 不含 blender.exe 的 RSS ——
        // 它在 Windows 侧，取一次要起 tasklist（~百 ms 级），不该塞进健康探针的热路径。
        rtt: rttView(),
        // v0.9.6：加载版本自证（内容哈希，不是 mtime）——"要不要重启后端"在这里一眼可见。
        // 只做本地读+哈希（~0.5 ms），不 spawn 干净进程；强对拍走 /plan op=catalog args={verify:true}。
        provenance: (() => {
          try {
            return engineProvenance({})
          } catch (e) {
            return { verdict: 'unknown', error: errorMessage(e) }
          }
        })(),
        gateway: typeof E.gatewayOwner === 'function' ? (E.gatewayOwner as () => unknown)() : null,
        backend: {
          pid: process.pid,
          rssMB: Math.round(process.memoryUsage().rss / 1048576),
          uptimeMs: Date.now() - stats.startedAt,
        },
      })
      return
    },
    async gone(ctx: RequestContext): Promise<void> {
      ctx.json(410, {
        ok: false,
        error: 'gone',
        reason: '人肉视口面板（网页 UI + MJPEG 直播 + 输入注入）已移除',
        hint: '请关闭此标签页；Blender 交互改用 AI 通道：blender_see / blender_py / blender_see',
        removedAt: '2026-09-12',
      })
      return
    },
    status: (ctx: RequestContext) => handleStatus(E, ctx),
    doctor: (ctx: RequestContext) => handleDoctor(E, ctx),
  }
}
