/**
 * 3.9 建模任务只读 Host 传输：经原生 connection.rpc 独立通道提供 status/open/snapshot/changes。
 * 仅 owner 可调用；授权与能力令牌状态在 host-read-transport-state.ts；客户端契约在
 * host-read-transport-contract.ts（无 node: 依赖）。
 */
import type { HostContext } from '../../host/context.js'
import {
  isProjectionCursor,
  type ProjectionEvent,
  type ProjectionTaskNode,
  type TaskProjectionSnapshot,
} from '../tasks/projection.js'
import { readTaskProjection } from '../tasks/read-api.js'
import {
  MODELING_READ_PROTOCOL,
  MODELING_READ_RPC_CHANNEL,
  type ModelingReadCursor,
  type ModelingReadEvent,
  type ModelingReadFailure,
  type ModelingReadNode,
  type ModelingReadOpenValue,
  type ModelingReadResult,
  type ModelingReadSnapshot,
  type ModelingReadStatusValue,
  type ModelingReadUpdateValue,
} from './host-read-transport-contract.js'
import {
  addWaiter,
  callDisposer,
  createAgentDisposedListener,
  createPostExecuteListener,
  createState,
  failure,
  isAbortedPeer,
  isAbortedSignal,
  isOwnerPeer,
  isRecord,
  isValidTransportOptions,
  issueCapability,
  registerListener,
  removeWaiter,
  resolveCapability,
  resolveSessionAccess,
  selectorCapabilities,
  success,
  validId,
  wakeAll,
  type Capability,
  type InjectedServices,
  type ModelingReadTransportOptions,
  type ModelingReadTransportRegistration,
  type RpcHandler,
  type TransportState,
} from './host-read-transport-state.js'

export type { ModelingReadTransportOptions, ModelingReadTransportRegistration }

type SnapshotRead =
  { ok: true; snapshot: ModelingReadSnapshot; unchanged: boolean } | ModelingReadFailure

function mapReadFailure(code: string): ModelingReadFailure {
  if (code === 'task_not_found') return failure('task_unavailable', 'task is not available')
  if (code === 'ledger_missing') {
    return failure('session_unavailable', 'session is not available for modeling read access')
  }
  if (code === 'cursor_ahead' || code === 'invalid_cursor') {
    return failure('cursor_invalid', 'cursor is not valid')
  }
  if (code === 'ledger_busy' || code === 'ledger_unavailable' || code === 'schema_unsupported') {
    return failure('ledger_unavailable', 'ledger is not available')
  }
  return failure('unavailable', 'modeling read transport is unavailable')
}
function findNode(nodes: readonly ProjectionTaskNode[], taskId: string): ProjectionTaskNode | null {
  for (const node of nodes) {
    if (node.id === taskId) return node
    const found = findNode(node.children, taskId)
    if (found) return found
  }
  return null
}
function collectNodeIds(node: ProjectionTaskNode, out: Set<string>): void {
  out.add(node.id)
  for (const child of node.children) collectNodeIds(child, out)
}
function collectNodeResources(node: ProjectionTaskNode, out: Set<string>): void {
  for (const item of node.evidence) {
    for (const stamp of item.resources) out.add(stamp.resourceId)
  }
  for (const child of node.children) collectNodeResources(child, out)
}
function summarizeRead(
  tree: readonly ProjectionTaskNode[],
  events: readonly ProjectionEvent[],
): Record<string, number> {
  const nodes: ProjectionTaskNode[] = []
  const walk = (node: ProjectionTaskNode): void => {
    nodes.push(node)
    node.children.forEach(walk)
  }
  tree.forEach(walk)
  return {
    taskCount: nodes.length,
    doneCount: nodes.filter((node) => node.done).length,
    staleDoneCount: nodes.filter((node) => node.staleDone).length,
    blockedCount: nodes.filter((node) => node.blocked).length,
    needsRecoveryCount: nodes.filter((node) => node.needsRecovery).length,
    reopenCount: events.filter((event) => event.type === 'task/reopened').length,
  }
}
function filterSnapshotForTask(
  snapshot: TaskProjectionSnapshot,
  taskId: string | null,
): TaskProjectionSnapshot | null {
  if (taskId === null) return snapshot
  const scopedId = snapshot.scope.taskId
  if (scopedId === null) return null
  const node = findNode(snapshot.tree, scopedId)
  if (!node) return null
  const ids = new Set<string>()
  collectNodeIds(node, ids)
  const resourceIds = new Set<string>()
  collectNodeResources(node, resourceIds)
  const events = snapshot.events.filter((event) => event.taskId !== null && ids.has(event.taskId))
  const resourceRevisions = Object.fromEntries(
    Object.entries(snapshot.resourceRevisions).filter(([resourceId]) =>
      resourceIds.has(resourceId),
    ),
  )
  return {
    ...snapshot,
    roots: [node.id],
    tree: [node],
    events,
    resourceRevisions,
    summary: summarizeRead([node], events),
  }
}
function toReadSnapshot(
  snapshot: TaskProjectionSnapshot,
  taskId: string | null,
): ModelingReadSnapshot {
  const scopedTaskId = taskId === null ? null : snapshot.scope.taskId
  return {
    schemaVersion: snapshot.schemaVersion,
    scope: { taskId: scopedTaskId },
    cursor: {
      version: 1,
      seq: snapshot.cursor.seq,
      revision: snapshot.cursor.revision,
    },
    roots: snapshot.roots,
    tree: snapshot.tree as unknown as ModelingReadNode[],
    events: snapshot.events as unknown as ModelingReadEvent[],
    resourceRevisions: snapshot.resourceRevisions,
    summary: snapshot.summary,
  }
}
function readBoundSnapshot(
  state: TransportState,
  scope: { sessionId: string; taskId: string | null },
  cursor: ModelingReadCursor | undefined,
): SnapshotRead {
  const result = readTaskProjection({
    home: state.options.home,
    scope: {
      profile: state.options.profile,
      sessionId: scope.sessionId,
      rootId: scope.sessionId,
      ...(scope.taskId === null ? {} : { taskId: scope.taskId }),
    },
    ...(state.options.provider === undefined ? {} : { provider: state.options.provider }),
    ...(cursor === undefined ? {} : { cursor }),
  })
  if (!result.ok) return mapReadFailure(result.code)
  const filtered = filterSnapshotForTask(result.snapshot, scope.taskId)
  if (!filtered) return failure('task_unavailable', 'task is not available')
  return {
    ok: true,
    snapshot: toReadSnapshot(filtered, scope.taskId),
    unchanged: result.unchanged,
  }
}

