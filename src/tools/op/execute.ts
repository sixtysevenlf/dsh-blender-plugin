/**
 * blender_op：执行 catalog 算子（plan 主体）+ loop / opt / preset 子面。
 *
 * 执行型 op 需要 ready 的 GUI 会话；catalog / 只读 op / dry-run 是本地或
 * Gateway 只读路径，不需要会话，也不会启动 Blender。session-read op 必须
 * 解析会话（dry-run 也一样），但不需要写授权。
 */
import { asRecord, isRecord, text } from '../../contracts/dynamic.js'
import { legalModelingOps, type KernelModelingSurface } from '../../contracts/modeling-op.js'
import { modelingDirectory, modelingHelp } from '../../contracts/modeling-discovery.js'
import type { HostContext } from '../../host/context.js'
import { ensureGateway } from '../shared/gateway.js'
import { jsonPayload } from '../../gateway-client/payload.js'
import { toolError } from '../errors.js'
import { requireReadySession } from '../shared/session.js'
import { executeLoop } from './loop.js'
import { executeOpt } from './opt.js'
import { executePlan } from './plan.js'
import { executePreset } from './preset.js'
import {
  isOfflineHelpOp,
  isPureOfflineHelpCall,
  offlineHelpResult,
} from '../../contracts/offline-help.js'
import { isNoReadySessionFailure, opGateMode } from './session-read.js'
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

function invalidPlanArgsFailure(op: string) {
  return toolError('invalid_params', {
    message: 'OP ' + op + ' 失败 · args 不是合法 JSON 对象',
    next_action: 'args 传 JSON 对象，例如 {"family":"audit"}',
  })
}

export interface RoutedOp {
  sessionId: string
  instanceId: string
}

const PLAN_OP_SET = new Set<string>(TOOL_OP_PLAN_OPS)
const PROTECTED_MODEL_FIELDS = new Set(
  (
    'decision_grant decisionGrant grant grant_token grantToken human_decision humanDecision ' +
    'decision decision_id request_sha256 public_key publicKey public_keys publicKeys ' +
    'verification_key verificationKey verification_keys verificationKeys alg kid typ iss aud ' +
    'sidecar decision_sidecar decisionSidecar trusted_context trustedContext user_accepted ' +
    'userAccepted decision_context decisionContext trustedDecision evaluation_context'
  ).split(' '),
)

function stripModelTrustFields(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(args)) {
    if (PROTECTED_MODEL_FIELDS.has(key)) continue
    const value = args[key]
    out[key] = key === 'modeling' && isRecord(value) ? stripModelTrustFields(value) : value
  }
  return out
}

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

/** The tool sees only the registered kernel surface, including any mounted input codecs. */
export type KernelModelingBinding = KernelModelingSurface

/** Controlled transport for locked first-party plans on the supervised write route. */
export interface RecipeModelingBinding {
  readonly recipes: readonly string[]
  availableRecipes?(): readonly string[]
  invoke(args: Record<string, unknown>, exec?: unknown): Promise<unknown>
  render(value: unknown): unknown
}

/** blender_op 只依赖这个结构化接口，工具层不导入 src/modeling。 */
export interface ModelingOpBinding {
  readonly ops: string[]
  availableOps?(): readonly string[]
  kernel?: KernelModelingBinding
  recipe?: RecipeModelingBinding
  invoke(args: Record<string, unknown>, exec?: unknown): Promise<unknown>
  render(value: unknown): unknown
}

export interface ModelingDispatch {
  modeling: ModelingOpBinding
  legal: readonly string[]
  exec?: unknown
}

function mixedModelingFailure(op: string): unknown {
  return toolError('invalid_params', {
    message:
      'blender_op 拒绝：modeling 只属于已启用的建模动作' +
      (op ? '，op="' + op + '" 不支持 modeling 参数' : '，且必须提供顶层 op'),
    next_action: '旧动作移除 modeling 按原参数调用；建模动作使用已启用的 op 与闭合 modeling 对象',
  })
}

/** 路由新建模动作与混入 modeling 的旧动作；两者都不进入旧 executeOp 与 ensureGateway。 */
async function routeModelingOp(
  args: Record<string, unknown>,
  dispatch: ModelingDispatch,
): Promise<{ handled: boolean; value?: unknown }> {
  const raw = isRecord(args) ? args : {}
  const rawOp = typeof raw.op === 'string' ? raw.op : ''
  const kernelOp =
    rawOp !== '' &&
    dispatch.legal.includes(rawOp) &&
    !legalModelingOps(dispatch.modeling.ops).includes(rawOp)
  const record = kernelOp && rawOp !== 'modeling_evaluate' ? raw : stripModelTrustFields(raw)
  const op = typeof record.op === 'string' ? record.op : ''
  if (op && dispatch.legal.includes(op)) {
    return { handled: true, value: await dispatch.modeling.invoke(record, dispatch.exec) }
  }
  if (Object.hasOwn(record, 'modeling')) {
    return { handled: true, value: mixedModelingFailure(op) }
  }
  return { handled: false }
}

function activeNames(dispatch: ModelingDispatch) {
  const current = dispatch.modeling.availableOps?.() ?? dispatch.legal
  const enabled = new Set(current)
  return dispatch.legal.filter((op) => enabled.has(op))
}

