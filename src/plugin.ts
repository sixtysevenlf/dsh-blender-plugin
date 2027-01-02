/**
 * dsh-blender-plugin —— host 侧生命周期与工具面装配。
 *
 * 这里只做装配：配置 schema / 看护 / 六个模型工具注册 / 测试接缝。
 * 具体实现按层拆在 contracts/ host/ tools/ plan/ headless/ utils/ ui/。
 */
import { PLUGIN_VERSION } from './constants.js'
import {
  modelingSelectors,
  operatorSelectors,
  workflowSelectors,
  trialPolicy,
} from './modeling/rollout.js'
import { workflowDiagnostic, type Activation } from './modeling/activation.js'
import { createBatchBinding } from './modeling/operators/headless-batch.js'
import { createTaskInvokerBridge } from './modeling/tasks/invoker-bridge.js'
import { createPureBinding } from './modeling/operators/pure-transport.js'
import { createRecipeTransport } from './modeling/operators/recipe-transport.js'
import { composeOperatorSurface } from './modeling/operators/discovery.js'
import { createEvaluationRuntime } from './modeling/tasks/evaluation-runtime.js'
import { createDecisionTransport } from './modeling/tasks/decision-transport.js'
import { createHostUserSource } from './modeling/tasks/host-user-source.js'
import { createHumanDecisionService } from './modeling/tasks/human-decisions.js'
import type { EvaluationProviderResolver } from './modeling/tasks/evaluation-provider-resolver.js'
import {
  createKernelTransportBinding,
  mergeModelingOpBindings,
} from './modeling/operators/kernel-transport.js'
import { registerModelingReadTransport } from './modeling/web/host-read-transport.js'
import { installNativeDelegation } from './host/native-delegation.js'
import { registerModelingPreset } from './modeling/guidance/preset.js'
import { registerModelingKnowledge } from './modeling/guidance/native-catalog.js'
import { registerGuidance } from './modeling/guidance/host-adapter.js'
import path from 'node:path'
import { z, schemaResolve } from './contracts/tool.js'
import { losslessSanitize } from './contracts/lossless.js'
import { asRecord } from './contracts/dynamic.js'
import { resolveEffectivePort } from './host/backend/index.js'
import { gatewayBindingFor } from './host/supervisor-wiring.js'
import { registerSchemaDiagnostic } from './tools/schema-diagnostic.js'
import { registerLifecycle } from './plugin-lifecycle.js'
import { startHostObservability } from './host/observability/index.js'
import { registerPortSwitchContext } from './host/port-switch.js'
import { registerToolSurface, registerTuiSurface } from './plugin-surfaces.js'
import { configureVirtualGuiPermission } from './host/virtual-gui-permission.js'
import { wireHostRpcDiagnostics } from './host/rpc-wiring.js'
import type { EventLogger } from '#shared/observability/types.js'
import {
  ensureGpuDiyAsset,
  ensureHostHomeLayout,
  resetDnnHomeCache,
  type HostHomeLayoutResult,
} from './features/dnn/home.js'
import {
  applyProfileEnvironment,
  resolveHostProfile,
  type HostProfileResolution,
} from './host/profile.js'
import { acquireProfileLock } from './host/profile-lock.js'
import { migrateLegacyConfig } from './host/config-migration.js'
import { hostIdentity } from './host/backend/host-id.js'
import { selfProcessStartedAt } from './host/process-start.js'
import { dnnFeatureField, visionDnnField } from './features/dnn/card.js'
import { errorLine, redactSecrets, toolError } from './tools/errors.js'
import {
  BUNDLED_SKILL_DIR,
  BUNDLED_SKILL_PROVIDER,
  BUNDLED_SKILL_RANK,
  createBundledSkillProvider,
  parseSkillFrontmatter,
  readBundledSkill,
  registerBundledSkill,
} from './host/skill.js'
import { frameDedupe, resetFrameCache } from './utils/frame-cache.js'
import {
  HEADLESS_WAIT_MS,
  headlessReceipt,
  promotedReceipt,
  receiptEnvelope,
} from './headless/receipts/index.js'
import { CARD_SPECS, cardPresenters } from './ui/cards.js'
import {
  applyPluginSettingsEnv,
  normalizePluginSettings,
  repairPluginSettings,
  validatePluginSettings,
} from './host/plugin-settings.js'
import type { HostContext } from './host/context.js'
import type { ModelingOpBinding } from './tools/op/index.js'
import type { ToolSurfaceSelectors } from './tools/index.js'
import type { GatewayBinding } from './host/gateway-binding.js'

export const name = 'dsh-blender-plugin'
export const inject = ['tools']

