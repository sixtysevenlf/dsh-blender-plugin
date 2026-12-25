/**
 * Managed runtime controls (tasks 6.5/6.6): fixed manifest review, explicit
 * confirmation, redacted progress/cancel/retry/remove, and manual apply.
 *
 * Browser-safe: uses only owner RPC through the DSH presence connection and
 * never imports ORT/Node APIs. Confirmation tokens are only sent to the RPC,
 * never persisted or rendered in logs/errors.
 */
import { asArray, asRecord } from '../../../contracts/dynamic.js'
import type { ReactLike } from '../context.js'
import {
  callDnnRuntimeRpc,
  dnnFormatBytes,
  type PresenceRpcCall,
} from '../../../features/dnn/client.js'

type Element = ReturnType<ReactLike['createElement']>

let react: ReactLike

export function bindDnnRuntimeControls(React: ReactLike): void {
  react = React
}

export interface RuntimeManifestWheelView {
  filename: string
  sha256: string
  size: number
  sizeText: string
  url: string
  pythonTag: string
  abiTag: string
}

export interface RuntimeManifestPackageView {
  name: string
  version: string
  requirement: string
  direct: boolean
  license: string
  licenseUrl: string
  source: string
  proprietary: boolean
  wheels: RuntimeManifestWheelView[]
}

export interface RuntimeManifestView {
  schemaVersion: number
  target: string
  platform: string
  supportLevel: string
  provider: string
  package: { name: string; version: string; extras: string[]; requirement: string }
  lock: { file: string; sha256: string }
  packages: RuntimeManifestPackageView[]
  prerequisites: string[]
  proprietaryComponents: string[]
  includesProprietary: boolean
  estimatedCompressedBytes: number
  estimatedSizeText: string
  planDigest: string
}

export interface RuntimeControlError {
  code: string
  stage?: string
  message: string
}

export interface RuntimeControlState {
  phase: 'idle' | 'reviewing' | 'installing' | 'verified' | 'failed' | 'cancelled'
  target?: string
  plan?: Record<string, unknown>
  confirmation?: { token: string; target?: string; planDigest?: string; expiresAt?: string }
  manifest?: RuntimeManifestView
  jobId?: string
  job?: Record<string, unknown> | null
  error?: RuntimeControlError | null
  runtimeReady: boolean
  applied: boolean
  oldReady?: Record<string, unknown> | null
  installationId?: string | null
}

export function initialRuntimeControlState(): RuntimeControlState {
  return { phase: 'idle', runtimeReady: false, applied: false, error: null }
}

function redactClientText(input: unknown): string {
  let text = String(input ?? '')
  text = text.replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]*@/gi, '$1[redacted]@')
  text = text.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]')
  text = text.replace(
    /(\b[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?|AUTH)[A-Z0-9_]*\s*=\s*)([^\s]+)/gi,
    '$1[redacted]',
  )
  text = text.replace(/([?&](?:token|key|secret|password|auth|api_key)=)[^&\s]+/gi, '$1[redacted]')
  return text
}

export function runtimeManifestView(rawPlan: unknown): RuntimeManifestView {
  const plan = asRecord(rawPlan)
  const pkgRaw = asRecord(plan.package)
  const lockRaw = asRecord(plan.lock)
  const packages: RuntimeManifestPackageView[] = asArray(plan.packages).map((raw) => {
    const pkg = asRecord(raw)
    const direct = pkg.direct === true
    const name = String(pkg.name || '')
    const version = String(pkg.version || '')
    return {
      name,
      version,
      requirement: direct
        ? String(pkg.requirement || name + '==' + version)
        : name + '==' + version,
      direct,
      license: String(pkg.license || ''),
      licenseUrl: String(pkg.licenseUrl || ''),
      source: String(pkg.source || ''),
      proprietary: pkg.proprietary === true,
      wheels: asArray(pkg.wheels).map((rawWheel) => {
        const wheel = asRecord(rawWheel)
        const size = Number(wheel.size || 0)
        return {
          filename: String(wheel.filename || ''),
          sha256: String(wheel.sha256 || ''),
          size,
          sizeText: dnnFormatBytes(size),
          url: String(wheel.url || ''),
          pythonTag: String(wheel.pythonTag || ''),
          abiTag: String(wheel.abiTag || ''),
        }
      }),
    }
  })
  const estimated = Number(plan.estimatedCompressedBytes || 0)
  return {
    schemaVersion: Number(plan.schemaVersion || 1),
    target: String(plan.target || ''),
    platform: String(plan.platform || ''),
    supportLevel: String(plan.supportLevel || 'candidate'),
    provider: String(plan.provider || ''),
    package: {
      name: String(pkgRaw.name || ''),
      version: String(pkgRaw.version || ''),
      extras: asArray(pkgRaw.extras).map((item) => String(item)),
      requirement: String(pkgRaw.requirement || ''),
    },
    lock: { file: String(lockRaw.file || ''), sha256: String(lockRaw.sha256 || '') },
    packages,
    prerequisites: asArray(plan.prerequisites).map((item) => String(item)),
    proprietaryComponents: asArray(plan.proprietaryComponents).map((item) => String(item)),
    includesProprietary: plan.includesProprietary === true,
    estimatedCompressedBytes: estimated,
    estimatedSizeText: dnnFormatBytes(estimated),
    planDigest: String(plan.planDigest || ''),
  }
}

