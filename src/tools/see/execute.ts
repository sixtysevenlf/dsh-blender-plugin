/**
 * blender_see：GUI 视点捕获（frame 单帧 / sequence 序列帧）。
 *
 * 规则来自 tool-surface spec：viewport / camera / custom 三视角，固定档位
 * 1:1、4:3、16:9；camera 只 frame；sequence 只 viewport/custom 且不执行 code、
 * 不改场景、失败不回落 worker。headless 渲染归 blender_run(kind=render)。
 */
import type { HostContext } from '../../host/context.js'
import { ensureGateway } from '../shared/gateway.js'
import { sessionIdOf } from '../shared/session.js'
import { captureCamera, captureFull, captureView } from './capture.js'
import type { ViewEvidenceHook } from './presenter.js'
import { executeSequence } from './sequence.js'
import { validate, type FramePlan, type SequencePlan } from './validate.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

function sequenceOptions(
  plan: SequencePlan,
  instanceId: string,
  sessionId?: string,
): Parameters<typeof executeSequence>[2] {
  return {
    viewpoint: plan.viewpoint,
    from: plan.from,
    lookAt: plan.lookAt,
    lens: plan.lens,
    ortho: plan.ortho,
    orthoScale: plan.orthoScale,
    shading: plan.shading,
    overlays: plan.overlays,
    width: plan.dims.width,
    height: plan.dims.height,
    seconds: plan.seconds,
    fps: plan.fps,
    sessionId,
    instanceId,
  }
}

async function captureFrame(
  ctx: HostContext,
  binding: GatewayBinding,
  plan: FramePlan,
  args: Record<string, unknown>,
  sessionId?: string,
  instanceId = '',
  evidence?: ViewEvidenceHook,
): Promise<unknown> {
  if (plan.viewpoint === 'camera')
    return captureCamera(ctx, binding, plan, args.max_size, sessionId, instanceId, evidence)
  if (plan.full) return captureFull(ctx, binding, plan, sessionId, instanceId, evidence)
  return captureView(ctx, binding, plan, sessionId, instanceId, evidence)
}

export interface ExecuteSeeOptions {
  evidence?: ViewEvidenceHook
}

export async function executeSee(
  ctx: HostContext,
  binding: GatewayBinding,
  args: Record<string, unknown>,
  session: Record<string, unknown>,
  options: ExecuteSeeOptions = {},
): Promise<unknown> {
  const unavailable = await ensureGateway(binding, 'gateway_unreachable')
  if (unavailable) return unavailable
  const plan = validate(args)
  if ('text' in plan && 'envelope' in plan) return plan
  const instanceId = String(session.instanceId || '')
  if (plan.kind === 'sequence')
    return executeSequence(
      ctx,
      binding,
      sequenceOptions(plan as SequencePlan, instanceId, sessionIdOf(session)),
    )
  return captureFrame(
    ctx,
    binding,
    plan as FramePlan,
    args,
    sessionIdOf(session),
    instanceId,
    options.evidence,
  )
}
