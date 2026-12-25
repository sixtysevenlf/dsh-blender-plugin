/** DNN config-card section: head, DIY fields, actions and the modal assembly. */
import { asArray, asRecord } from '../../../contracts/dynamic.js'
import type { Obj, ReactLike } from '../context.js'
import type { DataApi } from '../data.js'
import {
  DNN_DOCS_URL,
  DNN_EXPERIMENTAL_TEXT,
  dnnApplyPayload,
  dnnCanCancelPending,
  dnnCanRollback,
  dnnCandidateFromStatus,
  dnnControlState,
  dnnDefaultSelection,
  dnnDownloadPromptVisible,
  dnnFormUpdate,
  dnnRpcPayload,
  dnnStatusText,
  type DnnCandidate,
} from '../../../features/dnn/client.js'
import { ConfigButton, ConfigNotice } from './shell.js'
import {
  runDnnAction,
  useDnnConfigCore,
  useDnnRuntimeCore,
  type DnnActions,
  type DnnCore,
  type DnnFeedbackState,
  type DnnModalKind,
} from './dnn-core.js'
import { DnnFeedback, DnnField, DnnSelect, DnnStatusDetails } from './dnn-fields.js'
import { DnnDownloadModal, DnnProbeModal, DnnRuntimeJobDetails } from './dnn-modals.js'
import {
  activeManagedTargets,
  bindDnnRuntime,
  DnnRuntimePaths,
  inFlightManagedTargets,
} from './dnn-runtime.js'
import {
  bindDnnRuntimeControlsWithApi,
  runtimeApplyPatch,
  useDnnRuntimeControls,
  type DnnRuntimeControlsHook,
  type RuntimeControlState,
} from './dnn-runtime-controls.js'
import { advancedApplyBlockReason } from './dnn-advanced.js'
import { bindDnnModels, DnnModelsPanel } from './dnn-models.js'

type Element = ReturnType<ReactLike['createElement']>

let react: ReactLike
let api: DataApi

export function bindDnn(React: ReactLike, data: DataApi): void {
  react = React
  api = data
  bindDnnRuntime(React)
  bindDnnRuntimeControlsWithApi(React, data)
  bindDnnModels(React)
}

function dnnHeadIntroChildren(): Element[] {
  return [
    react.createElement(
      'div',
      {
        key: 'dnn-head',
        style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' },
      },
      react.createElement('div', { style: { fontSize: 14, fontWeight: 600 } }, '视觉检测（DNN）'),
      react.createElement(
        'span',
        {
          style: {
            padding: '1px 7px',
            borderRadius: 999,
            fontSize: 11,
            color: '#fff',
            background: '#bf8700',
          },
        },
        '实验性',
      ),
    ),
    react.createElement(
      'div',
      {
        key: 'dnn-desc',
        style: {
          marginTop: 4,
          fontSize: 12,
          lineHeight: 1.6,
          color: 'var(--dsh-text-secondary, #888)',
        },
      },
      DNN_EXPERIMENTAL_TEXT,
    ),
    react.createElement(
      'div',
      { key: 'dnn-doc', style: { marginTop: 4, fontSize: 12 } },
      react.createElement(
        'a',
        { href: DNN_DOCS_URL, target: '_blank', rel: 'noreferrer' },
        '自定义后端与 GPU DIY 文档',
      ),
    ),
  ]
}

interface DnnHeadProps {
  status: unknown
  error: string | null
  envLocked: boolean
}

