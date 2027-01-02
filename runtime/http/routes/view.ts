import { createHash } from 'node:crypto'
import { sessionReadGateFor } from '../session-gate.js'
import { objArg } from './deps.js'
import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { errorMessage, errorField } from '../../core/json.js'

export function viewHeader(
  meta: Record<string, unknown>,
  evidence?: Record<string, unknown> | null,
): string {
  const spec = objArg(meta.spec)
  const matrix = objArg(meta.matrix)
  const capture = objArg(meta.meta)
  const from = Array.isArray(spec.from) ? spec.from : null
  const lookAt = Array.isArray(spec.look_at) ? spec.look_at : null
  const payload: Record<string, unknown> = {
    view_evidence: evidence,
    mode: String(meta.mode || '').slice(0, 64),
    ms: meta.ms,
    path: meta.path,
    width: meta.width,
    height: meta.height,
    coverage_estimate: meta.coverage_estimate,
    objects_in_frame: meta.objects_in_frame,
    min_margin_px: meta.min_margin_px,
    scene_bbox: meta.scene_bbox,
    warning: typeof meta.warning === 'string' ? meta.warning.slice(0, 512) : meta.warning,
    fallback_from: meta.fallback_from,
    view_matrix: matrix.view || null,
    proj_matrix: matrix.proj || null,
    from,
    look_at: lookAt,
    lens: typeof spec.lens === 'number' ? spec.lens : null,
    ortho: spec.ortho === true,
    ortho_scale: typeof spec.ortho_scale === 'number' ? spec.ortho_scale : null,
    sensor: typeof spec.sensor === 'number' ? spec.sensor : null,
    viewpoint:
      spec.mode === 'viewport' && (from || lookAt)
        ? 'custom'
        : typeof spec.mode === 'string'
          ? spec.mode
          : null,
    camera: meta.camera ?? null,
    frame: meta.frame ?? null,
    preview_only: meta.preview_only === true,
    dof_ignored: meta.dof_ignored === true,
    motion_blur_ignored: meta.motion_blur_ignored === true,
    pixel_aspect: meta.pixel_aspect ?? null,
    shading_used: capture.shading_used || null,
    region: capture.region || null,
  }
  let text = JSON.stringify(payload)
  if (text.length > 6000) {
    payload.path = null
    payload.coverage_estimate = null
    payload.objects_in_frame = null
    payload.scene_bbox = null
    payload.region = null
    text = JSON.stringify(payload)
  }
  if (text.length > 6000) {
    text = JSON.stringify({
      view_evidence: evidence,
      mode: payload.mode,
      width: payload.width,
      height: payload.height,
      view_matrix: payload.view_matrix,
      proj_matrix: payload.proj_matrix,
      from: payload.from,
      look_at: payload.look_at,
      lens: payload.lens,
      ortho: payload.ortho,
      ortho_scale: payload.ortho_scale,
      viewpoint: payload.viewpoint,
      camera: payload.camera,
      frame: payload.frame,
    })
  }
  return encodeURIComponent(text)
}

// The nonce correlates the response only. Identity comes from the read-gated registry.
function captureSession(E: HttpRouteDeps, ctx: RequestContext) {
  const { sessionId, instanceId } = ctx.payload
  if (!ctx.caller || typeof sessionId !== 'string' || !sessionId || !instanceId) return null
  const session = E.sessionRegistry.getSession(sessionId)
  if (session?.id !== sessionId || session.instanceId !== instanceId || session.status !== 'ready')
    return null
  return sessionReadGateFor(ctx.caller, E.sessionRegistry, ctx.payload) ? null : session
}

// HTTP 路由 /view：自定义视角
export function createViewRoutes(E: HttpRouteDeps) {
  const { engine, pushRtt, stats } = E
  return {
    async view(ctx: RequestContext): Promise<void> {
      const payload = ctx.payload
      const t0 = Date.now()
      try {
        const requested = ctx.query?.get('capture_id')
        const session =
          !payload.asJson &&
          requested &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requested)
            ? captureSession(E, ctx)
            : null
        const spec = { ...payload }
        delete spec.view_evidence
        delete spec.capture_id
        if (session) spec.capture_id = requested
        const out = objArg(
          await engine.view(
            spec,
            payload.instanceId === undefined ? '' : String(payload.instanceId),
          ),
        )
        const meta = objArg(out.meta)
        stats.views++
        stats.lastViewMs = Date.now() - t0
        pushRtt('view', stats.lastViewMs)
        stats.lastError = null
        if (payload.asJson) {
          ctx.json(200, { ok: true, ms: Date.now() - t0, meta: out.meta })
          return
        }
        const png = out.png
        let evidence: Record<string, unknown> | null | undefined = requested ? null : undefined
        if (session && captureSession(E, ctx) === session && Buffer.isBuffer(png)) {
          const proof = objArg(meta.view_evidence)
          if (
            meta.ok === true &&
            meta.mode === spec.mode &&
            !meta.fallback_from &&
            proof.capture_id === requested &&
            Object.keys(proof).length === 3 &&
            proof.content_sha256 === createHash('sha256').update(png).digest('hex') &&
            proof.target
          ) {
            evidence = {
              capture_id: requested,
              session_id: session.id,
              instance_id: session.instanceId,
              content_sha256: proof.content_sha256,
              target: proof.target,
            }
          }
        }
        ctx.raw(
          200,
          {
            'content-type': 'image/png',
            'cache-control': 'no-store',
            // ⚠ 实测坑（v0.9.1）：HTTP 头值不能含非 ASCII —— warning 里有中文，直接塞会 502 "Invalid character in header content"。
            // 所以整段 URL 编码后再放头里（客户端 decodeURIComponent 还原）。
            'x-dsh-view': viewHeader(meta, evidence),
          },
          typeof png === 'string' || Buffer.isBuffer(png) ? png : undefined,
        )
      } catch (e) {
        stats.lastError = errorMessage(e)
        ctx.json(502, {
          ok: false,
          error: stats.lastError,
          diagnosis: errorField(e, 'diagnosis') || null,
        })
      }
      return
    },
  }
}