function modelingCatalog(args: Record<string, unknown>, dispatch: ModelingDispatch) {
  const query = asRecord(jsonPayload(args.args))
  if (query.family !== 'modeling') return undefined
  if (
    Object.keys(query).some((key) => key !== 'family' && key !== 'op') ||
    (Object.hasOwn(query, 'op') && (typeof query.op !== 'string' || !query.op.trim()))
  ) {
    return toolError('invalid_params', {
      message: '建模目录只接受 family 和可选的动作名 op',
      next_action: '使用 op="catalog"，args={"family":"modeling"}',
    })
  }
  const names = activeNames(dispatch)
  const result = modelingDirectory(names, typeof query.op === 'string' ? query.op : undefined)
  const batch = dispatch.modeling.kernel?.objectBatch
  if (
    batch &&
    typeof query.op === 'string' &&
    result.actions.length === 1 &&
    batch.ops.includes(query.op)
  ) {
    return {
      text: JSON.stringify({
        ...result,
        object_batch: {
          field: 'targets',
          replaces: 'target',
          min: 1,
          max: batch.limit,
          requires_session_id: true,
          distinct: true,
          order: 'input',
          results: 'domain.batch.items',
          note: '单件传 target，批量传 targets。成功项保留，遇到写入状态不明或授权失效时停止。',
        },
      }),
    }
  }
  const encodings = dispatch.modeling.kernel?.inputEncodings
  if (encodings && typeof query.op === 'string' && result.actions.length === 1) {
    const accepted = encodings.filter((e) => e.op === result.actions[0].op)
    if (accepted.length) return { text: JSON.stringify({ ...result, input_encodings: accepted }) }
  }
  return { text: JSON.stringify(result) }
}

const RECIPE_FIELDS = new Set(['action', 'op', 'args', 'session_id', 'write_scope'])

function routeRecipeOp(
  args: Record<string, unknown>,
  dispatch: ModelingDispatch,
): { handled: boolean; value?: unknown } {
  const recipe = dispatch.modeling.recipe
  const action = text(args.action).trim() || 'plan'
  if (!recipe || action !== 'plan') return { handled: false }
  const recipeOp = text(args.op).trim()
  // Name ownership is fixed at registration. A lost capability must never route to /plan.
  if (!recipeOp || !recipe.recipes.includes(recipeOp)) return { handled: false }
  if (
    Object.keys(args).some((key) => !RECIPE_FIELDS.has(key)) ||
    (Object.hasOwn(args, 'write_scope') && args.write_scope !== 'exclusive') ||
    typeof args.session_id !== 'string' ||
    !args.session_id.trim() ||
    (Object.hasOwn(args, 'args') && typeof args.args !== 'string' && !isRecord(args.args)) ||
    argsLooksInvalid(args.args)
  ) {
    return {
      handled: true,
      value: toolError('invalid_params', {
        message: '受保护配方需要指定已连接的会话，且只允许独占写入。',
        next_action: '请传 op、session_id 和 JSON 对象 args，授权由宿主核验。',
      }),
    }
  }
  const input = jsonPayload(args.args)
  return {
    handled: true,
    value: recipe.invoke(
      { op: recipeOp, input, session_id: args.session_id.trim() },
      dispatch.exec,
    ),
  }
}

async function executePlanAction(
  ctx: HostContext,
  binding: GatewayBinding,
  args: Record<string, unknown>,
  op: string,
  payload: Record<string, unknown>,
  offlineHelp: { text: string } | null,
  modeling?: ModelingDispatch,
): Promise<unknown> {
  if (argsLooksInvalid(args.args)) return invalidPlanArgsFailure(op)
  const mode = opGateMode(op, dryRun(args.args), payload)
  const routed = await gate(binding, mode.needsSession, text(args.session_id).trim())
  if (!routed.ok) {
    if (offlineHelp && isNoReadySessionFailure(routed.failure)) return offlineHelp
    return routed.failure
  }
  return executePlan(ctx, binding, args, routed, modeling ? () => activeNames(modeling) : undefined)
}

async function executeSubAction(
  action: string,
  binding: GatewayBinding,
  args: Record<string, unknown>,
): Promise<unknown> {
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

export async function executeOp(
  ctx: HostContext,
  binding: GatewayBinding,
  args: Record<string, unknown>,
  modeling?: ModelingDispatch,
): Promise<unknown> {
  if (modeling) {
    const routed = await routeModelingOp(args, modeling)
    if (routed.handled) return routed.value
    const recipe = routeRecipeOp(args, modeling)
    if (recipe.handled) return recipe.value
  }
  const action = text(args.action).trim() || 'plan'
  if (action === 'help') {
    const named = asRecord(jsonPayload(args.args)).family === 'modeling'
    const additional = modeling && named ? modelingHelp(activeNames(modeling)) : ''
    return { text: additional ? opHelp() + '\n' + additional : opHelp() }
  }
  if (modeling && action === 'plan' && args.op === 'catalog') {
    const local = modelingCatalog(args, modeling)
    if (local) return local
  }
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
  const planOp = text(args.op) || 'status'
  const payload = asRecord(jsonPayload(args.args))
  if (action === 'plan' && isOfflineHelpOp(planOp) && argsLooksInvalid(args.args))
    return invalidPlanArgsFailure(planOp)
  const offlineHelp =
    action === 'plan' && isPureOfflineHelpCall(planOp, args, payload)
      ? offlineHelpResult(planOp)
      : null
  if (offlineHelp) {
    // ensureReady may start the supervisor. A reference lookup must never launch a process.
    try {
      const health = await binding.client.health()
      if (health?.ok !== true) return offlineHelp
    } catch {
      return offlineHelp
    }
  } else {
    const unavailable = await ensureGateway(binding, 'gateway_unreachable')
    if (unavailable) return unavailable
  }
  if (action === 'plan')
    return executePlanAction(ctx, binding, args, planOp, payload, offlineHelp, modeling)
  return executeSubAction(action, binding, args)
}
