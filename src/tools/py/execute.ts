/** blender_py：在 ready 的 GUI 会话里执行 agent 写的 Python（GET /act 路径）。 */
import { ensureGateway } from '../shared/gateway.js'
import { gatewayPost } from '../../gateway-client/index.js'
import { leasedText } from '../../gateway-client/payload.js'
import { fetchFrame } from '../../gateway-client/frame.js'
import { isRecord, text } from '../../contracts/dynamic.js'
import type { HostContext } from '../../host/context.js'
import { dedupeNote, frameDedupe } from '../../utils/frame-cache.js'
import { toAttachment } from '../../utils/image.js'
import { redactSecrets, toolError } from '../errors.js'
import { gatewayFailure } from '../shared/session.js'
import { formatActText } from './envelope.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'
import { withoutAttemptRequestIds } from '../../contracts/exec-context.js'

/**
 * 4.9：固定、插件自有的外部变更栅栏探针。
 * 不拼接任何模型输入或脚本结果，只记录绕路事实并让内核按指纹推进受影响修订。
 */
const FENCE_PROBE_CODE = [
  'from dsh_blender_runtime.modeling import revisions as _dsh_fence_revisions',
  '_dsh_fence_revisions.publish_external_fence(source="blender_py")',
].join(String.fromCharCode(10))

function actRequest(
  args: Record<string, unknown>,
  session: Record<string, unknown>,
  code: string,
  file: string | null,
): Record<string, unknown> {
  return {
    code,
    file,
    py: true,
    instanceId: String(session.instanceId || ''),
    sessionId: String(session.id || ''),
    waitMs: Number(args.wait_ms) || 0,
    timeoutMs: 180000,
  }
}

function missingCodeFailure(): unknown {
  return toolError('invalid_params', {
    message: 'PY 需要 code 或 file 之一',
    next_action: '给 code（短 Python）或 file（磁盘上的 .py 脚本路径）',
  })
}

function actNotExecuted(r: Record<string, unknown>): boolean {
  if (leasedText(r) !== undefined) return true
  return typeof r.code === 'string' && r.code.length > 0
}

/** 探针失败不重试、不改写原脚本结果；下次观察仍按指纹与依赖重验证。 */
async function publishExternalFence(
  binding: GatewayBinding,
  session: Record<string, unknown>,
): Promise<void> {
  try {
    await withoutAttemptRequestIds(() =>
      gatewayPost(binding.client, '/act', actRequest({}, session, FENCE_PROBE_CODE, null), 60000),
    )
  } catch {
    /* 探针异常不影响脚本回执 */
  }
}

async function formatActResponse(
  ctx: HostContext,
  binding: GatewayBinding,
  args: Record<string, unknown>,
  session: Record<string, unknown>,
  r: Record<string, unknown>,
): Promise<unknown> {
  const lt = leasedText(r)
  if (lt) return { text: lt }
  if (r && typeof r.code === 'string' && r.code) return gatewayFailure(r, 'PY')
  if (!r || r.ok !== true) {
    const evidence: Record<string, unknown> = isRecord(r?.evidence) ? { ...r.evidence } : {}
    for (const key of [
      'requestId',
      'addonRequestId',
      'jobId',
      'traceback',
      'exception',
      'stdout',
      'stderr',
    ] as const) {
      if (r && r[key] !== undefined && evidence[key] === undefined) evidence[key] = r[key]
    }
    const root = redactSecrets(text(r?.root_cause || r?.error || r?.raw || 'unknown'))
      .split(/\r?\n/)[0]
      .trim()
    return toolError(
      'py_error',
      {
        message: 'PY 执行失败 · ' + (root || 'unknown'),
        root_cause: root || 'PY 执行失败',
        fix: '看 traceback/stderr 修脚本；脚本可以重跑。需要后台执行时用 blender_run(kind=headless)。',
        next_action:
          '看 traceback/stderr 修脚本；脚本可以重跑。需要后台执行时用 blender_run(kind=headless)。',
        evidence,
      },
      'addon',
    )
  }
  const out: Record<string, unknown> = { text: formatActText(r).join(String.fromCharCode(10)) }
  if (args.see !== false) await appendSee(ctx, binding, args, session, out)
  return out
}

/**
 * Execute code inside the GUI session's Blender. The dispatcher already
 * resolved the ready session; no path here starts a headless Blender.
 */
export async function executePy(
  ctx: HostContext,
  binding: GatewayBinding,
  args: Record<string, unknown>,
  session: Record<string, unknown>,
): Promise<unknown> {
  const unavailable = await ensureGateway(binding, 'gateway_unreachable')
  if (unavailable) return unavailable
  const code = String(args.code || '')
  const file = args.file ? String(args.file) : null
  if (!code && !file) return missingCodeFailure()
  const r = await gatewayPost(binding.client, '/act', actRequest(args, session, code, file), 200000)
  return formatActResponse(ctx, binding, args, session, r)
}

/**
 * 4.9 候选执行：原脚本仍按原样单次执行并返回原输出/异常/语义；仅在脚本可能已执行
 * （成功、异常或不清晰返回）后经同一 py:true 原生 exclusive 通道发布固定栅栏探针。
 */
export async function executePyFenced(
  ctx: HostContext,
  binding: GatewayBinding,
  args: Record<string, unknown>,
  session: Record<string, unknown>,
): Promise<unknown> {
  const unavailable = await ensureGateway(binding, 'gateway_unreachable')
  if (unavailable) return unavailable
  const code = String(args.code || '')
  const file = args.file ? String(args.file) : null
  if (!code && !file) return missingCodeFailure()
  let response: Record<string, unknown> | null = null
  let threw = false
  let thrown: unknown
  try {
    response = await gatewayPost(
      binding.client,
      '/act',
      actRequest(args, session, code, file),
      200000,
    )
  } catch (error) {
    threw = true
    thrown = error
  }
  if (response === null || !actNotExecuted(response)) {
    await publishExternalFence(binding, session)
  }
  if (threw) throw thrown
  return formatActResponse(ctx, binding, args, session, response as Record<string, unknown>)
}

/** see=true：抓一帧当前视口并附在回执上；抓图失败不影响脚本本身的回执。 */
async function appendSee(
  ctx: HostContext,
  binding: GatewayBinding,
  args: Record<string, unknown>,
  session: Record<string, unknown>,
  out: Record<string, unknown>,
): Promise<void> {
  const size = Math.max(120, Math.min(1600, Number(args.max_size || 560)))
  let f
  try {
    f = await fetchFrame(
      binding.client,
      size,
      false,
      0,
      String(session.instanceId || ''),
      String(session.id || ''),
    )
  } catch {
    return
  }
  const dd = frameDedupe('py-see:' + String(size), f.hash, !!args.force)
  if (dd.dup) {
    out.text = text(out.text) + dedupeNote(dd.repeats)
    return
  }
  const img = await toAttachment(ctx, f.png, 'py-see-' + String(Date.now()) + '.png')
  if (img.ref) out.image = img.ref
  out.text =
    text(out.text) +
    String.fromCharCode(10) +
    'SEE ' +
    String(size) +
    'px · ' +
    String(f.ms) +
    'ms · hash ' +
    f.hash
  if (!img.ref)
    out.text =
      text(out.text) + String.fromCharCode(10) + '⚠ 图片未回传：' + text(img.why || '未知原因')
}