function parseOpenRequest(payload: unknown): { sessionId: string; taskId?: string } | null {
  if (!isRecord(payload)) return null
  for (const key of Object.keys(payload)) {
    if (key !== 'sessionId' && key !== 'taskId') return null
  }
  if (!validId(payload.sessionId)) return null
  if (payload.taskId !== undefined && !validId(payload.taskId)) return null
  return payload.taskId === undefined
    ? { sessionId: payload.sessionId }
    : { sessionId: payload.sessionId, taskId: payload.taskId }
}
function parseTokenPayload(
  payload: unknown,
  allowed: readonly string[],
): { ok: true; value: Record<string, unknown> } | ModelingReadFailure {
  if (!isRecord(payload)) return failure('invalid_params', 'request payload is invalid')
  for (const key of Object.keys(payload)) {
    if (!allowed.includes(key)) return failure('invalid_params', 'request payload is invalid')
  }
  const token = payload.token
  if (typeof token !== 'string' || token.length === 0 || token.length > 1024) {
    return failure('invalid_params', 'request payload is invalid')
  }
  return { ok: true, value: payload }
}
function parseSnapshotRequest(
  payload: unknown,
): { ok: true; token: string; cursor?: ModelingReadCursor } | ModelingReadFailure {
  const parsed = parseTokenPayload(payload, ['token', 'cursor'])
  if (!parsed.ok) return parsed
  const cursor = parsed.value.cursor
  if (cursor !== undefined && !isProjectionCursor(cursor)) {
    return failure('cursor_invalid', 'cursor is not valid')
  }
  return cursor === undefined
    ? { ok: true, token: parsed.value.token as string }
    : { ok: true, token: parsed.value.token as string, cursor }
}
function parseChangesRequest(
  payload: unknown,
  maxWaitMs: number,
): { ok: true; token: string; cursor?: ModelingReadCursor; waitMs: number } | ModelingReadFailure {
  const parsed = parseTokenPayload(payload, ['token', 'cursor', 'waitMs'])
  if (!parsed.ok) return parsed
  const cursor = parsed.value.cursor
  if (cursor !== undefined && !isProjectionCursor(cursor)) {
    return failure('cursor_invalid', 'cursor is not valid')
  }
  const rawWait = parsed.value.waitMs
  const waitMs = rawWait === undefined ? 0 : rawWait
  if (
    typeof waitMs !== 'number' ||
    !Number.isSafeInteger(waitMs) ||
    waitMs < 0 ||
    waitMs > maxWaitMs
  ) {
    return failure('invalid_params', 'request payload is invalid')
  }
  return cursor === undefined
    ? { ok: true, token: parsed.value.token as string, waitMs }
    : { ok: true, token: parsed.value.token as string, cursor, waitMs }
}