function rpcFailure(res: unknown): { code: string; message: string } | null {
  const record = asRecord(res)
  if (record.ok === true) return null
  const error = asRecord(record.error)
  return {
    code: String(error.code || 'rpc_failed'),
    message: redactClientText(error.message || 'runtime RPC failed'),
  }
}

function rpcValue(res: unknown): Record<string, unknown> {
  return asRecord(asRecord(res).value)
}

export type RuntimeActionResult =
  | { ok: true; state: RuntimeControlState }
  | { ok: false; code: string; message: string; state: RuntimeControlState }

export async function reviewRuntimeTarget(
  target: string,
  rpc: PresenceRpcCall,
): Promise<RuntimeActionResult> {
  const res = await callDnnRuntimeRpc(rpc, 'vision.runtime.plan', { target })
  const err = rpcFailure(res)
  if (err) {
    return {
      ok: false,
      code: err.code,
      message: err.message,
      state: { ...initialRuntimeControlState(), error: err },
    }
  }
  const value = rpcValue(res)
  const plan = asRecord(value.plan)
  const confirmationRaw = asRecord(value.confirmation)
  const token = String(confirmationRaw.token || '')
  if (!plan.target || !token) {
    return {
      ok: false,
      code: 'vision_runtime_plan_invalid',
      message: 'runtime plan response is incomplete',
      state: {
        ...initialRuntimeControlState(),
        error: {
          code: 'vision_runtime_plan_invalid',
          message: 'runtime plan response is incomplete',
        },
      },
    }
  }
  const state: RuntimeControlState = {
    phase: 'reviewing',
    target,
    plan,
    confirmation: {
      token,
      target: String(confirmationRaw.target || target),
      planDigest: String(confirmationRaw.planDigest || ''),
      expiresAt: String(confirmationRaw.expiresAt || ''),
    },
    manifest: runtimeManifestView(plan),
    job: null,
    error: null,
    runtimeReady: false,
    applied: false,
    oldReady: null,
  }
  return { ok: true, state }
}

export function cancelRuntimeReview(state: RuntimeControlState): RuntimeControlState {
  return {
    ...initialRuntimeControlState(),
    oldReady: state.oldReady ?? null,
    job: null,
  }
}

export async function confirmRuntimeInstall(
  state: RuntimeControlState,
  rpc: PresenceRpcCall,
): Promise<RuntimeActionResult> {
  if (state.phase !== 'reviewing' || !state.target || !state.confirmation?.token) {
    return {
      ok: false,
      code: 'invalid_state',
      message: 'runtime install requires a reviewed plan and confirmation',
      state,
    }
  }
  const res = await callDnnRuntimeRpc(rpc, 'vision.runtime.install', {
    target: state.target,
    confirmation: state.confirmation.token,
  })
  const err = rpcFailure(res)
  if (err) {
    return {
      ok: false,
      code: err.code,
      message: err.message,
      state: {
        ...state,
        phase: 'reviewing',
        error: err,
        runtimeReady: false,
        applied: false,
      },
    }
  }
  const value = rpcValue(res)
  const jobId = String(value.jobId || '')
  return {
    ok: true,
    state: {
      ...state,
      phase: 'installing',
      jobId,
      job: {
        jobId,
        target: state.target,
        status: 'running',
        stage: 'starting',
        progress: [],
      },
      error: null,
      runtimeReady: false,
      applied: false,
    },
  }
}

