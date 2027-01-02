/** blender_see 的呈现层与 6.7 视图证据关联：视角/相机/序列帧文本、空帧告警与受信归属。 */
import { createHash, randomUUID } from 'node:crypto'
import { asRecord, isRecord, text } from '../../contracts/dynamic.js'
import type { AttachmentRef } from '../../utils/image.js'
import { vec3 } from './pose.js'

const LF = String.fromCharCode(10)

/** Read PNG width/height from IHDR (the only fields see needs). */
export function pngSize(png: Uint8Array): [number, number] {
  if (!png || png.length < 24 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47)
    return [0, 0]
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength)
  return [dv.getUint32(16), dv.getUint32(20)]
}

export interface ViewLike {
  png: Uint8Array
  ms: unknown
  hash: string
  meta: Record<string, unknown> | null
}

export function formatViewText(
  label: string,
  dims: { width: number; height: number },
  fv: ViewLike,
  _spec: Record<string, unknown>,
): string {
  const mt = asRecord(fv.meta)
  const extras: string[] = []
  if (label === 'camera') {
    if (mt.camera) extras.push('camera=' + text(mt.camera))
    if (mt.frame !== undefined && mt.frame !== null) extras.push('frame=' + text(mt.frame))
    if (mt.preview_only) extras.push('preview_only')
    if (mt.dof_ignored) extras.push('dof_ignored')
    if (mt.motion_blur_ignored) extras.push('motion_blur_ignored')
  }
  if (mt.fallback_from) extras.push('fallback=' + text(mt.fallback_from))
  const cov =
    mt.coverage_estimate === undefined || mt.coverage_estimate === null
      ? ''
      : ' · 覆盖 ' + (Number(mt.coverage_estimate) * 100).toFixed(2) + '%'
  return (
    'SEE ' +
    label +
    ' · ' +
    String(dims.width) +
    'x' +
    String(dims.height) +
    ' · ' +
    String(fv.ms) +
    'ms · ' +
    String(fv.png.length) +
    'B · hash ' +
    String(fv.hash) +
    (extras.length ? ' · ' + extras.join(' · ') : '') +
    cov +
    (label === 'camera'
      ? ' · 当前帧求值，未改 scene.camera / 帧 / 选择 / 用户视口'
      : ' · 场景与用户视口均未改动')
  )
}

/**
 * Attach whatever the backend said about the frame. Two shapes reach here:
 * the structured `frame_looks_empty` note, and a plain sentence — the readback
 * fallback (issue #98) and other capture-level notes are strings, and a string
 * used to be dropped on the floor.
 */
export function appendCaptureWarning(t: string, raw: unknown): string {
  if (typeof raw === 'string' && raw.trim()) return t + LF + '⚠ ' + raw.trim()
  const warning = asRecord(raw)
  if (warning.code !== 'frame_looks_empty') return t
  const sceneBbox = asRecord(warning.scene_bbox)
  const suggest = asRecord(warning.suggest)
  return (
    t +
    LF +
    '⚠ frame_looks_empty：' +
    text(warning.why || '画面里几乎只剩底色') +
    (warning.scene_bbox
      ? LF +
        '  场景 bbox：center=' +
        JSON.stringify(sceneBbox.center) +
        ' span=' +
        text(sceneBbox.span) +
        ' objects=' +
        text(sceneBbox.objects)
      : '') +
    (warning.suggest
      ? LF +
        '  建议照这组再出一次：from=' +
        JSON.stringify(suggest.from) +
        ' look_at=' +
        JSON.stringify(suggest.look_at)
      : LF + '  ' + text(warning.hint))
  )
}

export function formatSequenceText(
  label: string,
  seconds: number,
  fps: number,
  shots: Array<{ t: number; ms: number; hash: string }>,
  distinct: number,
): string {
  const avg = shots.length
    ? Math.round(shots.reduce((n, s) => n + Number(s.ms || 0), 0) / shots.length)
    : 0
  const parts = [
    'SEE sequence(' +
      label +
      ') · ' +
      String(seconds) +
      's @' +
      String(fps) +
      'fps → ' +
      String(shots.length) +
      ' 帧 · 平均 ' +
      String(avg) +
      'ms/帧 · 不同画面 ' +
      String(distinct) +
      '/' +
      String(shots.length) +
      (distinct <= 1 ? ' · static=true' : ''),
  ]
  const timeline = shots.map((s, i) => String(i) + '@' + String(s.t) + 'ms:' + s.hash).join(' ')
  if (timeline) parts.push('timeline ' + timeline)
  return parts.join(LF)
}

