/**
 * Pure helpers and RPC response parsing for the Gateway port config card (D16).
 * No React and no direct Gateway access: everything goes through the bound web
 * RPC transport.
 */
import { asArray, asRecord, isRecord, text } from '../../../contracts/dynamic.js'
import type { FetchResult } from '../context.js'
import type { DataApi } from '../data.js'

export type PortSource =
  | 'env'
  | 'env_alias'
  | 'plugin'
  | 'config_file'
  | 'profile_config'
  | 'package_default'
  | 'default'

export interface PortOccupancyView {
  revision: string
  generatedAt: number
  sessions: Array<Record<string, unknown>>
  categories: string[]
  counts: { userGui: number; virtualGui: number; activePy: number }
  starting: { count: number }
  canConfirm: boolean
  blocking: Array<Record<string, unknown>>
}

export interface PortStateValue {
  effectivePort: number
  source: PortSource
  locked: boolean
  gateway: { status: 'ready' | 'starting' | 'switching'; port: number; hostId: string }
  occupancy?: PortOccupancyView
}

export interface PortSwitchSuccessValue extends PortStateValue {
  switched: true
  previousPort: number
}

export interface PortFailureView {
  code: string
  message: string
  details: Record<string, unknown>
}

export interface PortGetOutcomeState {
  kind: 'state'
  value: PortStateValue
}

export interface PortGetOutcomeFailure {
  kind: 'failure'
  failure: PortFailureView
  rpcUnavailable: boolean
}

export type PortGetOutcome = PortGetOutcomeState | PortGetOutcomeFailure

export interface PortSetOutcomeSuccess {
  kind: 'success'
  value: PortSwitchSuccessValue
}

export interface PortSetOutcomeConfirmation {
  kind: 'confirmation'
  port: number
  revision: string
  occupancy: PortOccupancyView
  message: string
}

export interface PortSetOutcomeFailure {
  kind: 'failure'
  failure: PortFailureView
  rpcUnavailable: boolean
}

export type PortSetOutcome =
  | PortSetOutcomeSuccess
  | PortSetOutcomeConfirmation
  | PortSetOutcomeFailure

export interface PortConfirmationState {
  port: number
  revision: string
  occupancy: PortOccupancyView
  message: string
}

const SOURCE_LABELS: Record<PortSource, string> = {
  env: '环境变量 DSH_BLENDER_GATEWAY_PORT（显式锁定）',
  env_alias: '环境变量 DSH_BLENDER_HTTP_PORT（兼容别名，显式锁定）',
  plugin: 'DSH 插件配置 port（显式锁定）',
  config_file: 'DSH_BLENDER_CONFIG 文件（显式锁定）',
  profile_config: '当前 profile 配置文件（可编辑）',
  package_default: '包内默认配置（可编辑）',
  default: '内置默认配置（可编辑）',
}

const SOURCES = new Set<string>(Object.keys(SOURCE_LABELS))

export function portSourceLabel(source: unknown): string {
  const key = text(source) as PortSource
  return SOURCES.has(key) ? SOURCE_LABELS[key] : '未知来源'
}

export function portLockText(locked: unknown): string {
  return locked === true
    ? '已锁定：由显式覆盖决定，配置页不能修改'
    : '可编辑：保存只写入当前 profile 的 dsh-blender.config.json'
}

export function gatewayStatusText(status: unknown): string {
  if (status === 'ready') return '就绪'
  if (status === 'starting') return '启动中'
  if (status === 'switching') return '端口切换中'
  return '未知'
}

export function occupancySummary(occupancy: unknown): string {
  const row = asRecord(occupancy)
  if (!Object.keys(row).length) return '暂无占用信息'
  const counts = asRecord(row.counts)
  const sessions = asArray(row.sessions)
  const blocking = asArray(row.blocking)
  const starting = asRecord(row.starting)
  const startCount = typeof starting.count === 'number' ? starting.count : 0
  if (sessions.length === 0 && startCount === 0 && blocking.length === 0) return '无活跃会话'
  const parts: string[] = [
    'user-gui ' + String(counts.userGui ?? 0),
    'virtual-gui ' + String(counts.virtualGui ?? 0),
    'activePy ' + String(counts.activePy ?? 0),
  ]
  if (startCount > 0) parts.push('starting ' + String(startCount))
  const rows = sessions.map((item) => {
    const s = asRecord(item)
    const notes: string[] = []
    if (typeof s.liveness === 'string') notes.push(s.liveness)
    if (s.activePy) notes.push('activePy')
    if (s.ownerlessGrace === true) notes.push('ownerlessGrace')
    return (
      String(s.sessionId ?? 'session') +
      '（' +
      String(s.kind ?? 'unknown') +
      (notes.length ? '，' + notes.join('，') : '') +
      '）'
    )
  })
  let textValue = parts.join('，') + (rows.length ? '：' + rows.join('；') : '')
  if (blocking.length > 0) {
    const blockers = blocking.map((item) => {
      const b = asRecord(item)
      return String(b.reason ?? 'blocked') + (b.sessionId ? '（' + String(b.sessionId) + '）' : '')
    })
    textValue += '；阻塞：' + blockers.join('，')
  }
  return textValue
}

