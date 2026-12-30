/**
 * blender_run：唯一作业入口（第 6 节有界队列的模型面）。
 *
 * submit 立即返回 jobId；之后用 status/wait/collect/cancel/list/perf 观察。
 * 没有同步模式、没有第二个作业工具。tune 保留旧 Cycles 分析（/perf）。
 */
import path from 'node:path'
import { BACKEND_HINT, T } from '../../constants.js'
import type { ToolFailure } from '../errors.js'
import type { AvailabilityStage } from '../../contracts/availability.js'
import { text } from '../../contracts/dynamic.js'
import { ensureGateway } from '../shared/gateway.js'
import { gatewayPost } from '../../gateway-client/index.js'
import { toolError } from '../errors.js'
import {
  formatCancel,
  formatCollect,
  formatJob,
  formatList,
  formatPerf,
  formatSubmit,
  formatWait,
  runHelp,
} from './presenter.js'
import { TOOL_ACTION_SETS } from '../action-sets.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

/** Only the host composition root can provide a batch compiler. */
export interface PreparedBatch {
  request: Record<string, unknown>
  resultDir: string
  stillAllowed: () => boolean
}
export interface HeadlessBatchBinding {
  names(): readonly string[]
  prepare(request: Record<string, unknown>, exec: unknown): PreparedBatch | ToolFailure
}

export function batchHelp(batch?: HeadlessBatchBinding) {
  const current = batch?.names() ?? []
  if (!current.length) return '后台建模批次未启用。用 blender_session(action="help") 核对工作流。'
  return [
    '后台建模批次 · 仅主 Agent，在独立空场景中依次执行 1–32 步，不写当前 GUI 或已有工程。',
    'action=submit kind=headless op=modeling_batch，outdir 为绝对目录，args 为 {steps:[{id,op,input}]}。',
    '例：{"steps":[{"id":"body","op":"modeling_box_create","input":{"length_mm":80,"width_mm":40,"height_mm":25,"persistence":"bake"}},{"id":"inspect","op":"modeling_observe","input":{"targets":[{"$ref":"body.affected.0"}],"view":"evaluated"}}]}',
    '引用前一步的 affected.0、modifier 或 stack.0.modifier。用 wait 核实终态，成功后在独立 result 目录读取 model.blend 和 receipts.json。',
    '当前允许：' + current.join(', '),
  ].join('\n')
}

const RENDER_KEYS = [
  'file',
  'output',
  'outdir',
  'frames',
  'resolution',
  'samples',
  'engine',
  'format',
  'camera',
]
const HEADLESS_KEYS = [
  'script',
  'script_file',
  'file',
  'outdir',
  'timeout_ms',
  'engine',
  'preload',
  'factory_startup',
  'bootstrap',
  'workdir',
  'include_noise',
  'out_json',
  'args',
  'env',
  'shots',
  'expect',
  'hard_exit',
  'gpu',
  'run_id',
]

/** Render passes accepted by blender_run(kind=render); order is the documented order. */
export const RENDER_PASSES = ['beauty', 'depth', 'normal', 'object_index', 'alpha'] as const

/**
 * Declarative pass list. Absent => [] (the old beauty-only render path, no
 * manifest, no cache). A string is one comma-separated declaration so the tool
 * stays usable from a shell. Everything else is rejected here, before the
 * Gateway sees the payload: the queue never repairs a bad pass set.
 */
export function normalizeRenderPasses(value: unknown): string[] | string {
  if (value === undefined || value === null) return []
  if (typeof value === 'string' && value.trim() === '')
    return 'passes 不能为空；允许：' + RENDER_PASSES.join('/')
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : null
  if (!list) return 'passes 必须是数组或逗号分隔字符串；允许：' + RENDER_PASSES.join('/')
  const seen = new Set<string>()
  const passes: string[] = []
  for (const item of list) {
    if (typeof item !== 'string')
      return 'passes 的每一项必须是字符串；允许：' + RENDER_PASSES.join('/')
    const name = item.trim()
    if (!name) return 'passes 不能包含空项；允许：' + RENDER_PASSES.join('/')
    if (!(RENDER_PASSES as readonly string[]).includes(name))
      return '未知 render pass：' + name + '；允许：' + RENDER_PASSES.join('/')
    if (seen.has(name)) return 'passes 重复：' + name + '；每个 pass 只能出现一次'
    seen.add(name)
    passes.push(name)
  }
  if (passes.length === 0) return 'passes 不能为空数组；允许：' + RENDER_PASSES.join('/')
  return passes
}

function present(v: unknown): boolean {
  return v !== undefined && v !== null && String(v).trim() !== ''
}