function handleStatus(
  state: TransportState,
  payload: unknown,
): ModelingReadResult<ModelingReadStatusValue> {
  const empty =
    payload === undefined ||
    payload === null ||
    (isRecord(payload) && Object.keys(payload).length === 0)
  if (!empty) return failure('invalid_params', 'status payload must be empty')
  const caps = selectorCapabilities(state)
  return success({
    protocol: MODELING_READ_PROTOCOL,
    enabled: caps.panel,
    projection: caps.projection,
    transport: caps.transport,
    panel: caps.panel,
  })
}
async function handleOpen(
  state: TransportState,
  payload: unknown,
  peer: unknown,
): Promise<ModelingReadResult<ModelingReadOpenValue>> {
  const caps = selectorCapabilities(state)
  if (!caps.transport || !caps.projection) {
    return failure('disabled', 'modeling read transport is disabled')
  }
  const request = parseOpenRequest(payload)
  if (!request) return failure('invalid_params', 'open payload is invalid')
  const access = await resolveSessionAccess(state, request.sessionId)
  if (!access) {
    return failure('session_unavailable', 'session is not available for modeling read access')
  }
  const taskId = request.taskId ?? null
  const read = readBoundSnapshot(state, { sessionId: request.sessionId, taskId }, undefined)
  if (!read.ok) return read
  const capability = issueCapability(state, request.sessionId, taskId, access.agent, peer)
  return success({
    protocol: MODELING_READ_PROTOCOL,
    token: capability.token,
    expiresAt: capability.expiresAt,
    snapshot: read.snapshot,
  })
}
async function handleSnapshot(
  state: TransportState,
  payload: unknown,
  peer: unknown,
): Promise<ModelingReadResult<ModelingReadUpdateValue>> {
  const caps = selectorCapabilities(state)
  if (!caps.transport || !caps.projection) {
    return failure('disabled', 'modeling read transport is disabled')
  }
  const request = parseSnapshotRequest(payload)
  if (!request.ok) return request
  const resolved = await resolveCapability(state, request.token, peer)
  if (!resolved.ok) return resolved
  const capability = resolved.capability
  const read = readBoundSnapshot(
    state,
    { sessionId: capability.sessionId, taskId: capability.taskId },
    request.cursor,
  )
  if (!read.ok) return read
  return success({
    protocol: MODELING_READ_PROTOCOL,
    snapshot: read.snapshot,
    changed: request.cursor === undefined ? true : !read.unchanged,
  })
}

function waitSlice(
  state: TransportState,
  sessionId: string,
  ms: number,
  signal: unknown,
): Promise<'timeout' | 'wake' | 'abort'> {
  if (isAbortedSignal(signal)) return Promise.resolve('abort')
  return new Promise((resolve) => {
    let settled = false
    const finish = (outcome: 'timeout' | 'wake' | 'abort'): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      removeWaiter(state, sessionId, wake)
      if (signal instanceof AbortSignal) signal.removeEventListener('abort', onAbort)
      resolve(outcome)
    }
    const wake = (): void => finish('wake')
    const onAbort = (): void => finish('abort')
    const timer = setTimeout(() => finish('timeout'), Math.max(0, ms))
    addWaiter(state, sessionId, wake)
    if (signal instanceof AbortSignal) signal.addEventListener('abort', onAbort, { once: true })
  })
}
async function waitForChange(
  state: TransportState,
  capability: Capability,
  cursor: ModelingReadCursor,
  waitMs: number,
  peer: unknown,
  signal: unknown,
): Promise<ModelingReadResult<ModelingReadUpdateValue>> {
  const deadline = Date.now() + waitMs
  while (true) {
    if (state.disposed || isAbortedPeer(peer) || isAbortedSignal(signal)) {
      return failure('unavailable', 'modeling read transport is unavailable')
    }
    if (state.capabilities.get(capability.token) !== capability || capability.invalidated) {
      return failure('capability_expired', 'read capability is no longer valid')
    }
    const read = readBoundSnapshot(
      state,
      { sessionId: capability.sessionId, taskId: capability.taskId },
      cursor,
    )
    if (!read.ok) return read
    if (!read.unchanged) {
      return success({
        protocol: MODELING_READ_PROTOCOL,
        snapshot: read.snapshot,
        changed: true,
      })
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      return success({
        protocol: MODELING_READ_PROTOCOL,
        snapshot: read.snapshot,
        changed: false,
      })
    }
    const outcome = await waitSlice(
      state,
      capability.sessionId,
      Math.min(state.pollIntervalMs, remaining),
      signal,
    )
    if (outcome === 'abort') {
      return failure('unavailable', 'modeling read transport is unavailable')
    }
  }
}
async function handleChanges(
  state: TransportState,
  payload: unknown,
  peer: unknown,
  signal: unknown,
): Promise<ModelingReadResult<ModelingReadUpdateValue>> {
  const caps = selectorCapabilities(state)
  if (!caps.transport || !caps.projection) {
    return failure('disabled', 'modeling read transport is disabled')
  }
  const request = parseChangesRequest(payload, state.maxWaitMs)
  if (!request.ok) return request
  const resolved = await resolveCapability(state, request.token, peer)
  if (!resolved.ok) return resolved
  const capability = resolved.capability
  const read = readBoundSnapshot(
    state,
    { sessionId: capability.sessionId, taskId: capability.taskId },
    request.cursor,
  )
  if (!read.ok) return read
  const changed = request.cursor === undefined ? true : !read.unchanged
  if (changed || request.waitMs === 0 || request.cursor === undefined) {
    return success({ protocol: MODELING_READ_PROTOCOL, snapshot: read.snapshot, changed })
  }
  return await waitForChange(state, capability, request.cursor, request.waitMs, peer, signal)
}

