/**
 * DNN settings three-path section (tasks 6.3/6.4):
 * default OpenCV CPU (always usable, no install), optional managed ONNX
 * Runtime targets, and self-provided runtime/advanced profile.
 *
 * Pure rendering: no network, no installation, no ORT imports in the browser.
 */
import { asRecord, asArray } from '../../../contracts/dynamic.js'
import type { ReactLike } from '../context.js'
import { dnnCandidateFromStatus } from '../../../features/dnn/client.js'
import { DnnRuntimeControlPanel, type RuntimeControlState } from './dnn-runtime-controls.js'
import { bindDnnAdvanced, DnnAdvancedPanel } from './dnn-advanced.js'

type Element = ReturnType<ReactLike['createElement']>

let react: ReactLike

export function bindDnnRuntime(React: ReactLike): void {
  react = React
  bindDnnAdvanced(React)
}

/** Active managed target ids (onnxruntime + runtime target + no custom venv). */
export function activeManagedTargets(status: unknown): string[] {
  const candidate = dnnCandidateFromStatus(status)
  const dnn = candidate.vision.dnn
  if (dnn.backend !== 'onnxruntime' || candidate.vision.venv) return []
  const target = String(dnn.runtime || '')
  return ['cpu', 'cuda', 'directml'].includes(target) ? [target] : []
}

/** Targets with a currently running install/verify job in runtime status. */
export function inFlightManagedTargets(runtimeStatus: unknown): string[] {
  const record = asRecord(runtimeStatus)
  const jobs = asRecord(record.jobs)
  const out: string[] = []
  for (const target of Object.keys(jobs)) {
    const job = asRecord(jobs[target])
    if (String(job.status || '') === 'running') out.push(target)
  }
  return out
}

export interface RuntimeTargetCard {
  target: 'cpu' | 'cuda' | 'directml'
  title: string
  package: string
  version: string
  provider: string
  supportLevel: 'verified' | 'candidate' | string
  prerequisites: string[]
  statusLabel: string
  readyGreen: boolean
  ready: boolean
  jobStatus: string | null
  jobStage: string | null
}

export interface RuntimePathsModel {
  introText: string
  intro: { type: string; props: null; children: string[] }
  defaultPath: {
    id: 'default-opencv'
    title: string
    description: string
    available: boolean
    installRequired: boolean
    statusLabel: string
  }
  managedPath: {
    id: 'managed-ort'
    title: string
    description: string
    targets: RuntimeTargetCard[]
    autoInstalled: boolean
    autoSelected: boolean
  }
  byoPath: {
    id: 'byo-runtime'
    title: string
    description: string
    readOnly: boolean
  }
  hardwareRecommendation: string
}

export interface RuntimePathsOptions {
  runtimeCatalog?: unknown
  runtimeStatus?: unknown
  hardware?: unknown
}

const DEFAULT_TARGETS: Array<{
  target: 'cpu' | 'cuda' | 'directml'
  package: string
  version: string
  provider: string
  supportLevel: 'verified' | 'candidate'
  prerequisites: string[]
}> = [
  {
    target: 'cpu',
    package: 'onnxruntime',
    version: '1.30.0',
    provider: 'CPUExecutionProvider',
    supportLevel: 'verified',
    prerequisites: ['Official CPU wheels; no GPU/driver required'],
  },
  {
    target: 'cuda',
    package: 'onnxruntime-gpu',
    version: '1.30.0',
    provider: 'CUDAExecutionProvider',
    supportLevel: 'verified',
    prerequisites: ['NVIDIA CUDA 13.x + cuDNN 9.x + matching driver'],
  },
  {
    target: 'directml',
    package: 'onnxruntime-directml',
    version: '1.24.4',
    provider: 'DmlExecutionProvider',
    supportLevel: 'candidate',
    prerequisites: ['Windows x64 AMD/DX12 candidate; unverified on AMD hardware'],
  },
]

function targetTitle(target: string): string {
  if (target === 'cpu') return 'CPU'
  if (target === 'cuda') return 'CUDA'
  if (target === 'directml') return 'DirectML'
  return target
}