function sanitizeProgressItem(raw: unknown): Record<string, unknown> {
  const item = asRecord(raw)
  return {
    target: String(item.target || ''),
    installationId: String(item.installationId || ''),
    stage: String(item.stage || ''),
    status: String(item.status || ''),
    message: redactClientText(item.message || ''),
    at: String(item.at || ''),
  }
}

function sanitizeJob(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null
  const job = asRecord(raw)
  if (!Object.keys(job).length) return null
  const errorRaw = asRecord(job.error)
  const error =
    Object.keys(errorRaw).length > 0
      ? {
          code: String(errorRaw.code || ''),
          stage: String(errorRaw.stage || ''),
          message: redactClientText(errorRaw.message || ''),
        }
      : null
  return {
    jobId: String(job.jobId || ''),
    target: String(job.target || ''),
    status: String(job.status || ''),
    stage: String(job.stage || ''),
    installationId: String(job.installationId || ''),
    progress: asArray(job.progress).map(sanitizeProgressItem),
    error,
    startedAt: String(job.startedAt || ''),
    finishedAt: String(job.finishedAt || ''),
  }
}

export async function pollRuntimeInstall(
  state: RuntimeControlState,
  rpc: PresenceRpcCall,
): Promise<RuntimeActionResult> {
  if (!state.target) {
    return { ok: false, code: 'invalid_state', message: 'no runtime target selected', state }
  }
  const res = await callDnnRuntimeRpc(rpc, 'vision.runtime.status', { target: state.target })
  const err = rpcFailure(res)
  if (err) {
    return {
      ok: false,
      code: err.code,
      message: err.message,
      state: { ...state, error: err },
    }
  }
  const value = rpcValue(res)
  const targets = asArray(value.targets)
  const targetEntry = asRecord(
    targets.find((item) => String(asRecord(item).target || '') === state.target) ?? {},
  )
  const readyRaw = asRecord(targetEntry.ready)
  const oldReady = Object.keys(readyRaw).length > 0 ? readyRaw : (state.oldReady ?? null)
  const jobs = asRecord(value.jobs)
  const job = sanitizeJob(jobs[state.target] ?? state.job)
  const jobError = asRecord(job?.error)
  const jobStatus = String(job?.status || state.job?.status || 'running')
  const base: RuntimeControlState = {
    ...state,
    job,
    jobId: String(job?.jobId || state.jobId || ''),
    oldReady,
    error: null,
  }
  if (jobStatus === 'verified') {
    return {
      ok: true,
      state: {
        ...base,
        phase: 'verified',
        runtimeReady: true,
        applied: false,
        installationId: String(job?.installationId || readyRaw.installationId || ''),
      },
    }
  }
  if (jobStatus === 'failed') {
    return {
      ok: true,
      state: {
        ...base,
        phase: 'failed',
        runtimeReady: false,
        applied: false,
        error: {
          code: String(jobError.code || 'vision_runtime_install_failed'),
          stage: String(jobError.stage || job?.stage || 'install'),
          message: redactClientText(jobError.message || 'runtime install failed'),
        },
      },
    }
  }
  if (jobStatus === 'cancelled') {
    return {
      ok: true,
      state: {
        ...base,
        phase: 'cancelled',
        runtimeReady: false,
        applied: false,
        error: null,
      },
    }
  }
  return {
    ok: true,
    state: {
      ...base,
      phase: 'installing',
      runtimeReady: false,
      applied: false,
    },
  }
}

