/**
 * blender_see 的采集实现：camera / full / viewport|custom 三条通道。
 *
 * 只碰 /view 与 /frame.png，不执行脚本、不改场景；去重键交给 frame-cache。
 */
import { createHash, randomUUID } from 'node:crypto'
import { BACKEND_HINT } from '../../constants.js'
import { execCaller } from '../../contracts/exec-context.js'
import { asRecord, text } from '../../contracts/dynamic.js'
import type { HostContext } from '../../host/context.js'
import { fetchFrame, fetchView, type FrameResult } from '../../gateway-client/frame.js'
import { dedupeNote, FRAME_CACHE, frameDedupe } from '../../utils/frame-cache.js'
import { toAttachment } from '../../utils/image.js'
import { toolError } from '../errors.js'
import { publishNotice, publishView } from '../shared/session.js'
import { vec3 } from './pose.js'
import {
  appendCaptureWarning,
  formatViewText,
  pngSize,
  type ViewEvidenceCaptureFacts,
  type ViewEvidenceHook,
  type ViewLike,
} from './presenter.js'
import type { FramePlan } from './validate.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

const DEFAULT_WIDTH = 1024
const DEFAULT_HEIGHT = 576

export function failureFromView(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function mat4(v: unknown): number[][] | undefined {
  if (!Array.isArray(v)) return undefined
  if (v.length === 16 && v.every((x) => typeof x === 'number')) {
    const flat = v.map(Number)
    return [0, 4, 8, 12].map((i) => flat.slice(i, i + 4))
  }
  if (v.length !== 4) return undefined
  const rows: number[][] = []
  for (const row of v) {
    if (!Array.isArray(row) || row.length !== 4) return undefined
    rows.push(row.map(Number))
  }
  return rows
}

export function poseFromMeta(
  mt: Record<string, unknown>,
  viewpoint: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    viewpoint,
    viewMatrix: mat4(mt.view_matrix),
    projection: mat4(mt.proj_matrix),
    width: Number(mt.width) || undefined,
    height: Number(mt.height) || undefined,
    from: vec3(mt.from),
    lookAt: vec3(mt.look_at),
    lens: typeof mt.lens === 'number' ? mt.lens : undefined,
    ortho: mt.ortho === true,
    orthoScale: typeof mt.ortho_scale === 'number' ? mt.ortho_scale : undefined,
    followUser: false,
    ...extra,
  }
}

// 不同宿主上下文独立回传附件。只保留弱引用，去重记录仍受原缓存的 32 项上限约束。
const hostScopes = new WeakMap<HostContext, string>()
const pendingSaves = new WeakMap<object, Promise<unknown>>()