function createRuntime(
  ctx: HostContext,
  scope: unknown,
  options: ModelingReadTransportOptions,
): ModelingReadTransportRegistration | null {
  if (!isRecord(scope)) return null
  const services = scope as unknown as InjectedServices
  const connection = services.connection
  const rpc = isRecord(connection) && isRecord(connection.rpc) ? connection.rpc : null
  const handle = rpc?.handle
  if (!rpc || typeof handle !== 'function') return null
  const agents = isRecord(services.agents) ? services.agents : null
  const subagents = isRecord(services.subagents) ? services.subagents : null
  if (
    !agents ||
    typeof agents.get !== 'function' ||
    !subagents ||
    typeof subagents.rootOf !== 'function'
  ) {
    return null
  }
  const state = createState(ctx, scope, services, options)
  const handler = createHandler(state)
  let handleDisposer: unknown
  try {
    handleDisposer = (handle as (channel: string, handler: RpcHandler) => unknown).call(
      rpc,
      MODELING_READ_RPC_CHANNEL,
      handler,
    )
  } catch {
    return null
  }
  const postDisposer = registerListener(
    scope,
    ctx,
    'tools/post-execute',
    createPostExecuteListener(state),
  )
  const disposedDisposer = registerListener(
    scope,
    ctx,
    'agent/disposed',
    createAgentDisposedListener(state),
  )
  let disposed = false
  return {
    dispose(): void {
      if (disposed) return
      disposed = true
      state.disposed = true
      for (const capability of state.capabilities.values()) {
        capability.invalidated = true
        capability.detach()
      }
      state.capabilities.clear()
      state.authorized.clear()
      wakeAll(state)
      callDisposer(postDisposer)
      callDisposer(disposedDisposer)
      callDisposer(handleDisposer)
    },
  }
}
function createHandler(state: TransportState): RpcHandler {
  return async (
    endpoint: string,
    payload: unknown,
    signal?: unknown,
    peer?: unknown,
  ): Promise<unknown> => {
    try {
      if (state.disposed || isAbortedPeer(peer)) {
        return failure('unavailable', 'modeling read transport is unavailable')
      }
      if (!isOwnerPeer(peer)) {
        return failure('forbidden', 'modeling read access requires the owner')
      }
      if (endpoint === 'status') return handleStatus(state, payload)
      if (endpoint === 'open') return await handleOpen(state, payload, peer)
      if (endpoint === 'snapshot') return await handleSnapshot(state, payload, peer)
      if (endpoint === 'changes') return await handleChanges(state, payload, peer, signal)
      return failure('not_found', 'unknown modeling read endpoint')
    } catch {
      return failure('unavailable', 'modeling read transport is unavailable')
    }
  }
}

/** 经真实 connection.rpc.handle('/dsh-blender-modeling') 注册只读传输；缺服务或非法配置 fail closed。 */
export function registerModelingReadTransport(
  ctx: HostContext,
  options: ModelingReadTransportOptions,
): ModelingReadTransportRegistration | undefined {
  if (!isValidTransportOptions(options)) return undefined
  if (!isRecord(ctx) || typeof ctx.inject !== 'function') return undefined
  let disposed = false
  let active: ModelingReadTransportRegistration | null = null
  try {
    ctx.inject(['connection', 'webServer', 'agents', 'subagents'], (scope: unknown) => {
      if (disposed || active !== null) return
      active = createRuntime(ctx, scope, options)
    })
  } catch {
    return undefined
  }
  return {
    dispose(): void {
      if (disposed) return
      disposed = true
      active?.dispose()
      active = null
    },
  }
}