export interface Config {
  port: number
  autoStart: boolean
  /** v2.6.1：dsh-TUI 宿主半边（选中 chip / 页脚字段 / @ 提及 / /blender 命令）；只在有对应接缝的宿主生效 */
  tui: boolean
  /** 3.1：默认是否允许 agent 启动 virtual-gui；运行时可在 DSH 设置 → Blender（或 Plugins → 已安装 → dsh-blender-plugin → 配置）或 Presence 面板开关 */
  allowVirtualGui?: boolean
  /** Explicit trial target for this profile. Empty keeps the compatibility path. */
  modelingTrialVersion?: string
  /** 3.2：实验性 DNN（默认关闭）；打开后 vision_detect 才可用 */
  features?: { dnn?: boolean }
  /** 3.2：render pass 缓存上限（条目数 / 字节数 / 保留天数） */
  cache?: {
    render?: { maxEntries?: number; maxBytes?: number; ttlDays?: number }
  }
  /** 3.2：vision worker 解释器与模型选择；空字符串表示自动发现 */
  vision?: {
    python?: string
    venv?: string
    model?: string
    dnn?: {
      backend?: 'opencv' | 'onnxruntime'
      device?: 'cpu' | 'auto' | 'gpu'
      runtime?: '' | 'cpu' | 'cuda' | 'directml'
      executionProfile?: unknown
    }
  }
}

// v1.0.1：z 不可用时（降级模式）不给 schema —— 宿主不会因为这里再抛一次而整体失败。
export const Config = z
  ? z.object({
      port: z.natural().min(1).max(65535),
      autoStart: z.boolean().default(true),
      tui: z.boolean().default(true),
      allowVirtualGui: z.boolean().default(false),
      modelingTrialVersion: z
        .string()
        .default('')
        .description(
          '新版建模工作流试用。仅当本端 DSH 为 0.4.0-alpha.2 时填写该版本号，留空关闭。重启后新建 Blender 建模会话。',
        ),
      features: z.object({
        dnn: dnnFeatureField(z),
      }),
      cache: z.object({
        render: z.object({
          maxEntries: z
            .natural()
            .min(1)
            .max(32)
            .default(8)
            .description('render pass 缓存最多保留的条目数（1-32）'),
          maxBytes: z
            .natural()
            .min(512 * 1024 * 1024)
            .max(16 * 1024 * 1024 * 1024)
            .default(4 * 1024 * 1024 * 1024)
            .description('render pass 缓存总字节上限（512MiB-16GiB）'),
          ttlDays: z
            .natural()
            .min(1)
            .max(30)
            .default(7)
            .description('render pass 缓存保留天数（1-30）'),
        }),
      }),
      vision: z
        .object({
          python: z
            .string()
            .default('')
            .description('自定义 Python 解释器绝对路径；空字符串表示自动发现'),
          venv: z
            .string()
            .default('')
            .description('自定义 venv 绝对路径；非空时跳过托管 venv 安装'),
          model: z
            .string()
            .default('yolov5n')
            .pattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
            .description('vision.models.yml 里的模型 id（默认 yolov5n）'),
          dnn: visionDnnField(z),
        })
        .description('OpenCV vision worker 配置；GPU/自定义后端见文档'),
    })
  : undefined

/** 把插件配置规范化、校验、修复后写进网关的环境变量（降级模式也要写）。 */
function applyPluginSettings(input: unknown): void {
  const normalized = normalizePluginSettings(input)
  const check = validatePluginSettings(normalized)
  const warnIssues = (issues: readonly unknown[]): void => {
    for (const issue of issues) {
      console.warn(
        '[dsh-blender] 插件设置 cache.render 非法，已回落文档默认值：' + JSON.stringify(issue),
      )
    }
  }
  if (check.ok) {
    warnIssues(applyPluginSettingsEnv(input))
    if (check.warnings.length > 0) {
      console.warn('[dsh-blender] 插件设置提示：' + check.warnings.join('；'))
    }
    return
  }
  const repaired = repairPluginSettings(normalized)
  console.warn(
    '[dsh-blender] 插件设置非法，已回落安全值：' +
      check.errors.join('；') +
      (repaired.repairs.length > 0 ? '；' + repaired.repairs.join('；') : ''),
  )
  warnIssues(applyPluginSettingsEnv(input, repaired.settings))
}

export interface RuntimeRpcModule {
  registerRuntimeRpc: (
    ctx: unknown,
    binding: unknown,
    deps: {
      sharedRoot: string
      profileHome: string
      env: NodeJS.ProcessEnv
      logger?: EventLogger
      rpcNow?: () => number
    },
  ) => { dispose(): void }
}

