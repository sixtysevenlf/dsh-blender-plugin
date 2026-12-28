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
  if (!code && !file)
    return toolError('invalid_params', {
      message: 'PY 需要 code 或 file 之一',
      next_action: '给 code（短 Python）或 file（磁盘上的 .py 脚本路径）',
    })
  const r = await gatewayPost(
    binding.client,
    '/act',
    {
      code: code,
      file: file,
      py: true,
      instanceId: String(session.instanceId || ''),
      sessionId: String(session.id || ''),
      waitMs: Number(args.wait_ms) || 0,
      timeoutMs: 180000,
    },
    200000,
  )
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