export function confirmationMessage(occupancy: unknown): string {
  const summary = occupancySummary(occupancy)
  return (
    '切换端口将停止当前可确认的 GUI 会话并重启 Gateway；停止旧 Gateway 会中断正在运行的 headless jobs 和 vision worker 等后台工作。' +
    '已停止的会话不会自动恢复，需要用户重新附着或重新启动。' +
    (summary ? '当前占用：' + summary + '。' : '')
  )
}

export function sessionFollowUpText(followUp: unknown): string {
  if (followUp === 'reattach_user_gui') return '请重新附着 user-gui（Blender 未关闭）'
  if (followUp === 'restart_virtual_gui') return '请重新启动 virtual-gui'
  if (followUp === 'mixed') return '请重新附着 user-gui 并重新启动 virtual-gui'
  return '无需会话恢复'
}

/** Render recovery truthfully; stopped sessions are never shown as restored. */
export function recoverySummary(recovery: unknown): string {
  const r = asRecord(recovery)
  const stopped = asArray(r.stoppedSessionIds)
    .map((item) => text(item))
    .filter(Boolean)
  const followUp = sessionFollowUpText(r.sessionFollowUp)
  const parts: string[] = []
  parts.push('旧 Gateway 恢复：' + (r.oldGatewayRestored === true ? '成功' : '失败'))
  parts.push('新 Gateway：' + (r.newGatewayStopped === true ? '已停止' : '可能仍在运行'))
  parts.push('配置回滚：' + (r.configRestored === true ? '成功' : '失败'))
  parts.push('共享记录回滚：' + (r.sharedEntryRestored === true ? '成功' : '失败'))
  parts.push(
    'Gateway 可用：' +
      (r.gatewayAvailable === true
        ? '是' + (typeof r.activePort === 'number' ? '（端口 ' + String(r.activePort) + '）' : '')
        : '否'),
  )
  if (typeof r.effectivePort === 'number') parts.push('生效配置端口：' + String(r.effectivePort))
  if (stopped.length > 0) {
    parts.push(
      '已停止会话（不会自动恢复）：' +
        stopped.join('、') +
        '；后续处理：' +
        followUp +
        '；会话恢复状态：未恢复',
    )
  } else {
    parts.push('本次未停止会话；后续处理：' + followUp)
  }
  return parts.join('；')
}

function parseOccupancy(raw: unknown): PortOccupancyView | null {
  const row = asRecord(raw)
  if (typeof row.revision !== 'string' || !row.revision) return null
  if (typeof row.generatedAt !== 'number') return null
  if (!Array.isArray(row.sessions) || !Array.isArray(row.blocking)) return null
  const counts = asRecord(row.counts)
  const starting = asRecord(row.starting)
  if (
    typeof counts.userGui !== 'number' ||
    typeof counts.virtualGui !== 'number' ||
    typeof counts.activePy !== 'number' ||
    typeof starting.count !== 'number' ||
    typeof row.canConfirm !== 'boolean'
  ) {
    return null
  }
  return {
    revision: row.revision,
    generatedAt: row.generatedAt,
    sessions: row.sessions.map((item) => asRecord(item)),
    categories: asArray(row.categories)
      .map((item) => text(item))
      .filter(Boolean),
    counts: {
      userGui: counts.userGui,
      virtualGui: counts.virtualGui,
      activePy: counts.activePy,
    },
    starting: { count: starting.count },
    canConfirm: row.canConfirm,
    blocking: row.blocking.map((item) => asRecord(item)),
  }
}

export function parsePortState(raw: unknown): PortStateValue | null {
  const row = asRecord(raw)
  if (
    typeof row.effectivePort !== 'number' ||
    !Number.isInteger(row.effectivePort) ||
    row.effectivePort < 1 ||
    row.effectivePort > 65535
  ) {
    return null
  }
  const source = text(row.source)
  if (!SOURCES.has(source)) return null
  if (typeof row.locked !== 'boolean') return null
  const gateway = asRecord(row.gateway)
  if (
    gateway.status !== 'ready' &&
    gateway.status !== 'starting' &&
    gateway.status !== 'switching'
  ) {
    return null
  }
  if (typeof gateway.port !== 'number' || typeof gateway.hostId !== 'string') return null
  const occupancy = row.occupancy === undefined ? undefined : parseOccupancy(row.occupancy)
  if (row.occupancy !== undefined && !occupancy) return null
  return {
    effectivePort: row.effectivePort,
    source: source as PortSource,
    locked: row.locked,
    gateway: { status: gateway.status, port: gateway.port, hostId: gateway.hostId },
    ...(occupancy ? { occupancy } : {}),
  }
}

function failureFromFetch(result: FetchResult): PortFailureView {
  const code = result.errorCode || 'rpc_failed'
  return {
    code,
    message: result.error || 'RPC 调用失败',
    details: isRecord(result.details) ? { ...result.details } : {},
  }
}

