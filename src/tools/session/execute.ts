/**
 * blender_session：GUI 会话的生命周期、归属、写权限 scope、pause 与 txn 子面。
 *
 * Gateway 进程本身由宿主管理；这个工具不暴露 launch / lease / kill 运维动作。
 */
import { BACKEND_HINT } from '../../constants.js'
import { asRecord, text } from '../../contracts/dynamic.js'
import { ensureGateway } from '../shared/gateway.js'
import { virtualGuiAllowed } from '../../host/virtual-gui-permission.js'
import { gatewayJson } from '../../gateway-client/index.js'
import { toolError } from '../errors.js'
import { isFailureCode } from '#shared/protocol/failure.js'
import { gatewayFailure, isFailureBody, listSessions, sessionAction } from '../shared/session.js'
import {
  formatDoctor,
  formatSessionList,
  formatSessionResult,
  formatStatus,
  sessionHelp,
} from './presenter.js'
import { executeTxn } from './txn.js'
import { TOOL_ACTION_SETS } from '../action-sets.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

const ACTIONS = new Set(TOOL_ACTION_SETS.blender_session)

const CAMEL: Record<string, string> = {
  session_id: 'sessionId',
  instance_id: 'instanceId',
  kind: 'kind',
  grant_id: 'grantId',
  ttl_ms: 'ttlMs',
  target_agent_id: 'targetAgentId',
  target_dsh_session_id: 'targetDshSessionId',
  target_host_id: 'targetHostId',
  force: 'force',
}

function present(v: unknown): boolean {
  return v !== undefined && v !== null && String(v).trim() !== ''
}

/** scopes 接受数组、JSON 数组字符串，或逗号分隔字符串。 */
function parseScopes(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined
  if (Array.isArray(raw)) return raw.map((x) => String(x)).filter(Boolean)
  const s = String(raw).trim()
  if (!s) return undefined
  if (s.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(s)
      if (Array.isArray(parsed)) return parsed.map((x) => String(x)).filter(Boolean)
    } catch {
      /* 不是 JSON，按逗号串处理 */
    }
  }
  return s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
}

function payloadFor(action: string, args: Record<string, unknown>): Record<string, unknown> {
  const p: Record<string, unknown> = {}
  for (const [snake, camel] of Object.entries(CAMEL)) {
    if (present(args[snake])) p[camel] = args[snake]
  }
  const scopes = parseScopes(args.scopes ?? args.scope)
  if (scopes !== undefined) p.scopes = scopes
  if (action === 'start') {
    p.kind = present(args.kind) ? text(args.kind) : 'virtual-gui'
    // 许可在宿主工具面判定；Gateway 只负责 feature/provider/容量门。
  }
  return p
}

const NEED_SESSION = [
  'detach',
  'release',
  'stop',
  'pause',
  'resume',
  'mark_read',
  'presence',
  'heartbeat',
  'grants',
  'grant',
  'revoke',
]

function validate(action: string, args: Record<string, unknown>): string | null {
  if (action === 'start') {
    const kind = present(args.kind) ? text(args.kind) : 'virtual-gui'
    if (kind !== 'virtual-gui')
      return 'start 只启动 virtual-gui；user-gui 由用户在 Blender 里打开并 Connect 后 action=attach'
    return null
  }
  if (NEED_SESSION.includes(action) && !present(args.session_id)) return action + ' 需要 session_id'
  if (action === 'grant' && parseScopes(args.scopes ?? args.scope) === undefined)
    return 'grant 需要 scopes（exclusive | collection:名 | prefix:名 | object:名）'
  if (action === 'revoke' && !present(args.grant_id)) return 'revoke 需要 grant_id'
  if (action === 'mark_read' && parseScopes(args.scopes ?? args.scope) === undefined)
    return 'mark_read 需要 scopes（exclusive | collection:名 | prefix:名 | object:名）'
  return null
}

function transportFailureBody(body: Record<string, unknown>): boolean {
  return body.ok === false && body.transport === true
}

