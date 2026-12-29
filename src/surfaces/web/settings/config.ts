/**
 * virtual-gui settings core: RPC wrappers, view state machine, install prompts
 * and the install-progress poller. No JSX here; components live in config-body.ts.
 */
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { asRecord, text } from '../../../contracts/dynamic.js'
import type { Obj, ReactLike } from '../context.js'
import type { DataApi } from '../data.js'
import type { Rpc } from '../data/transport.js'
import { showAndReportUiError } from '../ui-diagnostics.js'
import { missingVirtualGuiPlans, virtualGuiCapabilityText } from '../presence.js'

let react: ReactLike
let api: DataApi

export function bindConfig(React: ReactLike, data: DataApi): void {
  react = React
  api = data
}

export interface Permission {
  allowed: boolean
  source: string
  updatedAt: string | null
}

export interface InstallState {
  state?: string
  label?: string
  planId?: string
  detail?: string
  lines?: unknown[]
}

export interface VirtualGuiView {
  loading: boolean
  error: string | null
  permission: Permission
  capability: unknown
  plans: unknown[]
  install: InstallState | null
}

export interface ConfigPrompt {
  mode: 'missing' | 'failed' | 'manual'
  plans: unknown[]
  title?: string
  detail?: string
  command?: string
  steps?: unknown
  enableAfter?: boolean
}

export type SetView = Dispatch<SetStateAction<VirtualGuiView>>

export interface VirtualGuiCore {
  view: VirtualGuiView
  setView: SetView
  prompt: ConfigPrompt | null
  setPrompt: Dispatch<SetStateAction<ConfigPrompt | null>>
  busy: boolean
  setBusy: Dispatch<SetStateAction<boolean>>
  aliveRef: RefObject<boolean>
  pendingEnableRef: RefObject<boolean>
  writePermission(next: boolean): Promise<unknown>
  loadStatus(): Promise<void>
}

function rpcOf(): Rpc | null {
  return api.getPresenceRpc()
}

function failVirtualGui(
  action: string,
  message: string,
  setView: SetView,
  source: { response?: unknown; error?: unknown } = {},
): void {
  showAndReportUiError(api?.uiDiagnostics, {
    view: 'settings-virtual-gui',
    action,
    phase: 'rpc',
    message,
    response: source.response,
    error: source.error,
    display: (text) => showVirtualGuiError(setView, text),
  })
}

function failVirtualGuiError(action: string, setView: SetView, error: unknown): void {
  const message = api?.errText ? api.errText(error) : String((error as Error)?.message || error)
  failVirtualGui(action, message, setView, { error })
}

function virtualGuiRpc(payload: Obj): Promise<unknown> {
  const rpc = rpcOf()
  if (!rpc) {
    return Promise.resolve({
      ok: false,
      error: { code: 'rpc_unavailable', message: 'DSH 连接服务不可用' },
    })
  }
  return rpc('/dsh-blender', 'virtual-gui', payload)
}

export function permissionOf(value: unknown, fallback: Permission): Permission {
  if (!value || typeof value !== 'object') return fallback
  const record = asRecord(value)
  return {
    allowed: record.allowed === true,
    source: text(record.source) || fallback.source,
    updatedAt:
      record.updatedAt === undefined || record.updatedAt === null ? null : String(record.updatedAt),
  }
}

export function installOf(value: unknown): InstallState | null {
  if (!value || typeof value !== 'object') return null
  const record = asRecord(value)
  return {
    state: record.state === undefined || record.state === null ? undefined : String(record.state),
    label: text(record.label) || undefined,
    planId: text(record.planId) || undefined,
    detail: text(record.detail) || undefined,
    lines: Array.isArray(record.lines) ? record.lines : undefined,
  }
}

export function applyVirtualGuiStatus(setView: SetView, value: unknown): void {
  if (!value) return
  const record = asRecord(value)
  setView((prev) => ({
    loading: false,
    error: null,
    permission: permissionOf(record.permission, prev.permission),
    capability: record.capability || null,
    plans: Array.isArray(record.plans) ? record.plans : [],
    install: installOf(record.install),
  }))
}

export function showVirtualGuiError(setView: SetView, message: unknown): void {
  setView((prev) => ({ ...prev, loading: false, error: String(message || '') }))
}

