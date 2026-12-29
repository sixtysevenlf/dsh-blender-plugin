/** 模型工具面（3.1）：恰好 6 个工具，一个工具一条产品边界。 */
import type { HostContext } from '../host/context.js'
import type { GatewayBinding } from '../host/gateway-binding.js'
import { registerSession } from './session/index.js'
import { registerOp, type ModelingOpBinding } from './op/index.js'
import { registerPy, type ExternalFenceSelector } from './py/index.js'
import { registerSee, type ViewEvidenceSelector } from './see/index.js'
import { registerRun } from './run/index.js'
import type { HeadlessBatchBinding } from './run/execute.js'
import { registerInspect } from './inspect/index.js'
import { legacyToolHint } from './migration.js'

/** 中性工具接缝：仅由组合根注入惰性选择器，工具层不解析开关或推导目标。 */
export interface ToolSurfaceSelectors {
  externalFence?: ExternalFenceSelector
  viewEvidence?: ViewEvidenceSelector
  workflowStatus?: (exec?: unknown) => string
  headlessBatch?: HeadlessBatchBinding
}

export function registerTools(
  ctx: HostContext,
  binding: GatewayBinding,
  modeling?: ModelingOpBinding,
  selectors?: ToolSurfaceSelectors,
): void {
  // 会话 → 算子 → 执行 → 观察 → 作业 → 只读检查
  registerSession(ctx, binding, selectors?.workflowStatus)
  registerOp(ctx, binding, modeling)
  registerPy(ctx, binding, selectors?.externalFence)
  registerSee(ctx, binding, selectors?.viewEvidence)
  registerRun(ctx, binding, selectors?.headlessBatch)
  registerInspect(ctx, binding)
  // 旧工具名不再注册；预执行 guard 把 UNKNOWN_TOOL 变成「改用哪个工具」的提示。
  ctx.effect(
    () => ctx.tools.guard((exec) => legacyToolHint(exec.name)),
    'dsh-blender-plugin: legacy-tool-migration-hint',
  )
}
