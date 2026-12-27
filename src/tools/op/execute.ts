/**
 * blender_op：执行 catalog 算子（plan 主体）+ loop / opt / preset 子面。
 *
 * 执行型 op 需要 ready 的 GUI 会话；catalog / 只读 op / dry-run 是本地或
 * Gateway 只读路径，不需要会话，也不会启动 Blender。session-read op 必须
 * 解析会话（dry-run 也一样），但不需要写授权。
 */
import { asRecord, text } from '../../contracts/dynamic.js'
import type { HostContext } from '../../host/context.js'
import { ensureGateway } from '../shared/gateway.js'
import { jsonPayload } from '../../gateway-client/payload.js'
import { toolError } from '../errors.js'
import { requireReadySession } from '../shared/session.js'
import { executeLoop } from './loop.js'
import { executeOpt } from './opt.js'
import { executePlan } from './plan.js'
import { executePreset } from './preset.js'
import { READ_ONLY } from './read-only.js'
import { opGateMode } from './session-read.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'
import { TOOL_OP_PLAN_OPS, TOOL_OP_SUBACTIONS } from '#shared/protocol/tool-surface.generated.js'

export function opHelp(): string {
  return [
    'blender_op 动作（catalog 算子与参数搜索；执行型需要 GUI 会话）：',
    '  action=plan   op=<catalog op> args={...}：37 family / 246 op 的主入口（op=catalog 看目录）',
    '  action=loop   op=start|status|stop|board|export|help|bench：参数搜索内环（target=gui|session）',
    '  action=opt    op=analyze|join|help：对象精简分析/合并',
    '  action=preset op=list|get|apply|save|delete|export|import|help：配方库',
    '旧工具迁移：blender_rt_plan → action=plan；blender_rt_loop → action=loop；',
    '  blender_rt_opt → action=opt；blender_rt_preset → action=preset。',
  ].join(String.fromCharCode(10))
}

function argsLooksInvalid(raw: unknown): boolean {
  if (typeof raw !== 'string') return false
  const t = raw.trim()
  if (!t || t === '{}') return false
  try {
    const parsed: unknown = JSON.parse(t)
    return !(typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed))
  } catch {
    return true
  }
}

function dryRun(raw: unknown): boolean {
  return asRecord(jsonPayload(raw)).dry_run === true
}

export interface RoutedOp {
  sessionId: string
  instanceId: string
}

const PLAN_OP_SET = new Set<string>(TOOL_OP_PLAN_OPS)

/** Returns null when op belongs to action (or is omitted and the action has a default). */
export function actionOpError(
  action: 'plan' | 'loop' | 'opt' | 'preset',
  raw: unknown,
): string | null {
  const op = text(raw).trim()
  if (!op) return null
  const allowed: readonly string[] =
    action === 'plan' ? [...PLAN_OP_SET] : (TOOL_OP_SUBACTIONS[action] as readonly string[])
  if (allowed.includes(op)) return null
  for (const other of ['loop', 'opt', 'preset'] as const) {
    if (other !== action && (TOOL_OP_SUBACTIONS[other] as readonly string[]).includes(op))
      return (
        'op "' +
        op +
        '" 不属于 action=' +
        action +
        '；应改用 action=' +
        other +
        '。action=' +
        action +
        ' 可用：' +
        allowed.join(' | ')
      )
  }
  return '未知 ' + action + ' 子动作 op="' + op + '"；可用：' + allowed.join(' | ')
}

type GateResult = ({ ok: true } & RoutedOp) | { ok: false; failure: unknown }

/** Resolve the session named by session_id (or the only ready one). */
async function gate(
  binding: GatewayBinding,
  needsSession: boolean,
  sessionId?: string,
): Promise<GateResult> {
  if (!needsSession) return { ok: true, sessionId: '', instanceId: '' }
  const ready = await requireReadySession(binding, undefined, sessionId)
  if (!ready.ok) return { ok: false, failure: ready.failure }
  return {
    ok: true,
    sessionId: String(ready.session.id || ''),
    instanceId: String(ready.session.instanceId || ''),
  }
}

export async function executeOp(
  ctx: HostContext,
  binding: GatewayBinding,
  args: Record<string, unknown>,
): Promise<unknown> {
  const action = text(args.action).trim() || 'plan'
  if (action === 'help') return { text: opHelp() }
  if (action === 'plan' || action === 'loop' || action === 'opt' || action === 'preset') {
    const bad = actionOpError(action, args.op)
    if (bad)
      return toolError('invalid_params', {
        message: 'OP ' + text(args.op) + ' 失败 · ' + bad,
        next_action:
          action === 'plan'
            ? '用 catalog 查公开算子；loop/opt/preset 子动作须传对应 action'
            : '核对 action 与 op 组合',
      })
  }
  const unavailable = await ensureGateway(binding, 'gateway_unreachable')
  if (unavailable) return unavailable
  if (action === 'plan') {
    const op = text(args.op) || 'status'
    if (argsLooksInvalid(args.args))
      return toolError('invalid_params', {
        message: 'OP ' + op + ' 失败 · args 不是合法 JSON 对象：' + text(args.args).slice(0, 200),
        next_action: 'args 传 JSON 对象，例如 {"family":"audit"}',
      })
    const mode = opGateMode(op, dryRun(args.args), asRecord(jsonPayload(args.args)))
    const routed = await gate(binding, mode.needsSession, text(args.session_id).trim())
    if (!routed.ok) return routed.failure
    return executePlan(ctx, binding, args, routed)
  }
  if (action === 'loop') {
    const target = text(args.target).trim() || 'gui'
    if (target !== 'gui' && target !== 'session')
      return toolError('invalid_params', {
        message: 'loop target 只能是 gui 或 session',
        next_action: 'target=session 走持久无头 worker',
      })
    const routed = await gate(binding, target !== 'session', text(args.session_id).trim())
    if (!routed.ok) return routed.failure
    return executeLoop(binding, args, routed)
  }
  if (action === 'opt') {
    const routed = await gate(binding, true, text(args.session_id).trim())
    if (!routed.ok) return routed.failure
    return executeOpt(binding, args, routed)
  }
  if (action === 'preset') {
    const routed = await gate(binding, true, text(args.session_id).trim())
    if (!routed.ok) return routed.failure
    return executePreset(binding, args, routed)
  }
  return toolError('invalid_params', {
    message: '未知 blender_op action：' + action,
    next_action: '可用 action：plan | loop | opt | preset | help',
  })
}