export async function cancelRuntimeInstall(
  state: RuntimeControlState,
  rpc: PresenceRpcCall,
): Promise<RuntimeActionResult> {
  if (!state.target) {
    return { ok: false, code: 'invalid_state', message: 'no runtime target selected', state }
  }
  const res = await callDnnRuntimeRpc(rpc, 'vision.runtime.cancel', { target: state.target })
  const err = rpcFailure(res)
  if (err) {
    return {
      ok: false,
      code: err.code,
      message: err.message,
      state: { ...state, error: err },
    }
  }
  const value = rpcValue(res)
  const status = String(value.status || 'cancelled')
  const cancelled = status === 'cancelled'
  return {
    ok: true,
    state: {
      ...state,
      phase: cancelled ? 'cancelled' : state.phase,
      runtimeReady: false,
      applied: false,
      error: null,
      job: state.job
        ? {
            ...state.job,
            status: cancelled ? 'cancelled' : String(state.job.status || ''),
            stage: cancelled ? 'cancelled' : String(state.job.stage || ''),
          }
        : null,
    },
  }
}

export async function retryRuntimeInstall(
  state: RuntimeControlState,
  rpc: PresenceRpcCall,
): Promise<RuntimeActionResult> {
  if (!state.target) {
    return { ok: false, code: 'invalid_state', message: 'no runtime target selected', state }
  }
  const plannedRaw = await callDnnRuntimeRpc(rpc, 'vision.runtime.plan', { target: state.target })
  const planErr = rpcFailure(plannedRaw)
  if (planErr) {
    return {
      ok: false,
      code: planErr.code,
      message: planErr.message,
      state: { ...state, error: planErr },
    }
  }
  const plannedValue = rpcValue(plannedRaw)
  const plan = asRecord(plannedValue.plan)
  const token = String(asRecord(plannedValue.confirmation).token || '')
  if (!token) {
    return {
      ok: false,
      code: 'vision_runtime_plan_invalid',
      message: 'retry plan response is incomplete',
      state: {
        ...state,
        error: {
          code: 'vision_runtime_plan_invalid',
          message: 'retry plan response is incomplete',
        },
      },
    }
  }
  const res = await callDnnRuntimeRpc(rpc, 'vision.runtime.retry', {
    target: state.target,
    confirmation: token,
  })
  const err = rpcFailure(res)
  if (err) {
    return {
      ok: false,
      code: err.code,
      message: err.message,
      state: { ...state, error: err },
    }
  }
  const value = rpcValue(res)
  const jobId = String(value.jobId || '')
  return {
    ok: true,
    state: {
      ...state,
      phase: 'installing',
      plan,
      confirmation: { ...asRecord(plannedValue.confirmation), token } as never,
      manifest: runtimeManifestView(plan),
      jobId,
      job: { jobId, target: state.target, status: 'running', stage: 'starting', progress: [] },
      error: null,
      runtimeReady: false,
      applied: false,
    },
  }
}

export async function removeRuntimeTarget(
  target: string,
  rpc: PresenceRpcCall,
  context: { activeTargets?: readonly string[]; inFlightTargets?: readonly string[] } = {},
): Promise<
  { ok: true; value: Record<string, unknown> } | { ok: false; code: string; message: string }
> {
  if (context.activeTargets?.includes(target)) {
    return {
      ok: false,
      code: 'vision_runtime_active',
      message: '托管目标正在活动使用，请先切换后再卸载',
    }
  }
  if (context.inFlightTargets?.includes(target)) {
    return {
      ok: false,
      code: 'vision_runtime_in_progress',
      message: '托管目标有安装或推理在途，等待完成后再卸载',
    }
  }
  const res = await callDnnRuntimeRpc(rpc, 'vision.runtime.remove', { target })
  const err = rpcFailure(res)
  if (err) return { ok: false, code: err.code, message: err.message }
  return { ok: true, value: rpcValue(res) }
}

export function runtimeApplyPatch(target: string): Record<string, unknown> {
  return {
    backend: 'onnxruntime',
    runtime: target,
    device: target === 'cpu' ? 'cpu' : 'gpu',
  }
}

export function runtimeProgressText(job: unknown): string {
  const record = asRecord(job)
  const parts: string[] = []
  const stage = String(record.stage || '')
  if (stage) parts.push(stage)
  for (const raw of asArray(record.progress)) {
    const item = asRecord(raw)
    const message = redactClientText(item.message || '')
    if (message) parts.push(String(item.stage || '') + ': ' + message)
  }
  return parts.join(' · ')
}

function failButton(label: string, onClick?: () => void, disabled = false): Element {
  return react.createElement(
    'button',
    {
      type: 'button',
      disabled: !!disabled,
      onClick: () => {
        if (!disabled) onClick?.()
      },
      style: { marginRight: 6, marginTop: 6, fontSize: 11 },
    },
    label,
  )
}