export const VIEW_EVIDENCE_SERVICE = 'modelingViewEvidence'
export const VIEW_EVIDENCE_MARKER = 'VIEW_EVIDENCE '

export type ViewEvidenceViewpoint = 'viewport' | 'camera' | 'custom'
export type ViewEvidenceResourceKind =
  'object' | 'mesh' | 'material' | 'modifier' | 'node_tree' | 'scene_setting'

export type ViewEvidenceUnattributedReason =
  | 'no_source'
  | 'no_attachment'
  | 'deduplicated'
  | 'unsupported_view'
  | 'missing_scope'
  | 'invalid_capture'
  | 'not_attributed'
  | 'source_rejected'
  | 'revision_changed'
  | 'source_error'

export interface ViewEvidenceResourceRef {
  id: string
  kind: ViewEvidenceResourceKind
  revision: number
  generation: number
}

export interface ViewEvidencePose {
  view_matrix: number[][] | null
  proj_matrix: number[][] | null
  from: number[] | null
  look_at: number[] | null
  lens: number | null
  ortho: boolean
  ortho_scale: number | null
}

export interface ViewEvidenceCaptureRequest {
  capture_id: string
  session_id: string
  instance_id: string
  content_sha256: string
  viewpoint: ViewEvidenceViewpoint
  width: number
  height: number
  camera: string | null
  frame: number | null
  pose: ViewEvidencePose
}

export interface ViewEvidenceBinding {
  capture_id: string
  session_id: string
  instance_id: string
  content_sha256: string
  target: ViewEvidenceResourceRef
}

export interface ViewEvidenceSource {
  bindViewCapture(
    request: ViewEvidenceCaptureRequest,
  ): ViewEvidenceBinding | null | Promise<ViewEvidenceBinding | null>
  currentResource(
    resourceId: string,
  ):
    ViewEvidenceResourceRef | null | undefined | Promise<ViewEvidenceResourceRef | null | undefined>
}

export type ViewEvidenceOutcome =
  | {
      attributed: true
      target: ViewEvidenceResourceRef
      viewpoint: ViewEvidenceViewpoint
      camera: string | null
      frame: number | null
      pose: ViewEvidencePose
      size: { width: number; height: number }
      content_sha256: string
      attachment_id: string
    }
  | { attributed: false; reason: ViewEvidenceUnattributedReason }

export interface ViewEvidenceCaptureFacts {
  captureId?: string
  viewpoint: ViewEvidenceViewpoint
  full: boolean
  png: Uint8Array
  meta: Record<string, unknown>
  dedupe: { dup: boolean; repeats: number }
  attachment: AttachmentRef | null
  sessionId?: string
  instanceId: string
}

export type ViewEvidenceHook = (
  facts: ViewEvidenceCaptureFacts,
) => Promise<string | null> | string | null

const RESOURCE_KINDS = new Set<ViewEvidenceResourceKind>([
  'object',
  'mesh',
  'material',
  'modifier',
  'node_tree',
  'scene_setting',
])
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const SHA256 = /^[0-9a-f]{64}$/
const BINDING_KEYS = ['capture_id', 'session_id', 'instance_id', 'content_sha256', 'target']
const REF_KEYS = ['id', 'kind', 'revision', 'generation']

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value)
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}