export function parsePortGetResponse(result: FetchResult): PortGetOutcome {
  if (!result.ok) {
    return {
      kind: 'failure',
      failure: failureFromFetch(result),
      rpcUnavailable: result.errorCode === 'rpc_unavailable',
    }
  }
  const value = parsePortState(result.body)
  if (!value) {
    return {
      kind: 'failure',
      failure: {
        code: 'invalid_response',
        message: 'Gateway 端口状态响应格式无效',
        details: {},
      },
      rpcUnavailable: false,
    }
  }
  return { kind: 'state', value }
}

export function parsePortSetResponse(
  result: FetchResult,
  requestedPort: number,
): PortSetOutcome {
  if (!result.ok) {
    const failure = failureFromFetch(result)
    if (failure.code === 'confirmation_required') {
      const occupancy = parseOccupancy(failure.details)
      if (occupancy && occupancy.canConfirm) {
        return {
          kind: 'confirmation',
          port: requestedPort,
          revision: occupancy.revision,
          occupancy,
          message: confirmationMessage(occupancy),
        }
      }
    }
    return {
      kind: 'failure',
      failure,
      rpcUnavailable: result.errorCode === 'rpc_unavailable',
    }
  }
  const row = asRecord(result.body)
  const state = parsePortState(row)
  if (
    !state ||
    row.switched !== true ||
    typeof row.previousPort !== 'number' ||
    !Number.isInteger(row.previousPort)
  ) {
    return {
      kind: 'failure',
      failure: {
        code: 'invalid_response',
        message: 'Gateway 端口切换响应格式无效',
        details: {},
      },
      rpcUnavailable: false,
    }
  }
  return {
    kind: 'success',
    value: { ...state, switched: true, previousPort: row.previousPort },
  }
}

export async function fetchPortState(data: DataApi): Promise<PortGetOutcome> {
  if (!data.getPresenceRpc()) {
    return {
      kind: 'failure',
      failure: {
        code: 'rpc_unavailable',
        message: 'DSH 连接服务不可用，端口配置已禁用',
        details: {},
      },
      rpcUnavailable: true,
    }
  }
  const result = await data.webRpc('gateway-port-get')
  return parsePortGetResponse(result)
}

export interface PortSubmitInput {
  port: string | number
  confirm?: boolean
  revision?: string
}

export function parsePortInput(value: unknown): number | string {
  const raw = typeof value === 'number' ? String(value) : text(value)
  if (!/^\d+$/.test(raw)) return '端口必须是 1–65535 的整数'
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return '端口必须是 1–65535 的整数'
  return port
}

export async function submitPortState(
  data: DataApi,
  input: PortSubmitInput,
): Promise<PortSetOutcome | { kind: 'invalid'; message: string }> {
  if (!data.getPresenceRpc()) {
    return {
      kind: 'failure',
      failure: {
        code: 'rpc_unavailable',
        message: 'DSH 连接服务不可用，端口配置已禁用',
        details: {},
      },
      rpcUnavailable: true,
    }
  }
  const port = parsePortInput(input.port)
  if (typeof port === 'string') return { kind: 'invalid', message: port }
  const payload: Record<string, unknown> = { port }
  if (input.confirm === true) payload.confirm = true
  if (typeof input.revision === 'string' && input.revision.trim()) payload.revision = input.revision
  const result = await data.webRpc('gateway-port-set', payload)
  return parsePortSetResponse(result, port)
}

export function portFailureText(failure: PortFailureView): string {
  const parts = [failure.message + '（' + failure.code + '）']
  if (failure.code === 'port_locked') {
    const details = failure.details
    if (typeof details.effectivePort === 'number') {
      parts.push(
        '当前端口 ' +
          String(details.effectivePort) +
          ' 来自 ' +
          portSourceLabel(details.source) +
          '，不可在配置页修改。',
      )
    }
  }
  if (failure.code === 'switch_failed') {
    const details = failure.details
    if (typeof details.failedStage === 'string') parts.push('失败阶段：' + details.failedStage)
    if (details.recovery) parts.push(recoverySummary(details.recovery))
  }
  if (failure.code === 'confirmation_stale' || failure.code === 'switch_blocked') {
    const summary = occupancySummary(failure.details)
    if (summary) parts.push('最新占用：' + summary)
  }
  return parts.join('；')
}

export function portStateLines(state: PortStateValue | null): string[] {
  if (!state) return []
  const lines = [
    '当前 effectivePort：' + String(state.effectivePort),
    '来源：' + portSourceLabel(state.source),
    portLockText(state.locked),
    'Gateway 状态：' +
      gatewayStatusText(state.gateway.status) +
      '（端口 ' +
      String(state.gateway.port) +
      '，hostId ' +
      state.gateway.hostId +
      '）',
  ]
  if (state.occupancy) lines.push('会话占用：' + occupancySummary(state.occupancy))
  else if (state.gateway.status !== 'ready') lines.push('会话占用：切换期间暂不可查询')
  return lines
}