function dnnHeadChildren(props: DnnHeadProps): Element[] {
  const config = asRecord(asRecord(props.status).config)
  const statusText = dnnStatusText(props.status)
  const statusColor =
    config.phase === 'failed'
      ? '#d33'
      : config.phase === 'pending' || config.phase === 'switching'
        ? '#9a6700'
        : 'var(--dsh-text-secondary, #888)'
  const children = dnnHeadIntroChildren()
  children.push(
    react.createElement(
      'div',
      {
        key: 'dnn-status',
        style: { marginTop: 8, fontSize: 12, lineHeight: 1.6, color: statusColor },
      },
      statusText,
    ),
  )
  children.push(react.createElement(DnnStatusDetails, { key: 'dnn-details', status: props.status }))
  if (props.error) {
    children.push(
      react.createElement(
        'div',
        { key: 'dnn-error', style: { color: '#d33', fontSize: 12, marginTop: 6 } },
        props.error,
      ),
    )
  }
  if (props.envLocked) {
    children.push(
      react.createElement(
        ConfigNotice,
        { key: 'dnn-env-lock', kind: 'warning' },
        'features.dnn 由 DSH_BLENDER_DNN 环境变量锁定，开关不可用；其他 DNN 字段仍可保存并热应用。移除该环境变量并重启 Gateway 后才能在配置卡修改开关。',
      ),
    )
  }
  return children
}

interface DnnSwitchRowProps {
  enabled: boolean
  disabled: boolean
  onToggle(next: boolean): void
}

function DnnSwitchRow(props: DnnSwitchRowProps): Element {
  return react.createElement(
    'label',
    {
      style: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '10px 0 4px',
        fontSize: 13,
        cursor: props.disabled ? 'default' : 'pointer',
      },
    },
    react.createElement('input', {
      type: 'checkbox',
      checked: props.enabled,
      disabled: props.disabled,
      onChange: (e: unknown) => {
        props.onToggle(!!asRecord(asRecord(e).target).checked)
      },
    }),
    react.createElement('span', null, '启用 features.dnn（视觉 DNN：预设与通用模型）'),
  )
}

interface DnnNoModelNoticeProps {
  disabled: boolean
  onDownload(): void
}

