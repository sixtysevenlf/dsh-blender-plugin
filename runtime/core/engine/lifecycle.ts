// engine 生命周期：指标 / addon.send 包装
import { gatewayInstances } from '../../transport/addon-ws.js'
import { classifyAddonFailure } from '../../transport/addon-errors.js'
import { snapshotObservationContext } from '#shared/observability/context.js'
import type { EventLogger } from '#shared/observability/types.js'
import { errorMessage } from '../json.js'
import type { EngineMetrics } from './index.js'
import type { AddonClient as AddonClientType } from '../../transport/probes.js'
import type { GatewayMetrics } from '../observability/metrics.js'
import type { BpyEvidenceCache } from '../observability/bpy-evidence.js'

export interface RenderFlagView {
  present: boolean
  stale: boolean
  ageMs: number | null
  info: Record<string, unknown> | null
}

export const MAIN_THREAD_CMDS = new Set<string>([
  'execute_code',
  'get_scene_info',
  'get_object_info',
  'get_viewport_screenshot',
  'describe_node_type',
  'bpy_api_lookup',
  'get_activity_state',
  'get_selection',
  'send_selection_to_dsh',
])

export function createEngineMetrics(): EngineMetrics {
  const metrics: EngineMetrics = {
    calls: 0,
    errors: 0,
    timeouts: 0,
    inflight: 0,
    lastCmd: null,
    lastCmdAt: null,
    lastOkAt: null,
    lastError: null,
    lastDiagnosis: null,
    views: 0,
    headlessRuns: 0,
    lastHeadlessMs: null,
    workerStarts: 0,
    workerExecs: 0,
    lastErrorAt: null,
    aiPausedAt: null,
    lastOutcome: null,
    lastRequestId: null,
    lastAddonRequestId: null,
    lastInstanceId: null,
    inflightRecords: [],
  }
  return metrics
}

function renderBusyError(
  g: RenderFlagView,
  metrics: EngineMetrics,
): Error & {
  renderBusy?: boolean
  renderGuard?: unknown
  diagnosis?: unknown
  kind?: string
} {
  metrics.errors++
  const msg =
    'BUSY_RENDER：Blender 正在渲染（' +
    String(Math.round((g.ageMs || 0) / 1000)) +
    ' s，scene=' +
    String((g.info && g.info.scene) || '?') +
    '）—— 主线程命令会排队到超时；' +
    '用 blender_op(op="render_wait") 等它，或等渲染完再发（长渲染建议一开始就走 blender_run）'
  metrics.lastError = msg
  const e = new Error(msg) as Error & {
    renderBusy?: boolean
    renderGuard?: unknown
    diagnosis?: unknown
    kind?: string
  }
  e.renderBusy = true
  e.renderGuard = g
  return e
}

/**
 * Gateway transport failures stay structured and cheap: never run the legacy
 * 9876 TCP diagnosis from a 3.1 Gateway path (it would add ~2.5s and report the
 * wrong layer). The doctor rebuilds the authoritative diagnosis from the same
 * instance registry.
 */
function gatewayTransportDiagnosis(
  addon: AddonClientType,
  e: unknown,
): Record<string, unknown> | null {
  const instances = gatewayInstances(addon)
  if (!instances) return null
  const ready = instances.filter((x) => x.ready)
  const err = errorMessage(e)
  if (ready.length === 0) {
    return {
      kind: 'addon-unreachable',
      stage: 'transport',
      connected: false,
      tcp: false,
      ready_instances: 0,
      instances: instances.map((x) => x.instanceId),
      error: err,
      summary:
        'Gateway 在，但没有 Blender addon 连接到 Gateway —— Blender 未启动、扩展未启用/未连接，或仍在握手。',
      fix: '启动 Blender 4.2.10 LTS，在 3D 视图 N 面板启用「DSH Blender Bridge」2.2.0（protocol 13）；确认扩展显示已连接 Gateway。纯渲染/批处理可改用 blender_run。',
      hint: 'Gateway /health 只证明 Gateway 进程存活，不代表 blender/addon/bpy 可用。',
    }
  }
  return {
    kind: 'addon-transport-error',
    stage: 'transport',
    connected: true,
    tcp: true,
    ready_instances: ready.length,
    instances: ready.map((x) => x.instanceId),
    error: err,
    summary: 'Gateway 在、addon 控制连接在，但这次请求在传输层失败：' + err,
    fix: '用 blender_session(op="doctor") 复核实例状态；gateway 端口或实例重连问题先看 Gateway 日志与占用。',
    hint: '不要把它归成主线程忙；传输层错误来自 Gateway Addon 通道本身。',
  }
}

interface AddonSendIds {
  requestId: string | null
  addonRequestId: string | null
  instanceId: string | null
}

