import { MODELING_ACTION_DESCRIPTORS } from '#shared/protocol/tool-surface.generated.js'
import type { HostContext } from '../host/context.js'
import type { ModelingOpBinding } from '../tools/op/index.js'
import type { KnowledgeSurface } from './guidance/native-catalog.js'
import type { PresetState } from './guidance/preset.js'
import type { trialPolicy } from './rollout.js'

export interface Activation {
  policy: ReturnType<typeof trialPolicy>
  preset: { readonly status: PresetState }
  knowledge: KnowledgeSurface
}

/** Report the composed preset, never agent-supplied display names, paths or environment values. */
function currentPreset(ctx: HostContext, exec: unknown) {
  try {
    const scope = (exec as { agent?: { ctx?: unknown } } | undefined)?.agent?.ctx
    if (!scope) return 'unknown'
    const presets = ctx.get('agentPresets') as
      { composedPreset?: (scope: unknown) => unknown } | undefined
    const value = presets?.composedPreset?.(scope)
    if (value === 'ptc' || value === 'blender-modeling' || value === 'blender-all') return value
    return typeof value === 'string' && value.length ? 'other' : 'unknown'
  } catch {
    return 'unknown'
  }
}

/** Align the live count with the SDK's initial registration and current capability filters. */
export function availableModelingNames(binding?: ModelingOpBinding) {
  const registered = new Set([...(binding?.ops ?? []), ...(binding?.kernel?.legalOps() ?? [])])
  return () => {
    const now = new Set(binding?.availableOps?.() ?? [])
    return MODELING_ACTION_DESCRIPTORS.filter((d) => registered.has(d.op) && now.has(d.op))
  }
}

export function workflowDiagnostic(
  ctx: HostContext,
  state: Activation,
  binding?: ModelingOpBinding,
) {
  const available = availableModelingNames(binding)
  return (exec?: unknown) => {
    const plan = state.policy.inspect()
    const actions = available()
    const count = (owner: string) => actions.filter((d) => d.owner === owner).length
    const current = currentPreset(ctx, exec)
    const entry = state.knowledge.status
    const skill = entry === 'published' || entry === 'indexed' ? 'compat' : entry
    const fields = [
      `profile=${state.policy.target}`,
      `plan=${plan.state}`,
      `source=${plan.origin}`,
      `target=${plan.version ?? 'none'}`,
      `skill=${skill}`,
      `preset=${state.preset.status}`,
      `current=${current}`,
      `actions=${actions.length}/${MODELING_ACTION_DESCRIPTORS.length}`,
      `ledger=${count('H')}`,
      `scene=${count('P')}`,
      `compute=${count('C')}`,
    ]
    const tips: string[] = []
    if (plan.state !== 'enabled') {
      tips.push(
        plan.origin === 'environment'
          ? '检查当前端的环境开关，显式环境配置优先。'
          : '在插件设置 modelingTrialVersion 填写已验证的 DSH 版本 0.4.0-alpha.2 后重启。',
      )
    } else {
      if (!actions.length) tips.push('未挂载动作，请检查当前端、配置目录和开关前置项。')
      else if (actions.length < MODELING_ACTION_DESCRIPTORS.length)
        tips.push('部分动作可用，查 modeling 目录并检查开关、内核和 Python 依赖。')
      if (state.preset.status !== 'registered')
        tips.push('预设未就绪，检查宿主预设服务及试用配置。')
      else if (current !== 'blender-modeling') tips.push('请新建会话并选择「Blender 建模」。')
    }
    if (skill === 'compat') tips.push('当前注册的是兼容技能，未启用新版知识路由。')
    else if (skill !== 'routed') tips.push('插件技能未就绪，请检查宿主技能服务。')
    tips.push('skill 表示插件注册入口，实际加载还需核对同名技能。场景动作需另查 GUI 连接。')
    return fields.join(' ') + '\n' + tips.join('')
  }
}
