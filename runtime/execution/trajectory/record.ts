// 轨迹记录器
import path from 'node:path'
import fs from 'node:fs'
import {
  normalizeObservationContext,
  snapshotObservationContext,
} from '#shared/observability/context.js'
import type { ObservationContext } from '#shared/observability/types.js'
import { redactText } from '#shared/observability/redact.js'

export interface TrajWriteDeps {
  TRAJ_OFF: boolean
  TRAJ_DIR: string
  TRAJ_FULL: boolean
  TRAJ_MAX_BYTES: number
  now?: () => number
  onFailure?: (info: {
    message: string
    at: number
    route: string
    op: unknown
    context: ObservationContext
  }) => void
  logger?: {
    error: (event: string, fields?: Record<string, unknown>) => void
  }
}

export interface TrajectoryStatus {
  failures: number
  writeFailures: number
  lastError: string | null
  lastErrorAt: number | null
}

function trajShortHash(s: string): string {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(16).padStart(8, '0')
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function pickContext(extra: unknown): ObservationContext {
  const picked: ObservationContext = {}
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return picked
  const record = extra as Record<string, unknown>
  for (const key of [
    'requestId',
    'addonRequestId',
    'jobId',
    'instanceId',
    'hostId',
    'sessionId',
    'agentId',
    'agentRole',
    'parentAgentId',
    'callId',
    'turnId',
  ] as const) {
    const value = stringField(record[key])
    if (value) picked[key] = value
  }
  return picked
}

function safeSerialize(args: unknown): string {
  if (args === undefined || args === null) return ''
  if (typeof args === 'string') return args
  try {
    return JSON.stringify(args) ?? ''
  } catch {
    return String(args)
  }
}

function reportFailure(
  deps: TrajWriteDeps,
  error: unknown,
  route: string,
  op: unknown,
  context: ObservationContext,
): void {
  const at = deps.now ? deps.now() : Date.now()
  const message = redactText(error instanceof Error ? error.message : String(error)).slice(0, 512)
  try {
    deps.onFailure?.({ message, at, route, op, context })
  } catch {
    /* failure hooks must not affect tools */
  }
  try {
    deps.logger?.error('trajectory_write_failed', {
      errorCode: 'trajectory_write_failed',
      message,
      route,
      op: op === undefined || op === null ? null : String(op).slice(0, 120),
      at,
      ...context,
    })
  } catch {
    /* logging must never change the tool result */
  }
}

export function trajRecord(
  deps: TrajWriteDeps,
  route: string,
  op: unknown,
  args: unknown,
  ms: number,
  ok: unknown,
  err: unknown,
  extra: unknown,
): void {
  if (deps.TRAJ_OFF) return
  const context = normalizeObservationContext({
    ...(snapshotObservationContext() || {}),
    ...pickContext(extra),
  })
  // v0.9.6：加 family / args_keys / hint_shown —— 用来做"家族覆盖率"和"意图→工具"周报。
  // family 只对 plan 路由有意义（frame 的 "op" 其实是尺寸、act 的 "op" 是代码片段，切出来是噪声）。
  const fam = route === 'plan' && op ? String(op).split('_')[0] : null
  try {
    fs.mkdirSync(deps.TRAJ_DIR, { recursive: true })
    const d = new Date(deps.now ? deps.now() : Date.now())
    const key =
      String(d.getFullYear()) +
      String(d.getMonth() + 1).padStart(2, '0') +
      String(d.getDate()).padStart(2, '0')
    const f = path.join(deps.TRAJ_DIR, 'blender_rt-' + key + '.jsonl')
    try {
      const st = fs.statSync(f)
      if (st.size > deps.TRAJ_MAX_BYTES)
        fs.renameSync(
          f,
          path.join(
            deps.TRAJ_DIR,
            'blender_rt-' + key + '-' + String(deps.now ? deps.now() : Date.now()) + '.jsonl',
          ),
        )
    } catch (e) {
      /* 首次写 */
    }
    const rawArgs = safeSerialize(args)
    const redacted = redactText(rawArgs)
    const limit = deps.TRAJ_FULL ? 8000 : 300
    const clipped = redacted.length > limit
    const head = clipped ? redacted.slice(0, limit) : redacted
    const extraObj =
      extra !== null && typeof extra === 'object' ? (extra as Record<string, unknown>) : null
    const row: Record<string, unknown> = {
      t: d.toISOString(),
      route: route,
      op: op === undefined || op === null ? null : String(op),
      ms: ms,
      ok: !!ok,
      err: err ? redactText(String(err)).slice(0, 300) : null,
      args_bytes: rawArgs.length,
      args_digest: trajShortHash(rawArgs),
      args_head: head ? head : null,
      family: fam,
      args_keys:
        args && typeof args === 'object' && !Array.isArray(args)
          ? Object.keys(args).slice(0, 20)
          : null,
      hint_shown: !!(extraObj && extraObj.hint_shown),
      requestId: context.requestId ?? null,
      addonRequestId: context.addonRequestId ?? null,
      jobId: context.jobId ?? null,
      instanceId: context.instanceId ?? null,
      ...(context.hostId ? { hostId: context.hostId } : {}),
      ...(context.sessionId ? { sessionId: context.sessionId } : {}),
      ...(context.agentId ? { agentId: context.agentId } : {}),
      ...(context.agentRole ? { agentRole: context.agentRole } : {}),
      ...(context.parentAgentId ? { parentAgentId: context.parentAgentId } : {}),
      ...(context.callId ? { callId: context.callId } : {}),
      ...(context.turnId ? { turnId: context.turnId } : {}),
      ...(clipped
        ? { args_truncated: true, truncatedFields: ['args_head'], log_payload_truncated: true }
        : {}),
    }
    fs.appendFileSync(f, JSON.stringify(row) + String.fromCharCode(10), 'utf8')
  } catch (e) {
    reportFailure(deps, e, route, op, context)
  }
}
