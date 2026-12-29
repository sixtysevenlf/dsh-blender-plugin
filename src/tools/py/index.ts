/** blender_py：在 ready 的 GUI 会话里执行 Python（不启动 headless）。 */
import { vTool } from '../../contracts/tool.js'
import { DESCRIPTION, TOOL_NAME, type Args } from './schema.js'
import { render } from './present.js'
import type { HostContext } from '../../host/context.js'
import { T } from '../../constants.js'
import { requireReadySession } from '../shared/session.js'
import { executePy, executePyFenced } from './execute.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'

/**
 * 4.9 接缝：脚本外部编辑栅栏的中性惰性选择器。
 * 组合根注入 rollout 选择器；工具层不解析开关，也不导入 modeling。
 */
export type ExternalFenceSelector = <A, B>(legacy: () => A, candidate: () => B) => A | B

/** 4.9 候选入口：原脚本单次执行语义不变，经同一 exclusive 通道发布外部变更栅栏。 */
async function executeFencedPy(
  ctx: HostContext,
  binding: GatewayBinding,
  args: Record<string, unknown>,
  session: Record<string, unknown>,
): Promise<unknown> {
  return executePyFenced(ctx, binding, args, session)
}

function buildPyTool(
  ctx: HostContext,
  binding: GatewayBinding,
  externalFence?: ExternalFenceSelector,
) {
  return vTool(TOOL_NAME, {
    description: DESCRIPTION,
    render,
    isConcurrencySafe: () => false,
    timeoutMs: T.act,
    async execute(args: Args) {
      const ready = await requireReadySession(
        binding,
        undefined,
        String(args.session_id || '').trim(),
      )
      if (!ready.ok) return ready.failure
      const input = args as unknown as Record<string, unknown>
      const legacy = () => executePy(ctx, binding, input, ready.session)
      const candidate = () => executeFencedPy(ctx, binding, input, ready.session)
      return externalFence ? externalFence(legacy, candidate) : legacy()
    },
  })
}

export function registerPy(
  ctx: HostContext,
  binding: GatewayBinding,
  externalFence?: ExternalFenceSelector,
): void {
  ctx.effect(
    () => ctx.tools.register(buildPyTool(ctx, binding, externalFence)),
    'dsh-blender-plugin: py',
  )
}