function addonSendIds(
  error: unknown,
  opts: { instanceId?: string } | undefined,
  observation: ReturnType<typeof snapshotObservationContext>,
): AddonSendIds {
  const structured = error as {
    requestId?: unknown
    addonRequestId?: unknown
    instanceId?: unknown
    instanceIds?: unknown
  }
  const requestId =
    typeof structured?.requestId === 'string'
      ? structured.requestId
      : (observation?.requestId ?? null)
  const addonRequestId =
    typeof structured?.addonRequestId === 'string' ? structured.addonRequestId : null
  const instanceId =
    typeof structured?.instanceId === 'string'
      ? structured.instanceId
      : opts?.instanceId
        ? opts.instanceId
        : Array.isArray(structured?.instanceIds) && typeof structured.instanceIds[0] === 'string'
          ? structured.instanceIds[0]
          : null
  return { requestId, addonRequestId, instanceId }
}

function addonInstanceId(
  addon: AddonClientType,
  opts: { instanceId?: string } | undefined,
  observation: ReturnType<typeof snapshotObservationContext>,
): string {
  if (typeof opts?.instanceId === 'string' && opts.instanceId) return opts.instanceId
  if (typeof observation?.instanceId === 'string' && observation.instanceId)
    return observation.instanceId
  const instances = gatewayInstances(addon)
  const ready = instances?.find((x) => x.ready)
  return ready?.instanceId || 'unknown'
}

function logAddonRequestCompleted(
  logger: EventLogger | undefined,
  type: string,
  durationMs: number,
  observation: ReturnType<typeof snapshotObservationContext>,
  instanceId: string | undefined,
): void {
  try {
    logger?.debug('addon_request_completed', {
      type,
      outcome: 'success',
      durationMs,
      ...(observation?.requestId ? { requestId: observation.requestId } : {}),
      ...(instanceId ? { instanceId } : {}),
    })
  } catch {
    /* logging must not break requests */
  }
}

function recordAddonSendFailure(
  addon: AddonClientType,
  metrics: EngineMetrics,
  error: unknown,
  type: string,
  opts: { instanceId?: string } | undefined,
  observation: ReturnType<typeof snapshotObservationContext>,
  now: () => number,
  startedAt: number,
  logger: EventLogger | undefined,
  gatewayMetrics?: GatewayMetrics,
  bpyEvidence?: BpyEvidenceCache,
  instanceId?: string,
): Error {
  const message = errorMessage(error)
  const at = now()
  metrics.errors++
  metrics.lastError = message
  metrics.lastErrorAt = at
  const structured = error as {
    code?: unknown
    stage?: unknown
    retryable?: unknown
    renderBusy?: boolean
    renderGuard?: unknown
    diagnosis?: unknown
    kind?: string
  }
  const failureCode = structured?.code
  const failureStage = structured?.stage
  const ids = addonSendIds(error, opts, observation)
  metrics.lastRequestId = ids.requestId
  metrics.lastAddonRequestId = ids.addonRequestId
  metrics.lastInstanceId = ids.instanceId
  if (failureCode === 'human_paused') metrics.aiPausedAt = at
  const classification = classifyAddonFailure(error)
  if (gatewayMetrics) {
    const code = typeof failureCode === 'string' ? failureCode : ''
    const outcome =
      classification.kind === 'timeout'
        ? 'timeout'
        : classification.transport
          ? code.includes('invalid') || code.includes('response')
            ? 'invalid_response'
            : code.includes('disconnect') ||
                code.includes('connection') ||
                code.includes('no_addon') ||
                code.includes('handshake')
              ? 'disconnected'
              : 'transport_error'
          : 'business_error'
    try {
      gatewayMetrics.recordAddon({ outcome, durationMs: Math.max(0, at - startedAt) })
    } catch {
      /* metrics must not mask the request failure */
    }
  }
  if (bpyEvidence) {
    try {
      if (classification.transport)
        bpyEvidence.clear(instanceId && instanceId !== 'unknown' ? instanceId : undefined)
      else
        bpyEvidence.finish(instanceId || 'unknown', {
          ok: false,
          source: 'engine',
          ...(typeof failureCode === 'string' ? { errorCode: failureCode } : {}),
          error: message.slice(0, 300),
        })
    } catch {
      /* evidence must not mask errors */
    }
  }
  if (classification.transport) metrics.timeouts++
  metrics.lastOutcome =
    classification.kind === 'timeout'
      ? 'timeout'
      : classification.transport
        ? 'transport_error'
        : 'business_error'
  const err = error as Error & {
    renderBusy?: boolean
    renderGuard?: unknown
    diagnosis?: unknown
    kind?: string
  }
  if (classification.transport) {
    try {
      err.diagnosis = gatewayTransportDiagnosis(addon, error)
      metrics.lastDiagnosis = err.diagnosis
    } catch {
      /* diagnosis failure must not hide the original error */
    }
  } else {
    err.kind = 'execution'
  }
  try {
    const fields: Record<string, unknown> = {
      type,
      outcome: classification.kind,
      errorCode: typeof failureCode === 'string' ? failureCode : 'unknown',
      stage: typeof failureStage === 'string' ? failureStage : classification.stage,
      retryable: classification.retryable,
      message: message.slice(0, 512),
      durationMs: Math.max(0, at - startedAt),
      ...(ids.requestId ? { requestId: ids.requestId } : {}),
      ...(ids.addonRequestId ? { addonRequestId: ids.addonRequestId } : {}),
      ...(ids.instanceId ? { instanceId: ids.instanceId } : {}),
    }
    if (classification.transport) logger?.error('addon_request_failed', fields)
    else logger?.warn('addon_request_failed', fields)
  } catch {
    /* logging must not break requests */
  }
  return err
}