function frameKey(
  ctx: HostContext,
  channel: string,
  sessionId: string | undefined,
  instanceId: string,
) {
  let scope = hostScopes.get(ctx)
  if (!scope) {
    scope = randomUUID()
    hostScopes.set(ctx, scope)
  }
  const caller = execCaller()
  const parts = [
    scope,
    caller?.hostId,
    caller?.dshSessionId,
    caller?.agentId,
    sessionId,
    instanceId,
    channel,
  ]
  return 'see:' + createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

async function attachFrame(
  ctx: HostContext,
  frame: FrameResult,
  plan: FramePlan,
  channel: string,
  sessionId: string | undefined,
  instanceId: string,
) {
  const key = frameKey(ctx, channel, sessionId, instanceId)
  // frameDedupe 先占位。同图并发请求等保存完成后再决定，失败后可直接重试。
  while (!plan.force) {
    const previous = FRAME_CACHE.get(key)
    const pending = previous && previous.hash === frame.hash && pendingSaves.get(previous)
    if (!pending) break
    await pending
  }
  const dedupe = frameDedupe(key, frame.hash, plan.force)
  if (dedupe.dup) return { dedupe, attachment: null }
  const entry = FRAME_CACHE.get(key)
  const label = plan.full ? 'full' : plan.viewpoint
  const save = toAttachment(ctx, frame.png, 'see-' + label + '-' + String(Date.now()) + '.png')
  if (entry) pendingSaves.set(entry, save)
  const { ref } = await save
  if (entry) pendingSaves.delete(entry)
  const attachment = typeof ref?.attachmentId === 'string' && ref.attachmentId.trim() ? ref : null
  // 并发 force 或画面变化可能已替换记录，不能误删后来交付的帧。
  if (!attachment && FRAME_CACHE.get(key) === entry) FRAME_CACHE.delete(key)
  return { dedupe, attachment }
}

async function appendEvidence(
  out: Record<string, unknown>,
  evidence: ViewEvidenceHook | undefined,
  facts: ViewEvidenceCaptureFacts,
): Promise<void> {
  if (!evidence) return
  try {
    const line = await evidence(facts)
    if (typeof line === 'string' && line) {
      out.text = text(out.text) + String.fromCharCode(10) + line
    }
  } catch {
    /* evidence is additive; a successful capture must still return its frame */
  }
}

/** 相机视角：当前帧 evaluated 相机；PANO 明确指向 blender_run。 */
export async function captureCamera(
  ctx: HostContext,
  binding: GatewayBinding,
  plan: FramePlan,
  maxSize: unknown,
  sessionId?: string,
  instanceId = '',
  evidence?: ViewEvidenceHook,
): Promise<unknown> {
  const captureId = evidence ? randomUUID() : undefined
  let fv
  try {
    fv = await fetchView(
      binding.client,
      {
        mode: 'camera',
        camera: plan.camera || '',
        max_size: Number(maxSize) || DEFAULT_WIDTH,
      },
      180000,
      instanceId,
      sessionId,
      captureId,
    )
  } catch (e: unknown) {
    const msg = failureFromView(e)
    if (/unsupported|pano|panorama/i.test(msg))
      return toolError('unsupported', {
        message: '相机视角不支持：' + text(msg),
        next_action: 'PANO 相机请用 blender_run(kind=render) 走最终渲染',
      })
    return toolError('backend_error', {
      message: 'SEE camera 失败 · ' + text(msg),
      next_action: BACKEND_HINT,
    })
  }
  const mt = asRecord(fv.meta)
  const width = Number(mt.width) || 0
  const height = Number(mt.height) || 0
  const { dedupe, attachment } = await attachFrame(ctx, fv, plan, 'camera', sessionId, instanceId)
  const dims = { width, height }
  let t = formatViewText('camera', dims, fv as unknown as ViewLike, {})
  if (dedupe.dup) t += dedupeNote(dedupe.repeats)
  const out: Record<string, unknown> = { text: appendCaptureWarning(t, mt.warning) }
  if (attachment) out.image = attachment
  if (sessionId)
    await publishView(
      binding,
      sessionId,
      poseFromMeta(mt, 'camera', {
        camera: text(mt.camera) || plan.camera || '',
        frame: mt.frame,
      }),
    )
  await appendEvidence(out, evidence, {
    captureId,
    viewpoint: 'camera',
    full: false,
    png: fv.png,
    meta: mt,
    dedupe,
    attachment,
    sessionId,
    instanceId,
  })
  return out
}

/** 整窗口截图（仅 frame + viewport + full=true，固定 1024 长边）。 */
export async function captureFull(
  ctx: HostContext,
  binding: GatewayBinding,
  plan: FramePlan,
  sessionId?: string,
  instanceId = '',
  evidence?: ViewEvidenceHook,
): Promise<unknown> {
  // No area means the whole window (screen.screenshot); an explicit area keeps
  // the single-editor grab for callers that asked for one.
  const area = plan.area === undefined || plan.area === null ? null : Number(plan.area)
  let fr
  try {
    fr = await fetchFrame(binding.client, DEFAULT_WIDTH, true, area, instanceId, sessionId)
  } catch (e: unknown) {
    return toolError('backend_error', {
      message: 'SEE full 失败 · ' + text(failureFromView(e)),
      next_action: BACKEND_HINT,
    })
  }
  const [width, height] = pngSize(fr.png)
  const channel = 'full:' + String(area ?? 'window')
  const { dedupe, attachment } = await attachFrame(ctx, fr, plan, channel, sessionId, instanceId)
  let t =
    'SEE full · ' +
    String(width) +
    'x' +
    String(height) +
    ' · ' +
    String(fr.ms) +
    'ms · ' +
    String(fr.png.length) +
    'B · hash ' +
    String(fr.hash) +
    String.fromCharCode(10) +
    (area === null ? '整窗 screen.screenshot：' : '单个编辑器 area=' + String(area) + '：') +
    '抓的是窗口帧缓冲，Blender 窗口不在前台/被遮挡时可能缺内容；' +
    '要可信画面请用 viewpoint=custom 或 camera。'
  if (dedupe.dup) t += dedupeNote(dedupe.repeats)
  const out: Record<string, unknown> = { text: t }
  if (attachment) out.image = attachment
  if (sessionId) await publishNotice(binding, sessionId, 'SEE full · 整窗口截图，未记录观察位姿')
  await appendEvidence(out, evidence, {
    viewpoint: 'viewport',
    full: true,
    png: fr.png,
    meta: {},
    dedupe,
    attachment,
    sessionId,
    instanceId,
  })
  return out
}

function viewSpec(plan: FramePlan): Record<string, unknown> {
  const dims = plan.dims || {
    aspect: '16:9',
    maxSize: DEFAULT_WIDTH,
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
  }
  if (plan.viewpoint === 'custom')
    return {
      mode: 'viewport',
      from: plan.from,
      look_at: plan.lookAt,
      lens: plan.lens,
      ortho: plan.ortho,
      ortho_scale: plan.orthoScale,
      width: dims.width,
      height: dims.height,
      shading: plan.shading,
      overlays: plan.overlays,
      diagnostics: plan.diagnostics,
    }
  return { mode: 'current', width: dims.width, height: dims.height }
}

async function publishPlanView(
  binding: GatewayBinding,
  sessionId: string,
  plan: FramePlan,
  mt: Record<string, unknown>,
): Promise<void> {
  await publishView(binding, sessionId, poseFromMeta(mt, plan.viewpoint))
}

/** viewport（离屏当前视口）或 custom（离屏固定机位）。 */
export async function captureView(
  ctx: HostContext,
  binding: GatewayBinding,
  plan: FramePlan,
  sessionId?: string,
  instanceId = '',
  evidence?: ViewEvidenceHook,
): Promise<unknown> {
  const spec = viewSpec(plan)
  const captureId = evidence ? randomUUID() : undefined
  let fv
  try {
    fv = await fetchView(binding.client, spec, 180000, instanceId, sessionId, captureId)
  } catch (e: unknown) {
    return toolError('backend_error', {
      message: 'SEE ' + plan.viewpoint + ' 失败 · ' + text(failureFromView(e)),
      next_action: BACKEND_HINT,
    })
  }
  const dims = plan.dims || {
    aspect: '16:9',
    maxSize: DEFAULT_WIDTH,
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
  }
  const channel =
    plan.viewpoint === 'custom'
      ? 'custom:' + JSON.stringify(spec)
      : 'current:' + String(dims.width) + 'x' + String(dims.height)
  const { dedupe, attachment } = await attachFrame(ctx, fv, plan, channel, sessionId, instanceId)
  const mt = asRecord(fv.meta)
  let t = formatViewText(plan.viewpoint, dims, fv as unknown as ViewLike, spec)
  if (dedupe.dup) t += dedupeNote(dedupe.repeats)
  t = appendCaptureWarning(t, mt.warning)
  const out: Record<string, unknown> = { text: t }
  if (attachment) out.image = attachment
  if (sessionId) await publishPlanView(binding, sessionId, plan, mt)
  await appendEvidence(out, evidence, {
    captureId,
    viewpoint: plan.viewpoint,
    full: false,
    png: fv.png,
    meta: mt,
    dedupe,
    attachment,
    sessionId,
    instanceId,
  })
  return out
}