function DnnNoModelNotice(props: DnnNoModelNoticeProps): Element {
  return react.createElement(
    ConfigNotice,
    { kind: 'warning' },
    react.createElement(
      'div',
      null,
      '模型目录里没有 .onnx 模型：现在保存后，vision_detect 会以 dnn_no_model 失败。请下载预设模型，或按文档自行放置模型与 models.yml。',
    ),
    react.createElement(
      'div',
      { style: { display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' } },
      react.createElement(
        ConfigButton,
        { primary: true, disabled: props.disabled, onClick: props.onDownload },
        '下载预设模型',
      ),
      react.createElement(
        'a',
        {
          href: DNN_DOCS_URL,
          target: '_blank',
          rel: 'noreferrer',
          style: { fontSize: 12, alignSelf: 'center' },
        },
        '查看文档',
      ),
    ),
  )
}

interface DnnDiyProps {
  effective: DnnCandidate
  disabled: boolean
  onPatch(value: Obj): void
}

function dnnDiyFieldChildren(props: DnnDiyProps): Element[] {
  const effective = props.effective
  return [
    react.createElement(
      'div',
      { key: 'dnn-diy-head', style: { marginTop: 10, fontSize: 12, fontWeight: 600 } },
      '自定义后端（可选；默认 OpenCV + CPU）',
    ),
    react.createElement(
      'div',
      {
        key: 'dnn-fields',
        style: { display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6 },
      },
      react.createElement(DnnField, {
        label: '解释器 python',
        hint: '留空自动探测；可填绝对路径',
        value: effective.vision.python,
        disabled: props.disabled,
        placeholder: '例如 C:\\Python311\\python.exe',
        onChange: (value: string) => {
          props.onPatch({ python: value })
        },
      }),
      react.createElement(DnnField, {
        label: '自定义 venv（vision.venv）',
        hint: '留空使用托管 venv；GPU 需在此 venv 自行安装 onnxruntime',
        value: effective.vision.venv,
        disabled: props.disabled,
        placeholder: '例如 C:\\venvs\\blender-onnx',
        onChange: (value: string) => {
          props.onPatch({ venv: value })
        },
      }),
      react.createElement(DnnSelect, {
        label: 'DNN 后端（vision.dnn.backend）',
        hint: 'opencv 默认 CPU；onnxruntime 需要自备 venv',
        value: effective.vision.dnn.backend,
        disabled: props.disabled,
        options: [
          { value: 'opencv', label: 'opencv（默认，CPU）' },
          { value: 'onnxruntime', label: 'onnxruntime（自备 venv）' },
        ],
        onChange: (value: string) => {
          props.onPatch(value === 'opencv' ? { backend: value, device: 'cpu' } : { backend: value })
        },
      }),
      react.createElement(DnnSelect, {
        label: '设备（vision.dnn.device）',
        hint: 'opencv 只能 cpu；auto/gpu 需要 onnxruntime',
        value: effective.vision.dnn.device,
        disabled: props.disabled || effective.vision.dnn.backend === 'opencv',
        options: [
          { value: 'cpu', label: 'cpu' },
          { value: 'auto', label: 'auto（优先 GPU，可回退 CPU）' },
          { value: 'gpu', label: 'gpu（无可用 provider 时报错）' },
        ],
        onChange: (value: string) => {
          props.onPatch({ device: value })
        },
      }),
      react.createElement(DnnField, {
        key: 'dnn-model',
        label: '模型（vision.model）',
        hint: '预设：yolov5n / yolov5s / yolov5m / yolov5l / yolov5x；也可填 models.yml 里的任意 key',
        value: effective.vision.model,
        disabled: props.disabled,
        placeholder: 'yolov5n',
        onChange: (value: string) => {
          props.onPatch({ model: value })
        },
      }),
    ),
  ]
}

interface DnnActionRowProps {
  busy: boolean
  disabled: boolean
  status: unknown
  onApply(): void
  onProbe(): void
  onCancelPending(): void
  onRollback(): void
  onDownload(): void
  onRefresh(): void
}

function DnnActionRow(props: DnnActionRowProps): Element {
  return react.createElement(
    'div',
    { style: { display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' } },
    react.createElement(
      ConfigButton,
      { primary: true, disabled: props.disabled, onClick: props.onApply },
      props.busy ? '处理中…' : '保存并应用',
    ),
    react.createElement(
      ConfigButton,
      { disabled: props.disabled, onClick: props.onProbe },
      '检测可用性',
    ),
    react.createElement(
      ConfigButton,
      {
        disabled: props.disabled || !dnnCanCancelPending(props.status),
        onClick: props.onCancelPending,
      },
      '取消等待',
    ),
    react.createElement(
      ConfigButton,
      { disabled: props.disabled || !dnnCanRollback(props.status), onClick: props.onRollback },
      '回滚上一版',
    ),
    react.createElement(
      ConfigButton,
      { disabled: props.disabled, onClick: props.onDownload },
      '下载预设模型…',
    ),
    react.createElement(
      ConfigButton,
      { disabled: props.disabled, onClick: props.onRefresh },
      '刷新状态',
    ),
  )
}

interface DnnSectionProps {
  core: DnnCore
  status: unknown
  busy: boolean
  modal: DnnModalKind
  selection: string[]
  probe: unknown
  runtimeCatalog: unknown
  runtimeStatus: unknown
  runtimeControl: RuntimeControlState
  activeTargets: readonly string[]
  inFlightTargets: readonly string[]
  gatewayReachable: boolean
  advancedValidationError: string | null
  feedback: DnnFeedbackState | null
  downloadError: string | null
  envLocked: boolean
  enabled: boolean
  controls: { switchDisabled: boolean; fieldDisabled: boolean }
  effective: DnnCandidate
  onToggleEnabled(next: boolean): void
  onPatch(value: Obj): void
  onToggleSelection(id: string): void
  onOpenDownload(): void
  onRunAction(payload: Obj): void
  onCancelDownload(): void
  onCloseProbe(): void
  onSelectManaged(target: string): void
  onSelectByo(): void
  onSelectDefault(): void
  onConfirmRuntime(): void
  onCancelReview(): void
  onCancelInstall(): void
  onRetryRuntime(): void
  onPollRuntime(): void
  onRemoveRuntime(target: string): void
  onApplyRuntime(target: string): void
}

function dnnEnabledChildren(props: DnnSectionProps): Element[] {
  const children: Element[] = []
  if (dnnDownloadPromptVisible(props.status)) {
    children.push(
      react.createElement(DnnNoModelNotice, {
        key: 'dnn-no-model',
        disabled: props.controls.fieldDisabled,
        onDownload: props.onOpenDownload,
      }),
    )
  }
  children.push(
    ...dnnDiyFieldChildren({
      effective: props.effective,
      disabled: props.controls.fieldDisabled,
      onPatch: props.onPatch,
    }),
  )
  children.push(
    react.createElement(DnnModelsPanel, {
      key: 'dnn-models-panel',
      status: props.status,
      disabled: props.controls.fieldDisabled,
      onOpenDownload: props.onOpenDownload,
    }),
  )
  return children
}

function dnnModalChildren(props: DnnSectionProps): Element[] {
  if (props.modal === 'download') {
    return [
      react.createElement(DnnDownloadModal, {
        key: 'dnn-download-modal',
        selection: props.selection,
        busy: props.busy,
        error: props.downloadError,
        downloadable: asArray(asRecord(props.status).downloadable),
        onToggle: props.onToggleSelection,
        onCancel: props.onCancelDownload,
        onConfirm: () => {
          props.onRunAction(dnnRpcPayload('download', { ids: props.selection.slice() }))
        },
      }),
    ]
  }
  if (props.modal === 'probe') {
    return [
      react.createElement(DnnProbeModal, {
        key: 'dnn-probe-modal',
        result: props.probe,
        onClose: props.onCloseProbe,
      }),
    ]
  }
  return []
}

function dnnSectionChildren(props: DnnSectionProps): Element[] {
  const children = dnnHeadChildren({
    status: props.status,
    error: props.core.view.error,
    envLocked: props.envLocked,
  })
  children.push(
    react.createElement(DnnSwitchRow, {
      key: 'dnn-switch',
      enabled: props.enabled,
      disabled: props.controls.switchDisabled,
      onToggle: props.onToggleEnabled,
    }),
  )
  children.push(
    react.createElement(DnnRuntimePaths, {
      key: 'dnn-runtime-paths',
      status: props.status,
      runtimeCatalog: props.runtimeCatalog,
      runtimeStatus: props.runtimeStatus,
      disabled: props.controls.fieldDisabled,
      control: props.runtimeControl,
      activeTargets: props.activeTargets,
      inFlightTargets: props.inFlightTargets,
      gatewayReachable: props.gatewayReachable,
      onSelectManaged: props.onSelectManaged,
      onSelectByo: props.onSelectByo,
      onSelectDefault: props.onSelectDefault,
      onConfirmRuntime: props.onConfirmRuntime,
      onCancelReview: props.onCancelReview,
      onCancelInstall: props.onCancelInstall,
      onRetryInstall: props.onRetryRuntime,
      onPollRuntime: props.onPollRuntime,
      onRemoveRuntime: props.onRemoveRuntime,
      onApplyRuntime: props.onApplyRuntime,
      profile: props.effective.vision.dnn.executionProfile,
      advancedValidationError: props.advancedValidationError,
      onProfileChange: (profile: unknown) => {
        props.onPatch({ executionProfile: profile })
      },
    }),
  )
  if (props.enabled) {
    children.push(...dnnEnabledChildren(props))
  } else {
    children.push(
      react.createElement(
        'div',
        {
          key: 'dnn-off-hint',
          style: { fontSize: 11, color: 'var(--dsh-text-secondary, #888)', marginTop: 4 },
        },
        'DNN 关闭时，vision_detect 会在启动 worker 之前返回 stage=config、code=dnn_disabled，不会自动下载模型。',
      ),
    )
  }
  children.push(
    react.createElement(DnnRuntimeJobDetails, {
      key: 'dnn-runtime-job-details',
      control: props.runtimeControl,
    }),
  )
  children.push(
    react.createElement(DnnActionRow, {
      key: 'dnn-actions',
      busy: props.busy,
      disabled: props.controls.fieldDisabled,
      status: props.status,
      onApply: () => {
        props.onRunAction(dnnApplyPayload(props.effective))
      },
      onProbe: () => {
        props.onRunAction(dnnRpcPayload('probe', { candidate: props.effective }))
      },
      onCancelPending: () => {
        props.onRunAction(dnnRpcPayload('cancel-pending'))
      },
      onRollback: () => {
        props.onRunAction(dnnRpcPayload('rollback'))
      },
      onDownload: props.onOpenDownload,
      onRefresh: () => {
        void props.core.loadStatus(false)
      },
    }),
  )
  children.push(react.createElement(DnnFeedback, { key: 'dnn-feedback', feedback: props.feedback }))
  children.push(...dnnModalChildren(props))
  return children
}

function nextSelection(selection: string[], id: string): string[] {
  const next = selection.filter((entry) => entry !== id)
  if (next.length === selection.length) next.push(id)
  return next
}

interface DnnSectionActionArgs {
  core: DnnCore
  effective: DnnCandidate
  status: unknown
  selection: string[]
  setForm(value: DnnCandidate | null): void
  setModal(value: DnnModalKind): void
  setSelection(value: string[]): void
  setProbe(value: unknown): void
  setFeedback(value: DnnFeedbackState | null): void
  setDownloadError(value: string | null): void
}

interface DnnSectionActions {
  patch(value: Obj): void
  openDownload(): void
  toggleEnabled(next: boolean): void
  toggleSelection(id: string): void
  runAction(payload: Obj): void
  applyRuntime(target: string): void
}

function dnnSectionFormActions(
  args: DnnSectionActionArgs,
): Pick<DnnSectionActions, 'patch' | 'openDownload' | 'toggleEnabled' | 'toggleSelection'> {
  const {
    effective,
    status,
    selection,
    setForm,
    setModal,
    setSelection,
    setFeedback,
    setDownloadError,
  } = args
  function patch(value: Obj): void {
    setForm(dnnFormUpdate(effective, value))
    setFeedback(null)
  }
  function openDownload(): void {
    setSelection(dnnDefaultSelection())
    setDownloadError(null)
    setModal('download')
  }
  function toggleEnabled(next: boolean): void {
    setForm(dnnFormUpdate(effective, { dnn: next }))
    setFeedback(null)
    if (next && dnnDownloadPromptVisible(status)) openDownload()
  }
  function toggleSelection(id: string): void {
    const next = nextSelection(selection, id)
    if (!next.length) setDownloadError('请至少选择一个模型')
    else setDownloadError(null)
    setSelection(next)
  }
  return { patch, openDownload, toggleEnabled, toggleSelection }
}

function dnnSectionRunActions(
  args: DnnSectionActionArgs,
): Pick<DnnSectionActions, 'runAction' | 'applyRuntime'> {
  const { core, effective, status, setProbe, setModal, setForm, setFeedback, setDownloadError } =
    args
  const deps: DnnActions = {
    core,
    effective,
    status,
    setProbe,
    setModal,
    setForm,
    setFeedback,
    setDownloadError,
  }
  function runAction(payload: Obj): void {
    if (payload.op === 'apply' || payload.op === 'probe') {
      const block = advancedApplyBlockReason(payload.candidate)
      if (block) {
        setFeedback({ kind: 'error', text: block })
        return
      }
    }
    runDnnAction(deps, payload)
  }
  function applyRuntime(target: string): void {
    const next = dnnFormUpdate(effective, runtimeApplyPatch(target))
    setForm(next)
    setFeedback(null)
    runDnnAction(deps, dnnApplyPayload(next))
  }
  return { runAction, applyRuntime }
}

function dnnRuntimeHandlers(
  runtimeControls: DnnRuntimeControlsHook,
  setFeedback: (value: DnnFeedbackState | null) => void,
  patch: (value: Obj) => void,
  applyRuntime: (target: string) => void,
): Pick<
  DnnSectionProps,
  | 'onSelectManaged'
  | 'onSelectByo'
  | 'onSelectDefault'
  | 'onConfirmRuntime'
  | 'onCancelReview'
  | 'onCancelInstall'
  | 'onRetryRuntime'
  | 'onPollRuntime'
  | 'onRemoveRuntime'
  | 'onApplyRuntime'
> {
  return {
    onSelectManaged: (target: string) => {
      void runtimeControls.review(target)
    },
    onSelectByo: () => {
      setFeedback({
        kind: 'warning',
        text: '自备 runtime / 高级 profile 请在高级自备区域编辑；默认 OpenCV CPU 保持不变。',
      })
    },
    onSelectDefault: () => {
      patch({ backend: 'opencv', device: 'cpu', runtime: '', executionProfile: null })
    },
    onConfirmRuntime: () => {
      void runtimeControls.confirm()
    },
    onCancelReview: () => {
      runtimeControls.cancelReview()
    },
    onCancelInstall: () => {
      void runtimeControls.cancel()
    },
    onRetryRuntime: () => {
      void runtimeControls.retry()
    },
    onPollRuntime: () => {
      void runtimeControls.poll()
    },
    onRemoveRuntime: (target: string) => {
      void runtimeControls.remove(target)
    },
    onApplyRuntime: applyRuntime,
  }
}

function useDnnSection(): DnnSectionProps {
  const core = useDnnConfigCore()
  const runtimeCore = useDnnRuntimeCore()
  const status = core.view.status
  const activeTargets = activeManagedTargets(status)
  const inFlightTargets = inFlightManagedTargets(runtimeCore.view.status)
  const runtimeControls = useDnnRuntimeControls(activeTargets, inFlightTargets)
  const [form, setForm] = react.useState<DnnCandidate | null>(null)
  const [modal, setModal] = react.useState<DnnModalKind>(null)
  const [selection, setSelection] = react.useState<string[]>(dnnDefaultSelection)
  const [probe, setProbe] = react.useState<unknown>(null)
  const [feedback, setFeedback] = react.useState<DnnFeedbackState | null>(null)
  const [downloadError, setDownloadError] = react.useState<string | null>(null)

  const effective = form || dnnCandidateFromStatus(status)
  const envLocked = !!asRecord(status).envLocked
  const controls = dnnControlState(status, core.view.busy, !!api.getPresenceRpc())
  const enabled = effective.features.dnn === true
  const actionArgs: DnnSectionActionArgs = {
    core,
    effective,
    status,
    selection,
    setForm,
    setModal,
    setSelection,
    setProbe,
    setFeedback,
    setDownloadError,
  }
  const { patch, openDownload, toggleEnabled, toggleSelection } = dnnSectionFormActions(actionArgs)
  const { runAction, applyRuntime } = dnnSectionRunActions(actionArgs)
  const gatewayRecord = asRecord(asRecord(status).gateway)
  const gatewayReachable = gatewayRecord.reachable !== false

  return {
    core,
    status,
    busy: core.view.busy,
    modal,
    selection,
    probe,
    runtimeCatalog: runtimeCore.view.catalog,
    runtimeStatus: runtimeCore.view.status,
    runtimeControl: runtimeControls.state,
    activeTargets,
    inFlightTargets,
    gatewayReachable,
    advancedValidationError: advancedApplyBlockReason(effective),
    feedback,
    downloadError,
    envLocked,
    enabled,
    controls,
    effective,
    onToggleEnabled: toggleEnabled,
    onPatch: patch,
    onToggleSelection: toggleSelection,
    onOpenDownload: openDownload,
    onRunAction: runAction,
    onCancelDownload: () => {
      setModal(null)
      setDownloadError(null)
    },
    onCloseProbe: () => {
      setModal(null)
    },
    ...dnnRuntimeHandlers(runtimeControls, setFeedback, patch, applyRuntime),
  }
}

export function DnnConfigSection(): Element {
  return react.createElement(
    'div',
    {
      style: {
        marginTop: 18,
        paddingTop: 14,
        borderTop: '1px solid var(--dsh-border, rgba(127,127,127,.22))',
      },
    },
    dnnSectionChildren(useDnnSection()),
  )
}