export function useVirtualGuiConfigCore(): VirtualGuiCore {
  const viewState = react.useState<VirtualGuiView>({
    loading: true,
    error: null,
    permission: { allowed: false, source: 'config', updatedAt: null },
    capability: null,
    plans: [],
    install: null,
  })
  const [view, setView] = viewState
  const [prompt, setPrompt] = react.useState<ConfigPrompt | null>(null)
  const [busy, setBusy] = react.useState(false)
  const aliveRef = react.useRef(true)
  const pendingEnableRef = react.useRef(false)
  function writePermission(next: boolean): Promise<unknown> {
    const rpc = rpcOf()
    if (!rpc) return Promise.reject(new Error('DSH 连接服务不可用'))
    return rpc('/dsh-blender', 'permission', { op: 'set', allow: next === true }).then((res) => {
      const record = asRecord(res)
      if (!res || !record.ok || !record.value) {
        const error = asRecord(record.error)
        const failureError = new Error(
          text(error.message) || '无法更新 virtual-gui 权限',
        ) as Error & {
          code?: string
          details?: unknown
          response?: unknown
        }
        failureError.code = text(error.code)
        failureError.details = error.details
        failureError.response = res
        throw failureError
      }
      setView((prev) => ({ ...prev, permission: permissionOf(record.value, prev.permission) }))
      return record.value
    })
  }

  function loadStatus(): Promise<void> {
    setView((prev) => ({ ...prev, loading: true, error: null }))
    return virtualGuiRpc({ op: 'status' })
      .then((res) => {
        if (!aliveRef.current) return
        const record = asRecord(res)
        if (!res || !record.ok || !record.value) {
          failVirtualGui(
            'status',
            text(asRecord(record.error).message) || '无法读取 virtual-gui 状态',
            setView,
            { response: res },
          )
          return
        }
        applyVirtualGuiStatus(setView, record.value)
      })
      .catch((error: unknown) => {
        if (aliveRef.current) failVirtualGuiError('status', setView, error)
      })
  }

  react.useEffect(() => {
    aliveRef.current = true
    void loadStatus()
    return () => {
      aliveRef.current = false
    }
  }, [])
  return {
    view: view,
    setView: setView,
    prompt: prompt,
    setPrompt: setPrompt,
    busy: busy,
    setBusy: setBusy,
    aliveRef: aliveRef,
    pendingEnableRef: pendingEnableRef,
    writePermission: writePermission,
    loadStatus: loadStatus,
  }
}

export function syncVirtualGuiPermission(
  core: VirtualGuiCore,
  value: unknown,
  enableAfter: boolean,
): boolean | Promise<boolean> {
  const record = asRecord(value)
  const capability = record.capability || null
  const plans = Array.isArray(record.plans) ? record.plans : []
  const missing = missingVirtualGuiPlans(capability, plans)
  if (!capability || asRecord(capability).ready !== true || missing.length) {
    if (missing.length) {
      core.setPrompt({
        mode: 'missing',
        plans: missing,
        enableAfter: !!enableAfter,
        title: '依赖仍未就绪',
      })
    } else {
      failVirtualGui(
        'status',
        'virtual-gui 尚未就绪：' + virtualGuiCapabilityText(capability),
        core.setView,
      )
    }
    core.setBusy(false)
    return false
  }
  if (enableAfter) {
    core.pendingEnableRef.current = false
    return core
      .writePermission(true)
      .then(() => {
        core.setPrompt(null)
        core.setBusy(false)
        return true
      })
      .catch((error: unknown) => {
        failVirtualGuiError('permission-write', core.setView, error)
        core.setBusy(false)
        return false
      })
  }
  core.setPrompt(null)
  core.setBusy(false)
  return true
}

function finishVirtualGuiInstall(core: VirtualGuiCore, next: InstallState): void {
  if (!next || next.state === 'installing') return
  if (next.state === 'failed') {
    let failedPlan: unknown = null
    for (const plan of core.view.plans) {
      if (plan && asRecord(plan).id === next.planId) {
        failedPlan = plan
        break
      }
    }
    core.setBusy(false)
    core.setPrompt({
      mode: 'failed',
      plans: failedPlan ? [failedPlan] : [],
      title: '安装失败',
      detail: next.detail || '安装命令没有成功退出',
      enableAfter: core.pendingEnableRef.current,
    })
    return
  }
  core.setBusy(true)
  virtualGuiRpc({ op: 'status' })
    .then((res) => {
      if (!core.aliveRef.current) return
      const record = asRecord(res)
      if (!res || !record.ok || !record.value) {
        failVirtualGui(
          'install-status',
          text(asRecord(record.error).message) || '安装后无法重新检测依赖',
          core.setView,
          { response: res },
        )
        core.setBusy(false)
        return
      }
      applyVirtualGuiStatus(core.setView, record.value)
      return syncVirtualGuiPermission(core, record.value, core.pendingEnableRef.current)
    })
    .catch((error: unknown) => {
      if (core.aliveRef.current) failVirtualGuiError('install-status', core.setView, error)
      core.setBusy(false)
    })
}

export function requestVirtualGuiInstall(
  core: VirtualGuiCore,
  plan: unknown,
  enableAfter: boolean,
): void {
  if (!plan || !rpcOf() || core.busy) return
  const planRecord = asRecord(plan)
  core.pendingEnableRef.current = enableAfter === true
  core.setBusy(true)
  core.setPrompt(null)
  virtualGuiRpc({ op: 'install', planId: planRecord.id })
    .then((res) => {
      if (!core.aliveRef.current) return
      const record = asRecord(res)
      if (!res || !record.ok) {
        const error = asRecord(record.error)
        if (error.code === 'manual_install_required') {
          const details = asRecord(error.details)
          core.setPrompt({
            mode: 'manual',
            plans: [plan],
            title: '需要手动安装',
            detail: text(error.message),
            command: text(details.command || planRecord.command || ''),
            steps: details.steps || planRecord.steps || [],
            enableAfter: enableAfter === true,
          })
        } else {
          failVirtualGui('install', text(error.message) || '无法启动安装', core.setView, {
            response: res,
          })
        }
        core.setBusy(false)
        return
      }
      const install = installOf(asRecord(record.value).install)
      core.setView((prev) => ({ ...prev, install: install }))
      core.setBusy(false)
    })
    .catch((error: unknown) => {
      if (core.aliveRef.current) failVirtualGuiError('install', core.setView, error)
      core.setBusy(false)
    })
}

