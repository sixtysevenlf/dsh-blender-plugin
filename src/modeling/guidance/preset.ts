import type { HostContext } from '../../host/context.js'
import type { ModelingSelectors, WorkflowSelectors } from '../rollout.js'

interface PresetRow {
  id: string
  name: string
  config?: Record<string, unknown> | PresetRow[]
  group?: boolean
  isolate?: Record<string, boolean>
}

function persona(policy: ModelingSelectors, workflow?: WorkflowSelectors) {
  const regularJobs = () => [
    'Use blender_py only for an authorized, bounded gap. Use blender_run for background jobs and renders, then collect the result. Do not bypass the bridge, access checks, checkpoints or delivery gates with shell commands.',
  ]
  return {
    prefix: 'You are the Blender modeling agent for DSH, running on {{model}}.',
    suffix: [
      'Work toward the requested use, scale, silhouette, editability and delivery format. State consequential assumptions. Inspect the existing scene and agree on the writable scope before touching user work.',
      'Use run_code to check the native skill listing. When the blender-modeling description offers problem-based reading, load that short router first and read only relevant references from its resource directory. Skip the legacy handbook during startup. If the short entry is absent or unreadable, continue with the runtime catalog and report the gap. Never assume knowledge was preloaded.',
      'Check blender_session for the intended instance and permissions. Use blender_inspect for read-only facts. Discover names, inputs and side effects with the blender_op catalog. Prefer supported operations and keep important controls editable unless the task calls for baking.',
      ...(workflow?.primitiveActions(regularJobs, () => [
        'Start with blender_session action=help. Check the WORKFLOW profile, registered skill entry, current preset and available actions. Confirm the actual skill before use. Keep disabled features off. For a new isolated project without a GUI, check blender_run action=help for the available modeling_batch steps and submit with kind=headless. Use wait on the returned job ID. Use collect only for missing details. Check the final state, outputs and failures.',
        'Before grading, save the original gate_plan scope_lock and reuse it in gate_run and gate_deliver. Report missing objects and declared exceptions. Never narrow the scope to passing objects. For reference work, compare the same camera before and after with visualreport_report and check held-out views separately. Report this as a single-agent check.',
        'Use deliver_verify with the exact export manifest or pinned required_files for other formats. Check real command exit states and reopen the saved model. Keep file consistency, quality and release decisions separate. Use blender_py only for an authorized, bounded gap. Do not bypass the bridge, access checks, checkpoints or delivery gates with shell commands.',
      ]) ?? regularJobs()),
      'Stop writes on pause, conflicts or uncertain ownership. Before destructive edits preserve a recovery point. Check evaluated geometry against the request and use blender_see for visual questions. Distinguish evidence from estimates. Report coverage, unresolved failures, degraded results and saved artifacts honestly.',
      ...policy.softNorms(
        () => [],
        () => [
          '收到需求先自建建模任务树，按成果和验收证据拆分，小修一张卡即可。通过本端原生 Skill 主动读取入口和相关分册。改形后倾向在同一个 `run_code` 中用 `blender_see` 看关键结果。尺寸等问题可用数值回读，按任务选择证据，无需逐步截图或等待审批。',
        ],
      ),
    ].join('\n\n'),
  }
}

function tool(name: string, config?: Record<string, unknown>): PresetRow {
  return {
    id: 'tool-' + name,
    name: '@deepseek-ai/dsh-tool-' + name,
    ...(config ? { config } : {}),
  }
}

/** Same native definition shape as the Cordis agent-preset plugin. No global filters. */
export function modelingPreset(
  selectors: ModelingSelectors,
  platform: NodeJS.Platform = process.platform,
  workflow?: WorkflowSelectors,
) {
  const plugins: PresetRow[] = [
    { id: 'persona', name: '@deepseek-ai/dsh-persona', config: persona(selectors, workflow) },
    tool('registry-ptc'),
    tool('skill'),
    tool(platform === 'win32' ? 'pwsh' : 'bash'),
    tool('jobs'),
    tool('fs', { applyPatch: false }),
    tool('fs-search', { sampleOverCapGlobResults: false }),
    tool('web', { fetch: true }),
    {
      id: 'compaction',
      name: 'cordis:group',
      group: true,
      isolate: { compaction: true, toolResultPruner: true },
      config: [
        { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' },
        { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
        {
          id: 'tool-result-pruner',
          name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
          config: { thresholdChars: 8192, headChars: 4096, tailChars: 1024 },
        },
      ],
    },
  ]
  return {
    id: 'blender-modeling',
    name: 'Blender 建模',
    description: '按需读取建模知识，迭代可编辑模型并复核交付。',
    order: 50,
    plugins,
  }
}

type PresetService = {
  register(definition: ReturnType<typeof modelingPreset>): Promise<() => Promise<void>>
}

export type PresetState = 'disabled' | 'pending' | 'registered' | 'unavailable'

export function registerModelingPreset(
  ctx: HostContext,
  selectors: ModelingSelectors,
  workflow?: WorkflowSelectors,
) {
  let status: PresetState = 'disabled'
  let generation = 0
  selectors.preset(
    () => undefined,
    () => {
      status = 'pending'
      const warn = () => {
        status = 'unavailable'
        ctx.logger?.warn?.('blender-modeling preset unavailable. Existing presets are unchanged.')
      }
      try {
        if (typeof ctx.inject !== 'function') return warn()
        ctx.inject(['agentPresets'], async (scope: HostContext) => {
          const current = ++generation
          status = 'pending'
          try {
            const registry = (scope as HostContext & { agentPresets?: PresetService }).agentPresets
            if (!registry?.register || typeof scope.effect !== 'function') return warn()
            // An inactive effect may reject registration before or after running its installer.
            let registered: Promise<(() => Promise<void>) | undefined> | undefined
            let released = false
            const release = async () => {
              if (released) return
              released = true
              if (generation === current) status = 'unavailable'
              const unregister = await registered
              await unregister?.()
            }
            try {
              scope.effect(() => {
                registered = registry
                  .register(modelingPreset(selectors, process.platform, workflow))
                  .catch(() => {
                    warn()
                    return undefined
                  })
                return release
              }, 'blender-modeling preset')
              const remove = await registered
              if (!released && generation === current)
                status = typeof remove === 'function' ? 'registered' : 'unavailable'
            } catch {
              await release()
              warn()
            }
          } catch {
            warn()
          }
        })
      } catch {
        warn()
      }
    },
  )
  return {
    get status(): PresetState {
      return status
    },
  }
}