function makeInflightRecord(
  type: string,
  observation: { requestId?: unknown } | null | undefined,
  instanceId: string,
  startedAt: number,
  timeout: number,
): Record<string, unknown> {
  return {
    type,
    requestId: observation?.requestId ?? null,
    addonRequestId: null,
    instanceId,
    startedAt,
    timeoutMs: timeout,
    deadline: startedAt + timeout,
  }
}

function removeInflightRecord(metrics: EngineMetrics, record: Record<string, unknown>): void {
  if (!Array.isArray(metrics.inflightRecords)) return
  const idx = metrics.inflightRecords.indexOf(record)
  if (idx >= 0) metrics.inflightRecords.splice(idx, 1)
}

export function installAddonSend(
  addon: AddonClientType,
  metrics: EngineMetrics,
  readRenderFlag: () => RenderFlagView,
  logger?: EventLogger,
  clock?: () => number,
  gatewayMetrics?: GatewayMetrics,
  bpyEvidence?: BpyEvidenceCache,
): void {
  const rawSend = addon.send.bind(addon)
  const now = (): number => {
    try {
      return clock ? clock() : Date.now()
    } catch {
      return Date.now()
    }
  }
  addon.send = async (
    type: string,
    params: Record<string, unknown> = {},
    timeoutMs?: number,
    opts?: { instanceId?: string; noMark?: boolean },
  ) => {
    if (MAIN_THREAD_CMDS.has(String(type))) {
      const g = readRenderFlag()
      if (g.present && !g.stale) throw renderBusyError(g, metrics)
    }
    const startedAt = now()
    const observation = snapshotObservationContext()
    metrics.calls++
    metrics.inflight++
    metrics.lastCmd = type
    metrics.lastCmdAt = startedAt
    const instanceId = addonInstanceId(addon, opts, observation)
    const timeout = Math.max(1, Number(timeoutMs) || 120000)
    const inflightRecord = makeInflightRecord(type, observation, instanceId, startedAt, timeout)
    if (Array.isArray(metrics.inflightRecords)) metrics.inflightRecords.push(inflightRecord)
    try {
      gatewayMetrics?.addonBegin()
    } catch {
      /* ignore */
    }
    try {
      bpyEvidence?.begin(instanceId, { source: 'engine' })
    } catch {
      /* ignore */
    }
    try {
      const result = await rawSend(type, params, timeoutMs, opts)
      try {
        gatewayMetrics?.recordAddon({
          outcome: 'success',
          durationMs: Math.max(0, now() - startedAt),
        })
      } catch {
        /* ignore */
      }
      try {
        const failed =
          result !== null &&
          typeof result === 'object' &&
          !Array.isArray(result) &&
          (result as { ok?: unknown }).ok === false
        if (failed)
          bpyEvidence?.finish(instanceId, {
            ok: false,
            source: 'engine',
            error: 'addon returned ok=false',
          })
        else bpyEvidence?.finish(instanceId, { ok: true, source: 'engine' })
      } catch {
        /* ignore */
      }
      metrics.lastOkAt = now()
      metrics.lastOutcome = 'success'
      metrics.lastRequestId = observation?.requestId ?? null
      metrics.lastAddonRequestId = null
      metrics.lastInstanceId = opts?.instanceId ?? null
      metrics.aiPausedAt = null
      logAddonRequestCompleted(
        logger,
        type,
        Math.max(0, now() - startedAt),
        observation,
        opts?.instanceId,
      )
      return result
    } catch (error) {
      throw recordAddonSendFailure(
        addon,
        metrics,
        error,
        type,
        opts,
        observation,
        now,
        startedAt,
        logger,
        gatewayMetrics,
        bpyEvidence,
        instanceId,
      )
    } finally {
      metrics.inflight--
      removeInflightRecord(metrics, inflightRecord)
      try {
        gatewayMetrics?.addonEnd()
      } catch {
        /* ignore */
      }
    }
  }
}