function failureOf(body: Record<string, unknown>, action: string): unknown {
  const code = text(body.code) || 'backend_error'
  const stage = typeof body.stage === 'string' ? (body.stage as AvailabilityStage) : undefined
  if (code === 'queue_unknown_job')
    return toolError(
      'queue_unknown_job',
      {
        message:
          'RUN ' + action + ' 失败 · 没有这个 jobId：' + text(body.root_cause || body.error || ''),
        next_action: '先 blender_run action=list 取现有 jobId',
        detail: JSON.stringify(body.evidence || {}),
      },
      'queue',
    )
  if (body.root_cause || body.fix)
    return toolError(
      code,
      {
        message: 'RUN ' + action + ' 失败 · ' + text(body.root_cause || body.error || 'unknown'),
        next_action: text(body.fix || '读日志修原因后重新 submit'),
        detail: body.evidence ? JSON.stringify(body.evidence) : undefined,
      },
      stage,
    )
  return toolError(
    'backend_error',
    {
      message: 'RUN ' + action + ' 失败 · ' + text(body.error || body.raw || 'unknown'),
      next_action: '先 blender_session action=status 看 Gateway/addon 状态',
      detail: undefined,
    },
    stage,
  )
}

async function postQueue(
  binding: GatewayBinding,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  try {
    return await gatewayPost(binding.client, '/job', payload, timeoutMs)
  } catch (e: unknown) {
    return {
      ok: false,
      code: 'gateway_unreachable',
      stage: 'transport',
      root_cause: 'Gateway 不可达 · ' + text(e instanceof Error ? e.message : e),
      fix: BACKEND_HINT,
    }
  }
}

/** Exported for the host-side validation tests: pure payload builder, no HTTP. */
export function submitPayload(args: Record<string, unknown>): Record<string, unknown> | string {
  const kind = text(args.kind).trim()
  if (kind !== 'render' && kind !== 'headless')
    return 'submit 需要 kind=render|headless（render=声明式最终渲染；headless=跑脚本）'
  const payload: Record<string, unknown> = { op: 'start', kind }
  if (present(args.priority)) payload.priority = Number(args.priority)
  if (kind === 'render') {
    if (present(args.script) || present(args.script_file))
      return 'render 不接受 script/script_file：最终渲染是声明式入口；跑脚本请用 kind=headless 或 blender_py'
    const passes = normalizeRenderPasses(args.passes)
    if (typeof passes === 'string') return passes
    for (const k of RENDER_KEYS) if (present(args[k])) payload[k] = args[k]
    if (passes.length > 0) payload.passes = passes
    return payload
  }
  // passes is a render concept; dropping it silently would look like it worked.
  if (args.passes !== undefined && args.passes !== null)
    return 'passes 只用于 kind=render；headless 请在脚本内自己保存产物'
  if (!present(args.script) && !present(args.script_file) && !present(args.file))
    return 'headless 需要 script / script_file / file 之一'
  for (const k of HEADLESS_KEYS) {
    if (k === 'args') continue
    if (present(args[k])) payload[k] = args[k]
  }
  if (args.args !== undefined && args.args !== null) {
    if (typeof args.args !== 'string')
      return 'headless args 必须是命令行字符串（成对引号不拆），不能传对象/数组'
    if (args.args !== '') payload.args = args.args
  }
  return payload
}

/** tune args: plain JSON object or a JSON-object string become the same record. */
export function tuneArgs(
  raw: unknown,
): { ok: true; value?: Record<string, unknown> } | { ok: false; message: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true }
  let v: unknown = raw
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v) as unknown
    } catch {
      return { ok: false, message: 'tune args 不是合法 JSON 对象' }
    }
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v))
    return { ok: false, message: 'tune args 必须是 JSON 对象或对象字符串，不能是数组/标量' }
  return Object.keys(v as Record<string, unknown>).length
    ? { ok: true, value: { ...(v as Record<string, unknown>) } }
    : { ok: true }
}

async function tune(binding: GatewayBinding, args: Record<string, unknown>): Promise<unknown> {
  const op = text(args.op).trim() || 'status'
  const normalized = tuneArgs(args.args)
  if (!normalized.ok)
    return toolError('invalid_params', {
      message: normalized.message,
      next_action: 'tune args 传对象，例如 {"engine":"cycles"}，或等价的 JSON 对象字符串',
    })
  const pargs = normalized.value || {}
  let r: Record<string, unknown>
  try {
    r = await gatewayPost(
      binding.client,
      '/perf',
      { op, args: Object.keys(pargs).length ? pargs : undefined },
      T.perf,
    )
  } catch (e: unknown) {
    return toolError('gateway_unreachable', {
      message: 'RUN tune 失败 · ' + text(e),
      next_action: BACKEND_HINT,
    })
  }
  if (!r || r.ok !== true)
    return toolError('backend_error', {
      message: 'RUN tune ' + op + ' 失败 · ' + text(r.error || r.raw || 'unknown'),
      next_action: 'op=status 看渲染设置；analyze 需要已打开的场景',
    })
  return { text: 'RUN tune ' + op + ' ' + JSON.stringify(r.result ?? r) }
}

