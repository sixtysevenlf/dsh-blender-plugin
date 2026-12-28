/** blender_see：GUI 视点捕获（viewpoint=viewport|camera|custom，mode=frame|sequence）。 */
import { vTool } from '../../contracts/tool.js'
import { DESCRIPTION, TOOL_NAME, type Args } from './schema.js'
import { render } from './present.js'
import type { HostContext } from '../../host/context.js'
import { T } from '../../constants.js'
import { requireReadySession } from '../shared/session.js'
import { createViewEvidenceHook } from './presenter.js'
import { executeSee } from './execute.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

/**
 * 6.7 接缝：视图证据关联的中性惰性选择器。
 * 组合根注入 rollout 选择器；工具层不解析开关，也不导入 modeling。
 */
export type ViewEvidenceSelector = <A, B>(legacy: () => A, candidate: () => B) => A | B

/** 6.7 候选入口：保留既有捕获/去重/回传，只在受信来源确认时追加视图证据。 */
async function captureWithViewEvidence(
  ctx: HostContext,
  binding: GatewayBinding,
  args: Record<string, unknown>,
  session: Record<string, unknown>,
): Promise<unknown> {
  return executeSee(ctx, binding, args, session, { evidence: createViewEvidenceHook(ctx) })
}

function buildSeeTool(
  ctx: HostContext,
  binding: GatewayBinding,
  viewEvidence?: ViewEvidenceSelector,
) {
  return vTool(TOOL_NAME, {
    description: DESCRIPTION,
    render,
    isConcurrencySafe: () => true,
    timeoutMs: T.watch,
    async execute(args: Args) {
      const ready = await requireReadySession(
        binding,
        undefined,
        String(args.session_id || '').trim(),
      )
      if (!ready.ok) return ready.failure
      const input = args as unknown as Record<string, unknown>
      const legacy = () => executeSee(ctx, binding, input, ready.session)
      const candidate = () => captureWithViewEvidence(ctx, binding, input, ready.session)
      return viewEvidence ? viewEvidence(legacy, candidate) : legacy()
    },
  })
}

export function registerSee(
  ctx: HostContext,
  binding: GatewayBinding,
  viewEvidence?: ViewEvidenceSelector,
): void {
  ctx.effect(
    () => ctx.tools.register(buildSeeTool(ctx, binding, viewEvidence)),
    'dsh-blender-plugin: see',
  )
}