export interface DnnRuntimeControlPanelProps {
  control: RuntimeControlState
  activeTargets?: readonly string[]
  inFlightTargets?: readonly string[]
  gatewayReachable?: boolean
  disabled?: boolean
  onConfirm?(): void
  onCancelReview?(): void
  onCancelInstall?(): void
  onRetry?(): void
  onPoll?(): void
  onRemove?(target: string): void
  onApplyRuntime?(target: string): void
  onReview?(target: string): void
}

function runtimeGatewayWarning(): Element {
  return react.createElement(
    'div',
    { key: 'gw-warning', style: { color: '#9a6700', fontSize: 12, marginTop: 6 } },
    'Gateway 不可达：保存/应用尚未生效；请确认 Gateway 可达后再保存并应用。',
  )
}

function runtimeManifestHeaderChildren(manifest: RuntimeManifestView): Element[] {
  const children: Element[] = [
    react.createElement(
      'div',
      { key: 'manifest-title', style: { fontWeight: 600, fontSize: 12, marginTop: 8 } },
      '固定运行时清单确认（' + manifest.target + ' · ' + manifest.supportLevel + '）',
    ),
    react.createElement(
      'div',
      { key: 'manifest-meta', style: { fontSize: 11, lineHeight: 1.6 } },
      'provider: ' +
        manifest.provider +
        ' · 平台: ' +
        manifest.platform +
        ' · 预计下载: ' +
        manifest.estimatedSizeText +
        '（' +
        String(manifest.estimatedCompressedBytes) +
        ' B） · lock: ' +
        manifest.lock.file +
        (manifest.includesProprietary ? ' · 包含专有组件（见下）' : ''),
    ),
  ]
  if (manifest.prerequisites.length > 0) {
    children.push(
      react.createElement(
        'div',
        { key: 'manifest-prereq', style: { fontSize: 11 } },
        '前提：' + manifest.prerequisites.join('；'),
      ),
    )
  }
  if (manifest.proprietaryComponents.length > 0) {
    children.push(
      react.createElement(
        'div',
        { key: 'manifest-proprietary', style: { fontSize: 11, color: '#9a6700' } },
        '专有组件：' + manifest.proprietaryComponents.join('；'),
      ),
    )
  }
  return children
}

function runtimeManifestPackageChildren(manifest: RuntimeManifestView): Element[] {
  const children: Element[] = []
  for (const pkg of manifest.packages) {
    const wheelText = pkg.wheels
      .map(
        (wheel) =>
          wheel.filename + ' · sha256=' + wheel.sha256 + ' · ' + wheel.sizeText + ' · ' + wheel.url,
      )
      .join(' | ')
    children.push(
      react.createElement(
        'div',
        { key: 'pkg-' + pkg.name, style: { fontSize: 11, lineHeight: 1.5, marginTop: 4 } },
        react.createElement(
          'div',
          null,
          pkg.requirement +
            ' · ' +
            pkg.license +
            (pkg.proprietary ? '（专有）' : '') +
            ' · license: ' +
            pkg.licenseUrl +
            ' · source: ' +
            pkg.source,
        ),
        react.createElement(
          'div',
          { style: { color: 'var(--dsh-text-secondary, #888)' } },
          wheelText,
        ),
      ),
    )
  }
  return children
}

function runtimeReviewingChildren(
  props: DnnRuntimeControlPanelProps,
  manifest: RuntimeManifestView,
): Element[] {
  return [
    ...runtimeManifestHeaderChildren(manifest),
    ...runtimeManifestPackageChildren(manifest),
    react.createElement(
      'div',
      { key: 'manifest-actions' },
      failButton('确认安装', props.onConfirm, props.disabled || props.gatewayReachable === false),
      failButton('取消', props.onCancelReview, props.disabled),
    ),
    react.createElement(
      'div',
      {
        key: 'manifest-note',
        style: { fontSize: 11, marginTop: 4, color: 'var(--dsh-text-secondary, #888)' },
      },
      '确认前不会下载/安装；确认后安装成功也不会自动改 active，需在验证通过后手动保存并应用。',
    ),
  ]
}