async function submitBatch(
  binding: GatewayBinding,
  args: Record<string, unknown>,
  exec: unknown,
  batch?: HeadlessBatchBinding,
) {
  if (!batch)
    return toolError('unsupported', {
      message: '后台建模批次不可用，未运行脚本。',
      next_action: '用 blender_session(action="help") 核验本端配置及已注册动作。',
    })
  const spec = batch.prepare(args, exec)
  if ('envelope' in spec) return spec
  const payload = submitPayload(spec.request)
  if (typeof payload === 'string')
    return toolError('invalid_params', {
      message: payload,
      next_action: '用 action=help 核对批次参数。',
    })
  const unavailable = await ensureGateway(binding, 'gateway_unreachable')
  if (unavailable) return unavailable
  if (!spec.stillAllowed())
    return toolError('scope_forbidden', {
      message: '等待期间授权或可用动作已变化，未提交。',
      next_action: '请重新检查配置和会话。',
    })
  const body = await postQueue(binding, payload, 60000)
  if (body.ok !== true) return failureOf(body, 'submit')
  return {
    text:
      formatSubmit(body.job as Record<string, unknown>) +
      '\n成功后查看 outdir 下的 ' +
      spec.resultDir,
  }
}

async function submitJob(binding: GatewayBinding, args: Record<string, unknown>) {
  const built = submitPayload(args)
  if (typeof built === 'string')
    return toolError('invalid_params', {
      message: built,
      next_action: 'action=help 查看 render/headless 参数',
    })
  const body = await postQueue(binding, built, 60000)
  if (body.ok !== true) return failureOf(body, 'submit')
  return { text: formatSubmit(body.job as Record<string, unknown>) }
}

function usesBatchInternals(args: Record<string, unknown>): boolean {
  if (text(args.kind).trim() !== 'headless') return false
  if (
    args.env &&
    typeof args.env === 'object' &&
    Object.keys(args.env).some((key) => key.toUpperCase() === 'DSH_MODELING_BATCH')
  )
    return true
  if (typeof args.script_file !== 'string') return false
  const filename = path.resolve(args.script_file.trim()).replaceAll('\\', '/').toLowerCase()
  return filename.endsWith('/dsh_blender_runtime/modeling/actions/batch_entry.py')
}

export async function executeRun(
  binding: GatewayBinding,
  args: Record<string, unknown>,
  exec?: unknown,
  batch?: HeadlessBatchBinding,
): Promise<unknown> {
  const action = text(args.action).trim() || (present(args.kind) ? 'submit' : 'list')
  if (action === 'help') return { text: runHelp() + '\n' + batchHelp(batch) }
  if (text(args.op).trim() === 'modeling_batch') return submitBatch(binding, args, exec, batch)
  if (action === 'submit' && usesBatchInternals(args))
    return toolError('invalid_params', {
      message: '批次的入口和环境字段由宿主设置，普通脚本不能直接指定。',
      next_action: '查看 blender_run(action="help") 中当前可用的后台建模动作。',
    })
  if (!TOOL_ACTION_SETS.blender_run.includes(action))
    return toolError('invalid_params', {
      message: '未知 blender_run action：' + action,
      next_action: '可用：' + TOOL_ACTION_SETS.blender_run.join(' | '),
    })
  const unavailable = await ensureGateway(binding, 'gateway_unreachable')
  if (unavailable) return unavailable
  if (action === 'tune') return tune(binding, args)

  if (action === 'submit') return submitJob(binding, args)
  if (action === 'list') {
    const payload: Record<string, unknown> = { op: 'list' }
    for (const k of ['state', 'kind', 'owner']) if (present(args[k])) payload[k] = args[k]
    const body = await postQueue(binding, payload, 60000)
    if (body.ok !== true) return failureOf(body, action)
    return {
      text: formatList(
        Array.isArray(body.jobs) ? (body.jobs as Array<Record<string, unknown>>) : [],
      ),
    }
  }
  if (action === 'perf') {
    const body = await postQueue(binding, { op: 'perf' }, 60000)
    if (body.ok !== true) return failureOf(body, action)
    return { text: formatPerf((body.perf || {}) as Record<string, unknown>) }
  }
  if (!present(args.id))
    return toolError('invalid_params', {
      message: action + ' 需要 id（jobId）',
      next_action: '先 action=submit 或 action=list',
    })
  const id = text(args.id)
  if (action === 'status') {
    const body = await postQueue(binding, { op: 'status', id }, 60000)
    if (body.ok !== true) return failureOf(body, action)
    return { text: formatJob(body.job as Record<string, unknown>).join(String.fromCharCode(10)) }
  }
  if (action === 'wait') {
    const timeoutMs = Number(args.timeout_ms) || 120000
    const budget = Math.min(600000, Math.max(1000, timeoutMs)) + 30000
    const body = await postQueue(binding, { op: 'wait', id, timeout_ms: timeoutMs }, budget)
    if (body.ok !== true) return failureOf(body, action)
    return {
      text: formatWait(body.job as Record<string, unknown>, body.waitedMs, body.waitTimedOut),
    }
  }
  if (action === 'collect') {
    const body = await postQueue(
      binding,
      { op: 'collect', id, tail: Number(args.tail) || 4000 },
      60000,
    )
    if (body.ok !== true) return failureOf(body, action)
    return { text: formatCollect(body.job as Record<string, unknown>) }
  }
  // cancel
  const body = await postQueue(binding, { op: 'cancel', id }, 60000)
  if (body.ok !== true) return failureOf(body, action)
  return { text: formatCancel(body) }
}