function catalogEntries(runtimeCatalog: unknown): unknown[] {
  const record = asRecord(runtimeCatalog)
  const entries = asArray(record.entries)
  return entries.length > 0 ? entries : []
}

function targetStatusMap(runtimeStatus: unknown): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>()
  const record = asRecord(runtimeStatus)
  for (const raw of asArray(record.targets)) {
    const item = asRecord(raw)
    const target = String(item.target || '')
    if (target) map.set(target, item)
  }
  return map
}

function jobMap(runtimeStatus: unknown): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>()
  const record = asRecord(runtimeStatus)
  const jobs = asRecord(record.jobs)
  for (const key of Object.keys(jobs)) {
    const job = asRecord(jobs[key])
    if (job && Object.keys(job).length > 0) map.set(key, job)
  }
  return map
}

export function runtimePathsModel(
  status: unknown,
  options: RuntimePathsOptions = {},
): RuntimePathsModel {
  const catalog = catalogEntries(options.runtimeCatalog)
  const targetsRaw =
    catalog.length > 0
      ? catalog.map((raw) => {
          const entry = asRecord(raw)
          const target = String(entry.target || 'cpu')
          const supportLevel = entry.supportLevel === 'candidate' ? 'candidate' : 'verified'
          return {
            target: (['cpu', 'cuda', 'directml'].includes(target) ? target : 'cpu') as
              'cpu' | 'cuda' | 'directml',
            package: String(entry.package || 'onnxruntime'),
            version: String(entry.version || ''),
            provider: String(entry.provider || ''),
            supportLevel: supportLevel as 'verified' | 'candidate',
            prerequisites: asArray(entry.prerequisites).map((item) => String(item)),
          }
        })
      : DEFAULT_TARGETS
  const statusMap = targetStatusMap(options.runtimeStatus)
  const jobs = jobMap(options.runtimeStatus)
  const targets: RuntimeTargetCard[] = targetsRaw.map((raw) => {
    const targetState = statusMap.get(raw.target) ?? {}
    const ready = Boolean(targetState.ready && typeof targetState.ready === 'object')
    const job = jobs.get(raw.target)
    const jobStatus = job && job.status ? String(job.status) : null
    const jobStage = job && job.stage ? String(job.stage) : null
    const running = jobStatus === 'running'
    const candidate = raw.supportLevel === 'candidate' || raw.target === 'directml'
    const readyGreen = ready && !candidate && !running
    let statusLabel: string
    if (running) statusLabel = '安装/验证中（未就绪）'
    else if (candidate)
      statusLabel = ready ? '候选（AMD 实机待验证）' : '候选（未安装，待 AMD 实机验证）'
    else if (jobStatus === 'failed') statusLabel = '上次失败（未就绪）'
    else if (jobStatus === 'cancelled') statusLabel = '已取消（未就绪）'
    else if (ready && raw.supportLevel === 'verified') statusLabel = '已验证'
    else statusLabel = '未安装（未就绪）'
    return {
      target: raw.target,
      title: targetTitle(raw.target),
      package: raw.package,
      version: raw.version,
      provider: raw.provider,
      supportLevel: raw.supportLevel,
      prerequisites: raw.prerequisites,
      statusLabel,
      readyGreen,
      ready,
      jobStatus,
      jobStage,
    }
  })

  const hardware = asRecord(options.hardware)
  const hasGpu = hardware.gpu === true
  const vendor = String(hardware.vendor || '').toUpperCase()
  let hardwareRecommendation: string
  if (!hasGpu || hardware.gpu === false) {
    hardwareRecommendation =
      '硬件仅建议：未检测到受支持 GPU，默认 OpenCV CPU 已可直接使用；不会自动安装或切换 runtime。'
  } else if (vendor.includes('AMD')) {
    hardwareRecommendation =
      '硬件仅建议：检测到 AMD GPU；Windows x64 DX12 下的 DirectML 仍是候选（AMD 实机未验证），需手动确认或使用自备环境；不会自动安装或切换。'
  } else if (vendor.includes('NVIDIA')) {
    hardwareRecommendation =
      '硬件仅建议：检测到 NVIDIA GPU；CUDA 托管目标需 Windows x64/Linux x64 + CUDA 13.x/cuDNN 9.x，需手动确认安装；不会自动切换。'
  } else {
    hardwareRecommendation =
      '硬件仅建议：检测到 GPU；请按平台/驱动手动选择托管目标或自备环境；不会自动安装或切换。'
  }

  const introText =
    '推理运行路径：默认 OpenCV CPU 可直接使用且无需安装 ONNX Runtime；托管 ONNX Runtime 需人工确认固定清单后安装并验证；自备 runtime / 高级 profile 只读使用你的 vision.venv。三条路径互不自动切换。'
  return {
    introText,
    intro: { type: 'runtime-intro', props: null, children: [introText] },
    defaultPath: {
      id: 'default-opencv',
      title: '默认 OpenCV CPU',
      description:
        '启用 features.dnn 后可直接使用，无需安装 ONNX Runtime / 驱动；保持 backend=opencv、device=cpu。',
      available: true,
      installRequired: false,
      statusLabel: '可直接使用（无需安装）',
    },
    managedPath: {
      id: 'managed-ort',
      title: '托管 ONNX Runtime（可选）',
      description:
        '固定目录与锁清单，仅在人类确认后安装到共享 runtimes/<target>/<installationId>/ 并用 strict smoke 验证；未验证/候选不显示 ready 绿。',
      targets,
      autoInstalled: false,
      autoSelected: false,
    },
    byoPath: {
      id: 'byo-runtime',
      title: '自备 runtime / 高级 profile',
      description:
        '只读使用 vision.venv；不安装、不改写、不删除。可显式选择实际 provider、插件 EP、自建 OpenCV 构建或未知 provider；不要求托管审核。',
      readOnly: true,
    },
    hardwareRecommendation,
  }
}