function isPositiveSafe(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isNonNegativeSafe(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function readRef(value: unknown): ViewEvidenceResourceRef | null {
  if (!isRecord(value) || !exactKeys(value, REF_KEYS)) return null
  if (typeof value.id !== 'string' || !UUID4.test(value.id)) return null
  if (typeof value.kind !== 'string' || !RESOURCE_KINDS.has(value.kind as ViewEvidenceResourceKind))
    return null
  if (!isPositiveSafe(value.revision) || !isNonNegativeSafe(value.generation)) return null
  return {
    id: value.id,
    kind: value.kind as ViewEvidenceResourceKind,
    revision: value.revision,
    generation: value.generation,
  }
}

function readBinding(value: unknown): ViewEvidenceBinding | null {
  if (!isRecord(value) || !exactKeys(value, BINDING_KEYS)) return null
  if (typeof value.capture_id !== 'string' || !value.capture_id) return null
  if (typeof value.session_id !== 'string' || !value.session_id) return null
  if (typeof value.instance_id !== 'string' || !value.instance_id) return null
  if (typeof value.content_sha256 !== 'string' || !SHA256.test(value.content_sha256)) return null
  const target = readRef(value.target)
  if (!target) return null
  return {
    capture_id: value.capture_id,
    session_id: value.session_id,
    instance_id: value.instance_id,
    content_sha256: value.content_sha256,
    target,
  }
}

function sameRef(left: ViewEvidenceResourceRef, right: ViewEvidenceResourceRef): boolean {
  return (
    left.id === right.id &&
    left.kind === right.kind &&
    left.revision === right.revision &&
    left.generation === right.generation
  )
}

function readSource(ctx: unknown): ViewEvidenceSource | null {
  if (!isRecord(ctx) || typeof ctx.get !== 'function') return null
  let candidate: unknown
  try {
    candidate = (ctx.get as (name: string) => unknown).call(ctx, VIEW_EVIDENCE_SERVICE)
  } catch {
    return null
  }
  if (!isRecord(candidate)) return null
  if (typeof candidate.bindViewCapture !== 'function') return null
  if (typeof candidate.currentResource !== 'function') return null
  return candidate as unknown as ViewEvidenceSource
}

export function viewContentSha256(png: Uint8Array): string {
  return createHash('sha256').update(png).digest('hex')
}

export async function resolveTrustedViewEvidence(
  ctx: unknown,
  request: ViewEvidenceCaptureRequest,
  attachmentId: string,
): Promise<ViewEvidenceOutcome> {
  if (typeof attachmentId !== 'string' || !attachmentId.trim()) {
    return { attributed: false, reason: 'no_attachment' }
  }
  const source = readSource(ctx)
  if (!source) return { attributed: false, reason: 'no_source' }
  const expected = {
    capture_id: request.capture_id,
    session_id: request.session_id,
    instance_id: request.instance_id,
    content_sha256: request.content_sha256,
  }
  let raw: unknown
  try {
    raw = await source.bindViewCapture(structuredClone(request))
  } catch {
    return { attributed: false, reason: 'source_error' }
  }
  if (raw === null || raw === undefined) return { attributed: false, reason: 'not_attributed' }
  const binding = readBinding(raw)
  if (
    !binding ||
    binding.capture_id !== expected.capture_id ||
    binding.session_id !== expected.session_id ||
    binding.instance_id !== expected.instance_id ||
    binding.content_sha256 !== expected.content_sha256
  ) {
    return { attributed: false, reason: 'source_rejected' }
  }
  let current: unknown
  try {
    current = await source.currentResource(binding.target.id)
  } catch {
    return { attributed: false, reason: 'source_error' }
  }
  if (current === null || current === undefined) {
    return { attributed: false, reason: 'revision_changed' }
  }
  const stamp = readRef(current)
  if (!stamp) return { attributed: false, reason: 'source_rejected' }
  if (!sameRef(stamp, binding.target)) {
    return { attributed: false, reason: 'revision_changed' }
  }
  return attributedView(request, binding.target, attachmentId)
}

function attributedView(
  request: ViewEvidenceCaptureRequest,
  target: ViewEvidenceResourceRef,
  attachmentId: string,
): ViewEvidenceOutcome {
  return {
    attributed: true,
    target,
    viewpoint: request.viewpoint,
    camera: request.camera,
    frame: request.frame,
    pose: request.pose,
    size: { width: request.width, height: request.height },
    content_sha256: request.content_sha256,
    attachment_id: attachmentId,
  }
}

export function formatViewEvidenceLine(outcome: ViewEvidenceOutcome): string {
  return VIEW_EVIDENCE_MARKER + JSON.stringify(outcome)
}

function matrix4(value: unknown): number[][] | null {
  if (!Array.isArray(value)) return null
  if (
    value.length === 16 &&
    value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  ) {
    const flat = value as number[]
    return [0, 4, 8, 12].map((start) => flat.slice(start, start + 4))
  }
  if (
    value.length === 4 &&
    value.every(
      (row) =>
        Array.isArray(row) &&
        row.length === 4 &&
        row.every((entry) => typeof entry === 'number' && Number.isFinite(entry)),
    )
  ) {
    return (value as number[][]).map((row) => [...row])
  }
  return null
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function poseFromCapture(meta: Record<string, unknown>): ViewEvidencePose {
  const from = vec3(meta.from)
  const lookAt = vec3(meta.look_at)
  return {
    view_matrix: matrix4(meta.view_matrix),
    proj_matrix: matrix4(meta.proj_matrix),
    from: from ? [...from] : null,
    look_at: lookAt ? [...lookAt] : null,
    lens: finiteNumber(meta.lens),
    ortho: meta.ortho === true,
    ortho_scale: finiteNumber(meta.ortho_scale),
  }
}

function captureSize(
  png: Uint8Array,
  meta: Record<string, unknown>,
): { width: number; height: number } | null {
  const [width, height] = pngSize(png)
  if (isPositiveSafe(width) && isPositiveSafe(height)) return { width, height }
  const metaWidth = Number(meta.width)
  const metaHeight = Number(meta.height)
  if (isPositiveSafe(metaWidth) && isPositiveSafe(metaHeight)) {
    return { width: metaWidth, height: metaHeight }
  }
  return null
}

function cameraOf(meta: Record<string, unknown>, viewpoint: ViewEvidenceViewpoint): string | null {
  if (viewpoint !== 'camera') return null
  if (typeof meta.camera !== 'string') return null
  const value = meta.camera.trim()
  return value ? value.slice(0, 200) : null
}

function frameOf(meta: Record<string, unknown>, viewpoint: ViewEvidenceViewpoint): number | null {
  if (viewpoint !== 'camera') return null
  return finiteNumber(meta.frame)
}

// The kernel compares the live committed state on both sides of draw_view3d.
// Check the Gateway's reply against local facts, never an id supplied in tool args.
function nativeView(
  facts: ViewEvidenceCaptureFacts,
  request: ViewEvidenceCaptureRequest,
  attachment: AttachmentRef,
): ViewEvidenceOutcome {
  const { meta, png, captureId } = facts
  if (meta.view_evidence === null) return { attributed: false, reason: 'not_attributed' }
  const binding = readBinding(meta.view_evidence)
  if (
    !binding ||
    !captureId ||
    !UUID4.test(captureId) ||
    binding.capture_id !== captureId ||
    binding.session_id !== request.session_id ||
    binding.instance_id !== request.instance_id ||
    binding.content_sha256 !== request.content_sha256 ||
    binding.target.kind !== 'object'
  ) {
    return { attributed: false, reason: 'source_rejected' }
  }
  const [width, height] = pngSize(png)
  const mode = { viewport: 'current', custom: 'viewport', camera: 'camera' }[request.viewpoint]
  if (
    !width ||
    !height ||
    meta.width !== width ||
    meta.height !== height ||
    attachment.width !== width ||
    attachment.height !== height ||
    attachment.bytes !== png.length ||
    attachment.mediaType !== 'image/png' ||
    meta.mode !== mode ||
    meta.viewpoint !== (request.viewpoint === 'viewport' ? 'current' : request.viewpoint) ||
    meta.fallback_from ||
    !request.pose.view_matrix ||
    !request.pose.proj_matrix ||
    !Number.isSafeInteger(request.frame) ||
    (request.viewpoint === 'camera' && !request.camera)
  ) {
    return { attributed: false, reason: 'invalid_capture' }
  }
  return attributedView(request, binding.target, attachment.attachmentId)
}

export function createViewEvidenceHook(ctx: unknown): ViewEvidenceHook {
  return async (facts) => {
    if (facts.full) return formatViewEvidenceLine({ attributed: false, reason: 'unsupported_view' })
    if (facts.dedupe.dup) {
      return formatViewEvidenceLine({ attributed: false, reason: 'deduplicated' })
    }
    const attachment = facts.attachment
    if (!attachment || typeof attachment.attachmentId !== 'string' || !attachment.attachmentId) {
      return formatViewEvidenceLine({ attributed: false, reason: 'no_attachment' })
    }
    const sessionId = typeof facts.sessionId === 'string' ? facts.sessionId.trim() : ''
    const instanceId = typeof facts.instanceId === 'string' ? facts.instanceId.trim() : ''
    if (!sessionId || !instanceId) {
      return formatViewEvidenceLine({ attributed: false, reason: 'missing_scope' })
    }
    const size = captureSize(facts.png, facts.meta)
    if (!size) return formatViewEvidenceLine({ attributed: false, reason: 'invalid_capture' })
    const native = Object.hasOwn(facts.meta, 'view_evidence')
    const request: ViewEvidenceCaptureRequest = {
      capture_id: facts.captureId ?? randomUUID(),
      session_id: sessionId,
      instance_id: instanceId,
      content_sha256: viewContentSha256(facts.png),
      viewpoint: facts.viewpoint,
      width: size.width,
      height: size.height,
      camera: cameraOf(facts.meta, facts.viewpoint),
      frame: native ? finiteNumber(facts.meta.frame) : frameOf(facts.meta, facts.viewpoint),
      pose: poseFromCapture(facts.meta),
    }
    const outcome = native
      ? nativeView(facts, request, attachment)
      : await resolveTrustedViewEvidence(ctx, request, attachment.attachmentId)
    return formatViewEvidenceLine(outcome)
  }
}