function applyPermissionProbe(core: VirtualGuiCore, value: unknown): void {
  applyVirtualGuiStatus(core.setView, value)
  const record = asRecord(value)
  const capability = record.capability || null
  const plans = Array.isArray(record.plans) ? record.plans : []
  const missing = missingVirtualGuiPlans(capability, plans)
  if (missing.length) {
    core.pendingEnableRef.current = true
    core.setPrompt({
      mode: 'missing',
      plans: missing,
      enableAfter: true,
      title: '缺少 virtual-gui 依赖',
    })
    core.setBusy(false)
    return
  }
  if (!capability || asRecord(capability).ready !== true) {
    failVirtualGui(
      'status',
      'virtual-gui 尚未就绪：' + virtualGuiCapabilityText(capability),
      core.setView,
    )
    core.setBusy(false)
    return
  }
  core.pendingEnableRef.current = false
  core
    .writePermission(true)
    .then(() => {
      core.setBusy(false)
    })
    .catch((error: unknown) => {
      failVirtualGuiError('permission-write', core.setView, error)
      core.setBusy(false)
    })
}

export function toggleVirtualGuiPermission(core: VirtualGuiCore, next: boolean): void {
  if (!rpcOf() || core.busy) return
  if (!next) {
    core.setBusy(true)
    core
      .writePermission(false)
      .then(() => {
        core.setPrompt(null)
        core.setBusy(false)
      })
      .catch((error: unknown) => {
        failVirtualGuiError('permission-write', core.setView, error)
        core.setBusy(false)
      })
    return
  }
  core.setBusy(true)
  virtualGuiRpc({ op: 'status' })
    .then((res) => {
      if (!core.aliveRef.current) return
      const record = asRecord(res)
      if (!res || !record.ok || !record.value) {
        failVirtualGui(
          'status',
          text(asRecord(record.error).message) || '无法检测依赖',
          core.setView,
          { response: res },
        )
        core.setBusy(false)
        return
      }
      applyPermissionProbe(core, record.value)
    })
    .catch((error: unknown) => {
      if (core.aliveRef.current) failVirtualGuiError('status', core.setView, error)
      core.setBusy(false)
    })
}

export function recheckVirtualGuiAfterManual(core: VirtualGuiCore): void {
  core.setBusy(true)
  virtualGuiRpc({ op: 'status' })
    .then((res) => {
      if (!core.aliveRef.current) return
      const record = asRecord(res)
      if (!res || !record.ok || !record.value) {
        failVirtualGui(
          'recheck',
          text(asRecord(record.error).message) || '无法重新检测依赖',
          core.setView,
          { response: res },
        )
        core.setBusy(false)
        return
      }
      applyVirtualGuiStatus(core.setView, record.value)
      return syncVirtualGuiPermission(core, record.value, core.pendingEnableRef.current)
    })
    .catch((error: unknown) => {
      if (core.aliveRef.current) failVirtualGuiError('recheck', core.setView, error)
      core.setBusy(false)
    })
}

export function useVirtualGuiInstallPolling(core: VirtualGuiCore, installState: unknown): void {
  react.useEffect(() => {
    if (installState !== 'installing') return
    let alive = true
    let pollFailed = false
    const pollError = (message: string, source: { response?: unknown; error?: unknown }): void => {
      if (!alive || pollFailed) return
      pollFailed = true
      showAndReportUiError(api?.uiDiagnostics, {
        view: 'settings-virtual-gui',
        action: 'install-status',
        phase: 'rpc',
        message,
        response: source.response,
        error: source.error,
        display: (text) => showVirtualGuiError(core.setView, text),
      })
    }
    const timer = window.setInterval(() => {
      virtualGuiRpc({ op: 'install-status' })
        .then((res) => {
          const record = asRecord(res)
          if (!alive || !res || !record.ok || !record.value) {
            pollError(text(asRecord(record.error).message) || '无法读取安装状态', { response: res })
            return
          }
          pollFailed = false
          if (!record.install) return
          const next = installOf(record.install)
          if (!next) return
          core.setView((prev) => ({ ...prev, install: next }))
          if (next.state === 'done' || next.state === 'failed') {
            window.clearInterval(timer)
            finishVirtualGuiInstall(core, next)
          }
        })
        .catch((error: unknown) => {
          pollError(
            api?.errText ? api.errText(error) : String((error as Error)?.message || error),
            { error },
          )
        })
    }, 1000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [installState])
}