export interface DnnRuntimePathsProps {
  status?: unknown
  runtimeCatalog?: unknown
  runtimeStatus?: unknown
  hardware?: unknown
  disabled?: boolean
  control?: RuntimeControlState
  activeTargets?: readonly string[]
  inFlightTargets?: readonly string[]
  gatewayReachable?: boolean
  onSelectManaged?(target: string): void
  onSelectByo?(): void
  onSelectDefault?(): void
  onConfirmRuntime?(): void
  onCancelReview?(): void
  onCancelInstall?(): void
  onRetryInstall?(): void
  onPollRuntime?(): void
  onRemoveRuntime?(target: string): void
  onApplyRuntime?(target: string): void
  profile?: unknown
  advancedValidationError?: string | null
  onProfileChange?(profile: unknown): void
}

function runtimePathCard(
  props: DnnRuntimePathsProps,
  key: string,
  title: string,
  description: string,
  badge: string,
  color: string,
  buttonLabel?: string,
  onClick?: () => void,
): Element {
  return react.createElement(
    'div',
    {
      key,
      style: {
        border: '1px solid var(--dsh-border, rgba(127,127,127,.25))',
        borderRadius: 6,
        padding: '8px 10px',
        marginTop: 6,
        fontSize: 12,
        lineHeight: 1.5,
      },
    },
    react.createElement(
      'div',
      { style: { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' } },
      react.createElement('span', { style: { fontWeight: 600 } }, title),
      react.createElement('span', { style: { color, fontSize: 11, fontWeight: 500 } }, badge),
    ),
    react.createElement(
      'div',
      { style: { marginTop: 2, color: 'var(--dsh-text-secondary, #888)' } },
      description,
    ),
    buttonLabel
      ? react.createElement(
          'button',
          {
            type: 'button',
            disabled: !!props.disabled,
            onClick: () => {
              onClick?.()
            },
            style: { marginTop: 4, fontSize: 11 },
          },
          buttonLabel,
        )
      : null,
  )
}

function runtimeManagedPathCards(
  props: DnnRuntimePathsProps,
  targets: RuntimeTargetCard[],
): Element[] {
  const cards: Element[] = []
  for (const target of targets) {
    const color = target.readyGreen
      ? '#2da44e'
      : target.supportLevel === 'candidate'
        ? '#9a6700'
        : '#6e7781'
    const prerequisites = target.prerequisites.length
      ? ' · 前提：' + target.prerequisites.join('；')
      : ''
    cards.push(
      runtimePathCard(
        props,
        'path-managed-' + target.target,
        '托管 ' + target.title,
        target.package + '==' + target.version + ' · ' + target.provider + prerequisites,
        target.statusLabel,
        color,
        '查看固定清单 / 安装确认（' + target.target + '）',
        () => props.onSelectManaged?.(target.target),
      ),
    )
  }
  return cards
}

function runtimePathCards(props: DnnRuntimePathsProps, model: RuntimePathsModel): Element[] {
  return [
    runtimePathCard(
      props,
      'path-default',
      model.defaultPath.title,
      model.defaultPath.description,
      model.defaultPath.statusLabel,
      '#2da44e',
      '使用默认 OpenCV CPU',
      props.onSelectDefault,
    ),
    ...runtimeManagedPathCards(props, model.managedPath.targets),
    runtimePathCard(
      props,
      'path-byo',
      model.byoPath.title,
      model.byoPath.description,
      '只读使用',
      '#6e7781',
      '配置自备 runtime / 高级 profile',
      props.onSelectByo,
    ),
  ]
}

function runtimeControlPanelElement(props: DnnRuntimePathsProps): Element | null {
  return props.control
    ? react.createElement(DnnRuntimeControlPanel, {
        key: 'runtime-control-panel',
        control: props.control,
        activeTargets: props.activeTargets,
        inFlightTargets: props.inFlightTargets,
        gatewayReachable: props.gatewayReachable,
        disabled: props.disabled,
        onConfirm: props.onConfirmRuntime,
        onCancelReview: props.onCancelReview,
        onCancelInstall: props.onCancelInstall,
        onRetry: props.onRetryInstall,
        onPoll: props.onPollRuntime,
        onRemove: props.onRemoveRuntime,
        onApplyRuntime: props.onApplyRuntime,
        onReview: props.onSelectManaged,
      })
    : null
}

function runtimeAdvancedPanelElement(props: DnnRuntimePathsProps): Element {
  return react.createElement(DnnAdvancedPanel, {
    key: 'runtime-advanced-panel',
    status: props.status,
    runtimeStatus: props.runtimeStatus,
    profile: props.profile,
    validationError: props.advancedValidationError,
    disabled: props.disabled,
    onChange: (next) => props.onProfileChange?.(next),
  })
}

export function DnnRuntimePaths(props: DnnRuntimePathsProps): Element {
  const model = runtimePathsModel(props.status, {
    runtimeCatalog: props.runtimeCatalog,
    runtimeStatus: props.runtimeStatus,
    hardware: props.hardware,
  })
  const cards = runtimePathCards(props, model)
  return react.createElement(
    'section',
    { 'data-dnn-paths': 'three', style: { marginTop: 10 } },
    react.createElement(
      'div',
      { style: { fontSize: 12, fontWeight: 600 } },
      '推理运行路径（三路径）',
    ),
    react.createElement(
      'div',
      {
        style: {
          marginTop: 4,
          fontSize: 12,
          lineHeight: 1.6,
          color: 'var(--dsh-text-secondary, #888)',
        },
      },
      model.introText,
    ),
    react.createElement(
      'div',
      { style: { marginTop: 4, fontSize: 11, color: '#9a6700' } },
      model.hardwareRecommendation,
    ),
    cards,
    react.createElement(
      'div',
      { style: { marginTop: 4, fontSize: 11, color: 'var(--dsh-text-secondary, #888)' } },
      '不会自动安装、不会自动切换 active；托管候选/未就绪状态不显示绿色就绪。',
    ),
    runtimeControlPanelElement(props),
    runtimeAdvancedPanelElement(props),
  )
}
