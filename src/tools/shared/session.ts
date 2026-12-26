/**
 * Shared plumbing for the six model tools (3.1).
 *
 * Every tool that needs a GUI session asks the same questions: which sessions
 * exist, is one ready, and how does a Gateway availability failure become a
 * tool result with the four-question envelope (stage / root cause / fix /
 * fallback)? Keeping that in one module stops the six tools from growing six
 * slightly different session gates.
 */
import type { AvailabilityStage } from '../../contracts/availability.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'
import { execCaller, execSignal } from '../../host/exec-context.js'
import { currentRemoteSessions, remoteCaller } from '../../host/remote-sessions.js'
import { asRecord, isRecord, text } from '../../contracts/dynamic.js'
import { gatewayPost } from '../../gateway-client/index.js'
import { isFailureCode } from '#shared/protocol/failure.js'
import { toolError } from '../errors.js'
import type { ToolFailure } from '../errors.js'

export type SessionRow = Record<string, unknown>

export interface SessionList {
  ok: true
  sessions: SessionRow[]
  /** Ready addon instances, including explicit sessions not attached to a caller yet. */
  instances: SessionRow[]
}

export interface SessionListFailure {
  ok: false
  failure: ToolFailure
}

/** POST /lease { action, ... } — the Gateway route is the session transport. */
export async function sessionAction(
  binding: GatewayBinding,
  action: string,
  payload: Record<string, unknown> = {},
  timeoutMs = 20000,
): Promise<Record<string, unknown>> {
  try {
    return await gatewayPost(binding.client, '/lease', { action, ...payload }, timeoutMs)
  } catch (e) {
    return {
      ok: false,
      code: 'gateway_unreachable',
      stage: 'transport',
      root_cause: 'Gateway 不可达 · ' + text(e),
      fix:
        '确认 DSH 插件已启动本地 Gateway（127.0.0.1:' +
        String(binding.endpoint().port) +
        '）；Gateway 由宿主管理，不要启动第二个 Blender 进程。',
      evidence: { action },
    }
  }
}

/** Map one Gateway availability failure body to the tool error channel. */
export function gatewayFailure(body: Record<string, unknown>, what: string): ToolFailure {
  const candidate = String(body.code || body.error || '')
  const code = isFailureCode(candidate) ? candidate : 'backend_error'
  const stage = typeof body.stage === 'string' ? (body.stage as AvailabilityStage) : undefined
  const root = String(body.root_cause || body.error || what + ' 失败')
  const fix = String(body.fix || body.hint || '会话或 Gateway 状态变化后重试')
  const evidence = isRecord(body.evidence) ? JSON.stringify(body.evidence) : undefined
  return toolError(
    code,
    { message: what + ' 失败 · ' + root, next_action: fix, detail: evidence },
    stage,
  )
}

export function isFailureBody(body: Record<string, unknown>): boolean {
  return body.ok === false
}

/** Visible sessions for this caller. */
export async function listSessions(
  binding: GatewayBinding,
): Promise<SessionList | SessionListFailure> {
  const r = await sessionAction(binding, 'list')
  if (r.ok !== true) return { ok: false, failure: gatewayFailure(r, 'session list') }
  const rows = Array.isArray(r.sessions) ? r.sessions : []
  const instances = Array.isArray(r.instances) ? r.instances : []
  return {
    ok: true,
    sessions: rows.filter(isRecord).map(asRecord),
    instances: instances.filter(isRecord).map(asRecord),
  }
}

/** Ready rows with a connected addon instance, optionally restricted to a kind. */
export function readyRows(sessions: SessionRow[], kind?: string): SessionRow[] {
  const ready = sessions.filter(
    (s) => String(s.status || '') === 'ready' && !!String(s.instanceId || ''),
  )
  return kind ? ready.filter((s) => String(s.kind || '') === kind) : ready
}

/** One ready row, optionally the explicitly requested session id. */
export function readyRow(
  sessions: SessionRow[],
  kind?: string,
  sessionId?: string,
): SessionRow | null {
  const rows = readyRows(sessions, kind)
  if (sessionId) return rows.find((s) => String(s.id || '') === sessionId) ?? null
  return (
    rows.find((s) => String(s.kind || '') === 'user-gui') ??
    rows.find((s) => String(s.kind || '') === 'virtual-gui') ??
    rows[0] ??
    null
  )
}

/**
 * Decision-required failure used when an executing tool has no ready GUI
 * session. It must never spawn Blender; it names the two explicit choices the
 * user can take (attach an open Blender, or ask a human to allow a virtual-gui).
 */