function runtimeInstallingChildren(
  props: DnnRuntimeControlPanelProps,
  state: RuntimeControlState,
): Element[] {
  return [
    react.createElement(
      'div',
      { key: 'install-title', style: { fontWeight: 600, fontSize: 12, marginTop: 8 } },
      '安装/验证中（未就绪）' + (state.jobId ? ' · job ' + state.jobId : ''),
    ),
    react.createElement(
      'div',
      { key: 'install-progress', style: { fontSize: 11, lineHeight: 1.6 } },
      runtimeProgressText(state.job) || '等待安装器报告进度…',
    ),
    react.createElement(
      'div',
      { key: 'install-actions' },
      failButton('取消安装', props.onCancelInstall, props.disabled),
      failButton('刷新进度', props.onPoll, props.disabled),
    ),
  ]
}

function runtimeVerifiedChildren(
  props: DnnRuntimeControlPanelProps,
  state: RuntimeControlState,
  target: string,
): Element[] {
  return [
    react.createElement(
      'div',
      {
        key: 'verified-title',
        style: { fontWeight: 600, fontSize: 12, marginTop: 8, color: '#2da44e' },
      },
      '已验证（需手动保存并应用；尚未应用）',
    ),
    react.createElement(
      'div',
      { key: 'verified-meta', style: { fontSize: 11 } },
      'installation: ' +
        String(state.installationId || state.jobId || '') +
        '；保存并应用前 active 不会改变。',
    ),
    react.createElement(
      'div',
      { key: 'verified-actions' },
      failButton(
        '保存并应用',
        () => props.onApplyRuntime?.(target),
        props.disabled || props.gatewayReachable === false,
      ),
    ),
  ]
}

function runtimeFailedChildren(
  props: DnnRuntimeControlPanelProps,
  state: RuntimeControlState,
): Element[] {
  return [
    react.createElement(
      'div',
      {
        key: 'failed-title',
        style: { fontWeight: 600, fontSize: 12, marginTop: 8, color: '#d33' },
      },
      '安装/验证失败（未就绪）：' +
        String(state.error?.code || 'vision_runtime_install_failed') +
        (state.error?.message ? ' · ' + state.error.message : ''),
    ),
    react.createElement(
      'div',
      { key: 'failed-note', style: { fontSize: 11 } },
      '默认 OpenCV CPU 仍可用；旧版本仍保留。可查看脱敏日志后重试（新 installationId）。',
    ),
    react.createElement(
      'div',
      { key: 'failed-actions' },
      failButton('重试', props.onRetry, props.disabled),
    ),
  ]
}

function runtimeCancelledChildren(
  props: DnnRuntimeControlPanelProps,
  state: RuntimeControlState,
  target: string,
): Element[] {
  return [
    react.createElement(
      'div',
      {
        key: 'cancelled-title',
        style: { fontWeight: 600, fontSize: 12, marginTop: 8, color: '#9a6700' },
      },
      '已取消（未就绪）',
    ),
    react.createElement(
      'div',
      { key: 'cancelled-note', style: { fontSize: 11 } },
      '默认 OpenCV CPU 仍可用；旧版本仍保留。可重新查看清单并安装。',
    ),
    react.createElement(
      'div',
      { key: 'cancelled-actions' },
      failButton('重试', props.onRetry, props.disabled),
      failButton('重新选择', () => props.onReview?.(target), props.disabled),
    ),
  ]
}

function runtimeRemoveRow(
  props: DnnRuntimeControlPanelProps,
  state: RuntimeControlState,
  target: string,
): Element | null {
  if (!target || !['verified', 'failed', 'cancelled', 'installing'].includes(state.phase)) {
    return null
  }
  const active = props.activeTargets?.includes(target) === true || state.phase === 'installing'
  const inFlight = props.inFlightTargets?.includes(target) === true || state.phase === 'installing'
  const disabled = active || inFlight || !!props.disabled
  return react.createElement(
    'div',
    { key: 'remove-row', style: { marginTop: 6 } },
    failButton(
      '卸载' + (disabled ? '（活动或在途时禁用）' : ''),
      () => props.onRemove?.(target),
      disabled,
    ),
  )
}