/**
 * Host project (src) and runtime project (runtime) are separate TS build
 * graphs; load the compiled runtime RPC module from the built lib at runtime.
 * Exported so integration tests can exercise the real post-build resolution.
 */
export async function loadRuntimeRpcModule(): Promise<RuntimeRpcModule> {
  const candidates = [
    new URL('./runtime/vision/runtime-rpc.js', import.meta.url),
    new URL('../lib/runtime/vision/runtime-rpc.js', import.meta.url),
    new URL('../runtime/vision/runtime-rpc.js', import.meta.url),
  ]
  let lastError: unknown = null
  for (const url of candidates) {
    try {
      const mod = (await import(url.href)) as RuntimeRpcModule
      if (mod && typeof mod.registerRuntimeRpc === 'function') return mod
      lastError = new TypeError('runtime RPC module missing registerRuntimeRpc: ' + url.href)
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('runtime RPC module unavailable in this build')
}

function wireRpcHost(
  ctx: HostContext,
  binding: GatewayBinding,
  logger: EventLogger | undefined,
  profile: { home: string; sharedRoot: string },
): () => void {
  return wireHostRpcDiagnostics(ctx, binding, {
    logger,
    loader: loadRuntimeRpcModule,
    runtimeDeps: { sharedRoot: profile.sharedRoot, profileHome: profile.home, env: process.env },
  })
}

/**
 * 1.4：仅在有效 profileMode、hostProfile.profile 与 ctx.profileContext.name 一致（web/desktop）
 * 且 profile home 布局可用时返回受控建模接入点；不传自报 provider，开关由桥内部惰性判定。
 */
function resolveModelingOp(
  ctx: HostContext,
  binding: GatewayBinding,
  hostProfile: HostProfileResolution,
  homeLayout: HostHomeLayoutResult,
  env: NodeJS.ProcessEnv,
): { binding?: ModelingOpBinding; resolver?: EvaluationProviderResolver } | undefined {
  const profileName = ctx.profileContext?.name
  if (
    !hostProfile.profileMode ||
    !homeLayout.ok ||
    (profileName !== 'web' && profileName !== 'desktop') ||
    hostProfile.profile !== profileName
  ) {
    return undefined
  }
  const selectors = operatorSelectors(profileName, env)
  const workflow = workflowSelectors(profileName, env)
  const decisions = workflow.evaluationEvidence(
    () => undefined,
    () =>
      createDecisionTransport(
        profileName,
        hostProfile.home,
        createHumanDecisionService({ source: createHostUserSource(profileName) }),
      ),
  )
  if (decisions) ctx.effect(() => () => decisions.dispose(), 'dsh-blender-plugin: user decisions')
  const kernel = createKernelTransportBinding({
    binding,
    selectors,
    workflow,
    ...(decisions ? { decisions } : {}),
  })
  const runtime =
    kernel &&
    workflow.evaluationEvidence(
      () => undefined,
      () => createEvaluationRuntime(profileName, workflow, kernel, decisions),
    )
  if (runtime)
    ctx.effect(() => () => runtime.resolver.clear(), 'dsh-blender-plugin: evaluation archive')
  const host = createTaskInvokerBridge(ctx, hostProfile.home, selectors, runtime?.resolver)
  const merged = composeOperatorSurface(
    mergeModelingOpBindings(host, runtime?.kernel ?? kernel),
    createPureBinding(workflow),
    selectors,
    createRecipeTransport(binding, workflow),
  )
  return {
    ...(merged ? { binding: merged } : {}),
    ...(runtime ? { resolver: runtime.resolver } : {}),
  }
}

/**
 * 1.11：仅在有效 profileMode、profile 一致且 home 可用时把脚本栅栏与视图证据选择器
 * 注入六工具注册链；工具层只接收中性惰性回调，不解析开关。
 */
function resolveToolSelectors(
  ctx: HostContext,
  hostProfile: HostProfileResolution,
  homeLayout: HostHomeLayoutResult,
  env: NodeJS.ProcessEnv,
): ToolSurfaceSelectors | undefined {
  const profileName = ctx.profileContext?.name
  if (
    !hostProfile.profileMode ||
    !homeLayout.ok ||
    (profileName !== 'web' && profileName !== 'desktop') ||
    hostProfile.profile !== profileName
  ) {
    return undefined
  }
  const workflow = workflowSelectors(profileName, env)
  return { externalFence: workflow.externalFence, viewEvidence: workflow.viewEvidence }
}

function registerModelingToolSurface(
  ctx: HostContext,
  binding: GatewayBinding,
  hostProfile: HostProfileResolution,
  homeLayout: HostHomeLayoutResult,
  activation: Activation,
): void {
  // 1.4：仅有效 profileMode、profile 一致且 home 可用时才建立受控建模接入点。
  // 1.11：同一有效条件才向工具链注入脚本栅栏与视图证据惰性选择器。
  const env = activation.policy.env
  const modeling = resolveModelingOp(ctx, binding, hostProfile, homeLayout, env)
  registerToolSurface(ctx, binding, modeling?.binding, {
    ...resolveToolSelectors(ctx, hostProfile, homeLayout, env),
    workflowStatus: workflowDiagnostic(ctx, activation, modeling?.binding),
    headlessBatch: createBatchBinding(() => modeling?.binding?.kernel?.legalOps() ?? []),
  })
  registerModelingReadSurface(ctx, hostProfile, homeLayout, env, modeling?.resolver)
}

function registerProfileGuidance(ctx: HostContext, config: Config): Activation {
  const profile = ctx.profileContext?.name
  const policy = trialPolicy(profile, config?.modelingTrialVersion)
  const modeling = modelingSelectors(profile, policy.env)
  const knowledge = registerModelingKnowledge(ctx, modeling)
  const preset = registerModelingPreset(ctx, modeling, workflowSelectors(profile, policy.env))
  registerGuidance(ctx, modeling, knowledge)
  return { policy, knowledge, preset }
}

export function apply(ctx: HostContext, config: Config): void {
  // 3.2：先从宿主 profile 上下文解析私有 home / 共享 root，并注入子进程环境。
  const hostProfile = resolveHostProfile({
    profileContext: ctx.profileContext || null,
    env: process.env,
  })
  if (hostProfile.profileMode) {
    // 3.3：profile 私有 home 是单写者；锁在 apply() 最前面、任何 home 写入/
    // GPU 资产/Gateway spawn 之前获取，autoStart=false 也不例外。
    const startedAt = selfProcessStartedAt()
    const hostId = hostIdentity(process.env, {
      profile: hostProfile.profile || undefined,
      pid: process.pid,
      readStartedAt: () => startedAt,
    })
    const acquisition = acquireProfileLock({
      home: hostProfile.home,
      hostId,
      pid: process.pid,
      processStartedAt: startedAt,
    })
    if (!acquisition.ok) throw new Error(acquisition.error.message)
    ctx.effect(() => () => acquisition.release(), 'dsh-blender-plugin: profile lock')
  }
  applyProfileEnvironment(hostProfile, process.env)
  resetDnnHomeCache()
  // v2.2.0：随包 skill 自动注册（可选能力；失败不影响工具面）。
  // 放在 degraded 分支之前 —— 即使 schemastery 解析失败、工具降级，技能内容也仍然可用。
  const activation = registerProfileGuidance(ctx, config)
  // 3.2：即使 schemastery 不可用也要把用户设置交给网关子进程。
  applyPluginSettings(config)
  // home 是唯一持久数据根：先在 apply() 里幂等创建。失败时带结构化
  // home_unwritable（doctor 的 config.home.layout 读同一结果），需要写盘的
  // 子系统各自跳过，而不是逐个炸。
  const homeLayout = ensureHostHomeLayout()
  if (!homeLayout.ok) {
    console.warn('[dsh-blender] home_unwritable: ' + JSON.stringify(homeLayout.error))
  }
  if (hostProfile.profileMode && homeLayout.ok) {
    // 3.4：profile 锁与 home 布局之后、解析端口之前，一次性迁移旧配置。
    try {
      const migration = migrateLegacyConfig({
        home: hostProfile.home,
        env: process.env,
      })
      if (!migration.ok) {
        console.warn(
          '[dsh-blender] legacy_config_migration_failed: ' + JSON.stringify(migration.error),
        )
      }
    } catch (error) {
      console.warn(
        '[dsh-blender] legacy_config_migration_failed: ' +
          (error instanceof Error ? error.message : String(error)),
      )
    }
  }

  // v1.0.1（issue #10）：解析失败 ⇒ 降级但不消失（见 registerSchemaDiagnostic）。
  if (!z) {
    registerSchemaDiagnostic(ctx)
    return
  }

  // 防御性读配置：schema 正常时宿主会补默认值，但降级/宿主差异都不该让这里再抛。
  const cfgIn = asRecord(config)
  const effectivePort = resolveEffectivePort({
    env: process.env,
    explicitPort: cfgIn.port,
    home: hostProfile.home,
  })
  const port = effectivePort.port
  const autoStart = cfgIn.autoStart === undefined ? true : !!cfgIn.autoStart
  // 3.1：virtual-gui 默认不允许；面板会话内开关优先，插件重载回到配置默认。
  configureVirtualGuiPermission(cfgIn.allowVirtualGui === true)
  // 3.7：模型目录缺失时放一份中英双语 GPU-DIY 快捷说明；已存在则绝不覆盖。
  // 失败只影响可发现性，不阻断插件激活；home 不可写时跳过写盘。
  if (homeLayout.ok) ensureGpuDiyAsset()
  const hostObs = startHostObservability({ home: hostProfile.home, port, autoStart })
  const binding = gatewayBindingFor(port)
  installNativeDelegation(ctx)
  const disposeRuntimeRpc = wireRpcHost(ctx, binding, hostObs.logger, hostProfile)

  registerTuiSurface(ctx, binding, cfgIn)
  let endpointRegistration: { hostId: string; profileLabel: string; sharedHome: string } | undefined
  try {
    const endpointHostId = hostIdentity(process.env, {
      profile: hostProfile.profile || undefined,
      pid: process.pid,
      readStartedAt: () => selfProcessStartedAt(),
    })
    endpointRegistration = {
      hostId: endpointHostId,
      profileLabel: hostProfile.profile || hostProfile.source,
      sharedHome: hostProfile.sharedRoot,
    }
    registerPortSwitchContext(binding, {
      hostId: endpointHostId,
      profileLabel: endpointRegistration.profileLabel,
      sharedHome: endpointRegistration.sharedHome,
      profileConfigPath: path.join(hostProfile.home, 'dsh-blender.config.json'),
      effectivePort,
    })
  } catch {
    /* discovery registry requires process identity; never block activation on it */
  }
  registerLifecycle(
    ctx,
    binding,
    autoStart,
    endpointRegistration,
    disposeRuntimeRpc,
    hostObs.logger,
  )
  // 1.4／1.11：有效 profile 与可用 home 上建立受控建模接入点并注入工具选择器。
  registerModelingToolSurface(ctx, binding, hostProfile, homeLayout, activation)
}

function registerModelingReadSurface(
  ctx: HostContext,
  hostProfile: HostProfileResolution,
  homeLayout: HostHomeLayoutResult,
  env: NodeJS.ProcessEnv,
  resolver?: EvaluationProviderResolver,
): void {
  const profileName = ctx.profileContext?.name
  if (
    !hostProfile.profileMode ||
    !homeLayout.ok ||
    (profileName !== 'web' && profileName !== 'desktop') ||
    hostProfile.profile !== profileName
  ) {
    return
  }
  const workflow = workflowSelectors(profileName, env)
  workflow.taskTransport(
    () => undefined,
    () =>
      registerModelingReadTransport(ctx, {
        profile: profileName,
        home: hostProfile.home,
        selectors: workflow,
        ...(resolver ? { evidenceResolver: resolver } : {}),
      }),
  )
}

/* ────────────────────────────────────────────────────────────────────────────
 * v0.9.4：**测试接缝**。tests/lossless_guard.mjs 直接 import 本模块，就能拿到
 *   ① 真实回执构造器（receiptEnvelope / headlessReceipt / promotedReceipt）
 *   ② 出口消毒器（losslessSanitize）
 * 然后用**宿主的真校验器**（dsh-util-values 的 snapshotJsonValue）断言：
 * "本插件任何一个回执都过得了 lossless-JSON 门"。
 * 这是把「返回通道」从"靠人记得别写 undefined"变成"机器每次回归都验"的唯一办法。
 * ──────────────────────────────────────────────────────────────────────────── */
export const __internals = {
  frameDedupe: frameDedupe,
  resetFrameCache: resetFrameCache,
  losslessSanitize: losslessSanitize,
  toolError: toolError,
  redactSecrets: redactSecrets,
  errorLine: errorLine,
  receiptEnvelope: receiptEnvelope,
  headlessReceipt: headlessReceipt,
  promotedReceipt: promotedReceipt,
  HEADLESS_WAIT_MS: HEADLESS_WAIT_MS,
  PLUGIN_VERSION: PLUGIN_VERSION,
  schemaResolve: schemaResolve,
  bundledSkill: {
    dir: BUNDLED_SKILL_DIR,
    provider: BUNDLED_SKILL_PROVIDER,
    rank: BUNDLED_SKILL_RANK,
    read: readBundledSkill,
    createProvider: createBundledSkillProvider,
    register: registerBundledSkill,
    parseFrontmatter: parseSkillFrontmatter,
  },
  cards: { specs: CARD_SPECS, presenters: cardPresenters },
}