async function statusOf(binding: GatewayBinding): Promise<unknown> {
  const listed = await listSessions(binding)
  if (!listed.ok) return listed.failure
  let body: Record<string, unknown>
  try {
    body = await gatewayJson(binding.client, '/status', 20000)
  } catch (e: unknown) {
    return toolError('gateway_unreachable', {
      message: 'status 失败 · ' + text(e instanceof Error ? e.message : e),
      next_action: BACKEND_HINT,
    })
  }
  // gatewayJson turns transport errors into a Failure body instead of throwing;
  // keep the alpha.1 gateway_unreachable code instead of backend_error.
  if (transportFailureBody(body)) return gatewayFailure(body, 'status')
  if (body.ok === false && !body.readiness && !body.running) {
    const candidate = String(body.code || body.error || '')
    if (isFailureCode(candidate)) return gatewayFailure(body, 'status')
    return toolError('backend_error', {
      message: 'status 失败 · ' + text(body.error || body.raw || 'unknown'),
      next_action: '先 blender_session action=doctor 看 Gateway/addon 状态',
      evidence: asRecord(body.evidence),
      requestId: text(body.requestId) || undefined,
      addonRequestId: text(body.addonRequestId) || undefined,
      jobId: text(body.jobId) || undefined,
    })
  }
  return { text: formatStatus(body, listed.sessions) }
}

async function doctorOf(binding: GatewayBinding): Promise<unknown> {
  let body: Record<string, unknown>
  try {
    body = await gatewayJson(binding.client, '/doctor', 60000)
  } catch (e: unknown) {
    return toolError('gateway_unreachable', {
      message: 'doctor 失败 · ' + text(e instanceof Error ? e.message : e),
      next_action: BACKEND_HINT,
    })
  }
  if (transportFailureBody(body)) return gatewayFailure(body, 'doctor')
  // gatewayJson projects a canonical Failure as a flat body (ok:false + registered
  // code/stage). A doctor report may also be ok:false, but carries checks/kind and
  // no registered failure code, so it still renders as text.
  if (body.ok === false && isFailureCode(String(body.code || body.error || '')))
    return gatewayFailure(body, 'doctor')
  return { text: formatDoctor(body) }
}

function notAllowed(): ReturnType<typeof toolError> {
  return toolError(
    'virtual_gui_not_allowed',
    {
      message: 'virtual-gui 未获人类允许',
      next_action:
        '在 DSH 设置 → Blender（或 DSH Plugins → 已安装 → dsh-blender-plugin → 配置，或右侧栏 Blender Presence 面板）打开“允许 agent 启动 virtual-gui”',
      detail: undefined,
    },
    'session',
  )
}

export async function executeSession(
  binding: GatewayBinding,
  args: Record<string, unknown>,
): Promise<unknown> {
  const action = text(args.action).trim() || 'list'
  if (!ACTIONS.has(action))
    return toolError('invalid_params', {
      message: '未知的 session action：' + action,
      next_action: 'action=help 查看模型可用的动作',
    })
  const bad = validate(action, args)
  if (bad)
    return toolError('invalid_params', {
      message: bad,
      next_action: 'action=help 查看可用动作与参数',
    })
  // 宿主级许可门：默认拒绝，且先于后端探测/拉起 Gateway。
  if (action === 'start' && !virtualGuiAllowed()) return notAllowed()
  if (action === 'help') return { text: sessionHelp() }
  const unavailable = await ensureGateway(binding)
  if (unavailable) return unavailable
  if (action === 'txn') return executeTxn(binding, args)
  if (action === 'status') return statusOf(binding)
  if (action === 'doctor') return doctorOf(binding)
  if (action === 'list') {
    const listed = await listSessions(binding)
    if (!listed.ok) return listed.failure
    return { text: formatSessionList(listed.sessions) }
  }
  const body = await sessionAction(binding, action, payloadFor(action, args))
  if (isFailureBody(body)) return gatewayFailure(body, 'SESSION ' + action)
  return { text: formatSessionResult(action, asRecord(body)) }
}