export function DnnRuntimeControlPanel(props: DnnRuntimeControlPanelProps): Element {
  const state = props.control
  const target = state.target || ''
  const children: Element[] = []
  if (props.gatewayReachable === false) children.push(runtimeGatewayWarning())
  if (state.phase === 'reviewing' && state.manifest) {
    children.push(...runtimeReviewingChildren(props, state.manifest))
  }
  if (state.phase === 'installing') {
    children.push(...runtimeInstallingChildren(props, state))
  }
  if (state.phase === 'verified') {
    children.push(...runtimeVerifiedChildren(props, state, target))
  }
  if (state.phase === 'failed') {
    children.push(...runtimeFailedChildren(props, state))
  }
  if (state.phase === 'cancelled') {
    children.push(...runtimeCancelledChildren(props, state, target))
  }
  const removeRow = runtimeRemoveRow(props, state, target)
  if (removeRow) children.push(removeRow)
  return react.createElement(
    'section',
    { 'data-dnn-runtime-controls': state.phase, style: { marginTop: 8 } },
    ...children,
  )
}

// React hook bound through dnn.ts (bindDnnRuntimeControls(React)); kept here
// so the controls and state machine live in one browser-safe module.
let boundReact: ReactLike | null = null
let rpcApi: { getPresenceRpc?: () => PresenceRpcCall | null } | null = null

export function bindDnnRuntimeControlsWithApi(
  React: ReactLike,
  api: { getPresenceRpc?: () => PresenceRpcCall | null } | null,
): void {
  boundReact = React
  rpcApi = api
  react = React
}

export interface DnnRuntimeControlsHook {
  state: RuntimeControlState
  review(target: string): Promise<void>
  confirm(): Promise<void>
  cancelReview(): void
  poll(): Promise<void>
  cancel(): Promise<void>
  retry(): Promise<void>
  remove(target: string): Promise<void>
  targetActive(target: string): boolean
  targetInFlight(target: string): boolean
}

export function useDnnRuntimeControls(
  activeTargets: readonly string[] = [],
  serverInFlightTargets: readonly string[] = [],
): DnnRuntimeControlsHook {
  const R = boundReact || react
  const [state, setState] = R.useState<RuntimeControlState>(initialRuntimeControlState())
  const stateRef = R.useRef(state)
  stateRef.current = state
  const trigger = (promise: Promise<RuntimeActionResult | void>): Promise<void> =>
    promise.then((res) => {
      if (res && typeof res === 'object') setState(res.state)
    })
  const rpc = (): PresenceRpcCall | null => rpcApi?.getPresenceRpc?.() ?? null
  return {
    state,
    review: async (target: string) => {
      const r = rpc()
      if (!r) {
        setState((prev) => ({
          ...prev,
          error: { code: 'rpc_unavailable', message: 'DSH 连接服务不可用' },
        }))
        return
      }
      await trigger(reviewRuntimeTarget(target, r))
    },
    confirm: async () => {
      const r = rpc()
      if (!r) return
      await trigger(confirmRuntimeInstall(stateRef.current, r))
    },
    cancelReview: () => setState((prev) => cancelRuntimeReview(prev)),
    poll: async () => {
      const r = rpc()
      if (!r) return
      await trigger(pollRuntimeInstall(stateRef.current, r))
    },
    cancel: async () => {
      const r = rpc()
      if (!r) return
      await trigger(cancelRuntimeInstall(stateRef.current, r))
    },
    retry: async () => {
      const r = rpc()
      if (!r) return
      await trigger(retryRuntimeInstall(stateRef.current, r))
    },
    remove: async (target: string) => {
      const r = rpc()
      if (!r) return
      const inFlightForTarget =
        (stateRef.current.phase === 'installing' && stateRef.current.target === target) ||
        serverInFlightTargets.includes(target)
      const res = await removeRuntimeTarget(target, r, {
        activeTargets,
        inFlightTargets: inFlightForTarget ? [target] : [],
      })
      if (!res.ok) {
        setState((prev) => ({ ...prev, error: { code: res.code, message: res.message } }))
        return
      }
      await trigger(pollRuntimeInstall(stateRef.current, r))
    },
    targetActive: (target: string) => activeTargets.includes(target),
    targetInFlight: (target: string) =>
      (state.phase === 'installing' && state.target === target) ||
      serverInFlightTargets.includes(target),
  }
}