export function sessionRequiredFailure(detail?: string): ToolFailure {
  const choices = [
    {
      action: 'attach',
      tool: 'blender_session',
      summary: '在 Blender 里打开 GUI，然后在 N 面板点 Connect，再 blender_session action=attach',
    },
    {
      action: 'start',
      tool: 'blender_session',
      kind: 'virtual-gui',
      summary: '由用户在 Blender Presence 面板允许后启动 virtual-gui（默认不允许）',
    },
  ]
  return toolError(
    'session_required',
    {
      message: 'Blender 未附着：没有 ready 的 GUI 会话（不会自动启动本地 Blender 或转 headless）',
      next_action:
        '先让用户打开 Blender 并连接（blender_session action=attach），或经用户同意启动 virtual-gui（blender_session action=start kind=virtual-gui）。',
      detail: JSON.stringify({ choices, detail: detail || null }),
    },
    'session',
  )
}

export interface ReadySession {
  ok: true
  session: SessionRow
  instanceId: string
}

export interface NoReadySession {
  ok: false
  failure: ToolFailure
}

const REMOTE_ATTACH_WAIT_MS = 180_000
const REMOTE_ATTACH_POLL_MS = 1000

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('operation aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('operation aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function touchRemote(instanceId: string): void {
  if (!instanceId) return
  void currentRemoteSessions()?.touch(instanceId)
}

async function waitForRemoteAttach(
  binding: GatewayBinding,
  instanceId: string,
): Promise<ReadySession | NoReadySession> {
  const signal = execSignal()
  const deadline = Date.now() + REMOTE_ATTACH_WAIT_MS
  let failureCode: string | undefined
  for (;;) {
    if (signal?.aborted) throw signal.reason ?? new Error('operation aborted')
    const response = await sessionAction(
      binding,
      'attach',
      { instanceId, kind: 'user-gui' },
      20_000,
    )
    if (response.ok === true && isRecord(response.session)) {
      return {
        ok: true,
        session: asRecord(response.session),
        instanceId: String((response.session as Record<string, unknown>).instanceId || instanceId),
      }
    }
    if (isFailureBody(response)) {
      const code = String(response.code || response.error || '')
      failureCode = code
      if (code && code !== 'session_unavailable' && code !== 'session_not_found') {
        return { ok: false, failure: gatewayFailure(response, 'remote session attach') }
      }
    }
    if (Date.now() >= deadline) break
    await sleep(REMOTE_ATTACH_POLL_MS, signal)
  }
  const code = failureCode || 'timeout'
  return {
    ok: false,
    failure: sessionRequiredFailure('remote session did not become ready: ' + code),
  }
}

async function autoStartRemoteSession(
  binding: GatewayBinding,
  kind?: string,
  sessionId?: string,
): Promise<ReadySession | NoReadySession | null> {
  if (sessionId) return null
  if (kind !== undefined && kind !== 'user-gui') return null
  const registry = currentRemoteSessions()
  if (!registry || registry.providerIds().length === 0) return null
  const caller = remoteCaller(execCaller())
  if (!caller || caller.role !== 'main') return null
  const ensured = await registry.ensure(caller)
  if (!ensured.ok) {
    if (ensured.code === 'no_provider') return null
    return { ok: false, failure: sessionRequiredFailure(ensured.message) }
  }
  const ready = await waitForRemoteAttach(binding, ensured.session.instanceId)
  if (ready.ok) await registry.touch(ensured.session.instanceId)
  return ready
}

function sessionChoice(row: SessionRow): string {
  const id = text(row.id) || 'user-gui:' + text(row.instanceId)
  return (
    id +
    ' · ' +
    text(row.kind || 'user-gui') +
    ' · instance=' +
    text(row.instanceId || '-') +
    (text(row.targetId) ? ' · target=' + text(row.targetId) : '')
  )
}

function rowAliases(row: SessionRow): string[] {
  const values: string[] = []
  for (const key of ['id', 'instanceId', 'targetId']) {
    const value = String(row[key] || '')
    if (value) values.push(value)
  }
  return values
}

function matchesAlias(row: SessionRow, wanted: string): boolean {
  return rowAliases(row).includes(wanted)
}

function readyUnattachedInstances(instances: SessionRow[], rows: SessionRow[]): SessionRow[] {
  const attached = new Set(rows.map((row) => String(row.instanceId || '')).filter(Boolean))
  return instances.filter((instance) => {
    if (instance.ready !== true) return false
    const kind = String(instance.kind || 'user-gui')
    if (kind !== 'user-gui') return false
    const id = String(instance.instanceId || '')
    return !!id && !attached.has(id)
  })
}

async function attachInstance(
  binding: GatewayBinding,
  instanceId: string,
): Promise<ReadySession | NoReadySession> {
  const response = await sessionAction(
    binding,
    'attach',
    { instanceId, kind: 'user-gui' },
    20_000,
  )
  if (response.ok === true && isRecord(response.session)) {
    const row = asRecord(response.session)
    return {
      ok: true,
      session: row,
      instanceId: String(row.instanceId || instanceId),
    }
  }
  if (isFailureBody(response)) {
    return { ok: false, failure: gatewayFailure(response, 'remote session attach') }
  }
  return {
    ok: false,
    failure: sessionRequiredFailure('remote session attach returned no session'),
  }
}

/**
 * Resolve the ready GUI session for a session-bound tool call.
 *
 * A caller that names a session gets exactly that session. Without a name,
 * multiple ready sessions are an error rather than a silent first-row pick:
 * the Gateway already refuses to guess between addon instances, and the host
 * must not reintroduce that guess one layer up.
 */
export async function requireReadySession(
  binding: GatewayBinding,
  kind?: string,
  sessionId?: string,
): Promise<ReadySession | NoReadySession> {
  const listed = await listSessions(binding)
  if (!listed.ok) return listed
  const rows = readyRows(listed.sessions, kind)
  const unattached = readyUnattachedInstances(listed.instances, rows)

  if (sessionId) {
    const wanted = String(sessionId)
    const row = rows.find((s) => matchesAlias(s, wanted))
    if (row) {
      const instanceId = String(row.instanceId || '')
      touchRemote(instanceId)
      return { ok: true, session: row, instanceId }
    }
    const instance = unattached.find((s) => matchesAlias(s, wanted))
    if (instance) {
      const instanceId = String(instance.instanceId || '')
      const attached = await attachInstance(binding, instanceId)
      if (attached.ok) touchRemote(attached.instanceId)
      return attached
    }
    const any = listed.sessions.find((s) => matchesAlias(s, wanted))
    if (!any)
      return {
        ok: false,
        failure: toolError('session_not_found', {
          message: '会话不存在：' + wanted,
          next_action:
            'blender_session action=list 查看当前会话 id / instanceId / targetId，再指定 session_id；单实例可省略。',
        }),
      }
    return {
      ok: false,
      failure: toolError('session_not_ready', {
        message: '会话未就绪：' + sessionChoice(any),
        next_action:
          '在 Blender N 面板重新 Connect，或 blender_session action=status 确认实例已连接后重试。',
      }),
    }
  }

  if (!rows.length) {
    // An explicit session may already be connected without a caller claim.
    // Attach it instead of auto-starting a second Pod.
    if (unattached.length === 1) {
      const instanceId = String(unattached[0]!.instanceId || '')
      const attached = await attachInstance(binding, instanceId)
      if (attached.ok) touchRemote(attached.instanceId)
      return attached
    }
    if (unattached.length > 1) {
      return {
        ok: false,
        failure: toolError('session_ambiguous', {
          message:
            '有 ' +
            String(unattached.length) +
            ' 个 ready 的 Blender 实例尚未 attach，请用 instance_id / session_id 明确选择：' +
            unattached.map(sessionChoice).join(' | '),
          next_action:
            '先 blender_session action=list 查看实例，再用 session_id=<instanceId 或 targetId> 或 blender_session action=attach instance_id=<id>。',
        }),
      }
    }
    const started = await autoStartRemoteSession(binding, kind, sessionId)
    if (started) return started
    return { ok: false, failure: sessionRequiredFailure() }
  }
  if (rows.length > 1)
    return {
      ok: false,
      failure: toolError('session_ambiguous', {
        message:
          '有 ' +
          String(rows.length) +
          ' 个 ready 的 GUI 会话，必须用 session_id 明确选择：' +
          rows.map(sessionChoice).join(' | '),
        next_action:
          '先 blender_session action=list 查看会话 id，再在调用里传 session_id=<id>；单实例可省略。',
      }),
    }
  const row = rows[0]!
  const instanceId = String(row.instanceId || '')
  touchRemote(instanceId)
  return { ok: true, session: row, instanceId }
}

/** Session id used by mutating routes (txn/py/view) for ownership + scope checks. */
export function sessionIdOf(row: SessionRow): string {
  return String(row.id || '')
}

/**
 * Best-effort presence publication after a successful see/frame. Presence is
 * read-only data; a failure here must never turn a good frame into an error.
 */
export async function publishView(
  binding: GatewayBinding,
  sessionId: string,
  view: Record<string, unknown>,
): Promise<void> {
  if (!sessionId) return
  try {
    await sessionAction(binding, 'update_view', { sessionId, view }, 5000)
  } catch {
    /* presence is observational */
  }
}
/** Best-effort transient notice (full-window capture). Never throws. */
export async function publishNotice(
  binding: GatewayBinding,
  sessionId: string,
  text: string,
): Promise<void> {
  if (!sessionId) return
  try {
    await sessionAction(binding, 'presence_notice', { sessionId, text }, 5000)
  } catch {
    /* notice is observational */
  }
}
