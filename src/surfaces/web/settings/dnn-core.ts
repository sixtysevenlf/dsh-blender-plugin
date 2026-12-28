/**
 * DNN config-card core: status polling, the busy-wrapped RPC flow and the
 * action handlers. Pure DNN helpers are imported from features/dnn/client.ts.
 */
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { asArray, asRecord } from '../../../contracts/dynamic.js'
import type { Obj, ReactLike } from '../context.js'
import type { DataApi } from '../data.js'
import { showAndReportUiError } from '../ui-diagnostics.js'
import {
  DNN_STATUS_POLL_MS,
  dnnApplyPayload,
  dnnCandidateInvalidReason,
  dnnErrorText,
  callDnnRuntimeRpc,
  dnnRpcPayload,
  dnnShouldApplyAfterDownload,
  type DnnCandidate,
} from '../../../features/dnn/client.js'

let react: ReactLike
let api: DataApi

export function bindDnnCore(React: ReactLike, data: DataApi): void {
  react = React
  api = data
}

export interface DnnView {
  loading: boolean
  error: string | null
  status: unknown
  busy: boolean
}

export interface DnnCore {
  view: DnnView
  setView: Dispatch<SetStateAction<DnnView>>
  aliveRef: RefObject<boolean>
  loadStatus(showLoading: boolean, options?: { poll?: boolean }): Promise<void>
}

function showDnnError(
  action: string,
  message: string,
  source: { response?: unknown; error?: unknown } = {},
  display?: (text: string) => void,
): void {
  showAndReportUiError(api?.uiDiagnostics, {
    view: 'settings-dnn',
    action,
    phase: 'rpc',
    message,
    response: source.response,
    error: source.error,
    display,
  })
}

function showDnnCaught(action: string, error: unknown, display?: (text: string) => void): void {
  const message = api?.errText ? api.errText(error) : String((error as Error)?.message || error)
  showDnnError(action, message, { error }, display)
}

export type DnnModalKind = 'download' | 'probe' | null

export interface DnnFeedbackState {
  kind: 'ok' | 'error' | 'warning'
  text: string
}

export function dnnRpc(payload: Obj): Promise<unknown> {
  const rpc = api.getPresenceRpc()
  if (!rpc) {
    return Promise.resolve({
      ok: false,
      error: { code: 'rpc_unavailable', message: 'DSH 连接服务不可用' },
    })
  }
  return rpc('/dsh-blender', 'dnn', payload)
}

function handleDnnLoadFailure(
  setView: Dispatch<SetStateAction<DnnView>>,
  pollRef: { current: { failed: boolean; text: string } },
  message: string,
  source: { response?: unknown; error?: unknown },
  poll: boolean,
): void {
  if (poll) {
    if (pollRef.current.failed) {
      setView((prev) => ({
        ...prev,
        loading: false,
        error: pollRef.current.text || message,
      }))
      return
    }
    pollRef.current.failed = true
    showDnnError('status', message, source, (text) => {
      pollRef.current.text = text
      setView((prev) => ({ ...prev, loading: false, error: text }))
    })
    return
  }
  showDnnError('status', message, source, (text) =>
    setView((prev) => ({ ...prev, loading: false, error: text })),
  )
}

export function useDnnConfigCore(): DnnCore {
  const [view, setView] = react.useState<DnnView>({
    loading: true,
    error: null,
    status: null,
    busy: false,
  })
  const aliveRef = react.useRef(true)
  const pollRef = react.useRef({ failed: false, text: '' })
  function loadStatus(showLoading: boolean, options?: { poll?: boolean }): Promise<void> {
    if (showLoading) {
      setView((prev) => ({ ...prev, loading: true, error: null }))
    }
    return dnnRpc(dnnRpcPayload('status'))
      .then((res) => {
        if (!aliveRef.current) return
        const record = asRecord(res)
        if (!res || !record.ok || !record.value) {
          handleDnnLoadFailure(
            setView,
            pollRef,
            dnnErrorText(res),
            { response: res },
            options?.poll === true,
          )
          return
        }
        pollRef.current.failed = false
        pollRef.current.text = ''
        setView((prev) => ({ ...prev, loading: false, error: null, status: record.value }))
      })
      .catch((error: unknown) => {
        if (!aliveRef.current) return
        handleDnnLoadFailure(
          setView,
          pollRef,
          api.errText(error),
          { error },
          options?.poll === true,
        )
      })
  }
  react.useEffect(() => {
    aliveRef.current = true
    void loadStatus(true)
    return () => {
      aliveRef.current = false
    }
  }, [])
  const phaseConfig = asRecord(asRecord(view.status).config)
  const phase = phaseConfig.phase ? String(phaseConfig.phase) : ''
  react.useEffect(() => {
    if (phase !== 'pending' && phase !== 'switching') return
    const timer = window.setInterval(() => {
      void loadStatus(false, { poll: true })
    }, DNN_STATUS_POLL_MS)
    return () => {
      window.clearInterval(timer)
    }
  }, [phase])
  return { view: view, setView: setView, aliveRef: aliveRef, loadStatus: loadStatus }
}

export function setDnnBusy(core: DnnCore, busy: boolean): void {
  core.setView((prev) => ({ ...prev, busy: busy }))
}

/** Uniform RPC flow: busy around the call, no update after unmount, structured failure. */
export function runDnnRequest(core: DnnCore, payload: Obj, done: (res: unknown) => void): void {
  if (!api.getPresenceRpc()) {
    done({ ok: false, error: { code: 'rpc_unavailable', message: 'DSH 连接服务不可用' } })
    return
  }
  setDnnBusy(core, true)
  dnnRpc(payload)
    .then((res) => {
      if (!core.aliveRef.current) return
      setDnnBusy(core, false)
      done(res)
    })
    .catch((error: unknown) => {
      if (!core.aliveRef.current) return
      setDnnBusy(core, false)
      done({ ok: false, error: { code: 'rpc_failed', message: api.errText(error) } })
    })
}

export interface DnnActions {
  core: DnnCore
  effective: DnnCandidate
  status: unknown
  setProbe(value: unknown): void
  setModal(value: DnnModalKind): void
  setForm(value: DnnCandidate | null): void
  setFeedback(value: DnnFeedbackState | null): void
  setDownloadError(value: string | null): void
}

export function runDnnAction(deps: DnnActions, payload: Obj): void {
  const reason =
    payload.op === 'apply' || payload.op === 'probe'
      ? dnnCandidateInvalidReason(payload.candidate)
      : null
  if (reason) {
    showDnnError(String(payload.op || 'validate'), reason, {}, (text) =>
      deps.setFeedback({ kind: 'error', text }),
    )
    return
  }
  runDnnRequest(deps.core, payload, (res) => {
    handleDnnResult(deps, payload, res)
  })
}

function handleDnnDownload(deps: DnnActions, res: unknown): void {
  const record = asRecord(res)
  const outcome = res && record.ok && record.value ? asRecord(record.value) : null
  if (!outcome || outcome.ok === false) {
    let message = outcome && outcome.message ? String(outcome.message) : dnnErrorText(res)
    if (outcome && outcome.code === 'dnn_pin_unavailable') {
      message =
        '预设校验值尚未采集，下载被拒绝（dnn_pin_unavailable）。' +
        (outcome.message ? ' ' + String(outcome.message) : '')
    }
    showDnnError('download', message, { response: res }, (text) => {
      deps.setDownloadError(text)
      deps.setFeedback({ kind: 'error', text })
    })
    void deps.core.loadStatus(false)
    return
  }
  let downloaded = 0
  for (const item of asArray(outcome.items)) {
    if (item && asRecord(item).state === 'downloaded') downloaded++
  }
  deps.setModal(null)
  deps.setDownloadError(null)
  void deps.core.loadStatus(false)
  // 仅关掉弹窗不改配置：开关刚打开时表单还没落盘，下载成功后补一次 apply。
  if (dnnShouldApplyAfterDownload(deps.effective, deps.status)) {
    runDnnAction(deps, dnnApplyPayload(deps.effective))
    return
  }
  deps.setFeedback({
    kind: 'ok',
    text:
      '下载完成：新下载 ' +
      downloaded +
      ' 个模型。无需重启 Gateway，下一次 vision_detect 自动使用新模型。',
  })
}

function handleDnnResult(deps: DnnActions, payload: Obj, res: unknown): void {
  const record = asRecord(res)
  if (payload.op === 'probe') {
    if (!res || !record.ok || !record.value) {
      const message = dnnErrorText(res)
      showDnnError('probe', message, { response: res }, (text) => deps.setProbe({ error: text }))
    } else deps.setProbe(record.value)
    deps.setModal('probe')
    return
  }
  if (payload.op === 'download') {
    handleDnnDownload(deps, res)
    return
  }
  if (!res || !record.ok || !record.value) {
    const message = dnnErrorText(res)
    showDnnError(String(payload.op || 'request'), message, { response: res }, (text) =>
      deps.setFeedback({ kind: 'error', text }),
    )
    return
  }
  const value = asRecord(record.value)
  if (payload.op === 'apply') {
    let message: string
    if (value.applied) {
      message = '已保存并生效（revision ' + String(value.revision) + '）。'
    } else if (value.savedForNextStart) {
      message =
        'Gateway 未运行：配置已保存，下次启动生效（revision ' + String(value.revision) + '）。'
    } else {
      message =
        '配置已保存（revision ' +
        String(value.revision) +
        '），当前 phase=' +
        String(value.phase || 'unknown') +
        '；等待在途请求结束后生效。'
    }
    deps.setFeedback({ kind: value.applied ? 'ok' : 'warning', text: message })
    // 保存后让表单重新跟随状态，避免继续显示已被 env 锁定或热切换改写的旧值。
    deps.setForm(null)
    void deps.core.loadStatus(false)
    // 3.4：保存并应用后自动跑一次 probe（候选配置一次性进程）。
    runDnnAction(deps, dnnRpcPayload('probe', { candidate: deps.effective }))
    return
  } else if (payload.op === 'cancel-pending') {
    deps.setFeedback({ kind: 'ok', text: '已取消等待：待应用配置已用当前生效配置覆盖。' })
    deps.setForm(null)
  } else if (payload.op === 'rollback') {
    deps.setFeedback({
      kind: 'ok',
      text: '已回滚上一版配置（revision ' + String(value.revision) + '）。',
    })
    deps.setForm(null)
  }
  void deps.core.loadStatus(false)
}

export interface DnnRuntimeView {
  loading: boolean
  error: string | null
  catalog: unknown
  status: unknown
}

export interface DnnRuntimeCore {
  view: DnnRuntimeView
  reload(): Promise<void>
}

/** Read-only owner RPC state for the managed runtime cards; never installs. */
export function useDnnRuntimeCore(): DnnRuntimeCore {
  const [view, setView] = react.useState<DnnRuntimeView>({
    loading: true,
    error: null,
    catalog: null,
    status: null,
  })
  const aliveRef = react.useRef(true)

  function reload(): Promise<void> {
    const rpc = api.getPresenceRpc()
    if (!rpc) {
      showDnnError('runtime-catalog', 'DSH 连接服务不可用', {}, (text) =>
        setView((prev) => ({ ...prev, loading: false, error: text })),
      )
      return Promise.resolve()
    }
    setView((prev) => ({ ...prev, loading: true, error: null }))
    return Promise.all([
      callDnnRuntimeRpc(rpc, 'vision.runtime.catalog'),
      callDnnRuntimeRpc(rpc, 'vision.runtime.status'),
    ])
      .then(([catalogRes, statusRes]) => {
        if (!aliveRef.current) return
        const catalogRecord = asRecord(catalogRes)
        const statusRecord = asRecord(statusRes)
        if (catalogRecord.ok === false || statusRecord.ok === false) {
          const isCatalog = catalogRecord.ok === false
          const message = isCatalog
            ? String(asRecord(catalogRecord.error).message || 'runtime catalog 读取失败')
            : String(asRecord(statusRecord.error).message || 'runtime status 读取失败')
          showDnnError(
            isCatalog ? 'runtime-catalog' : 'runtime-status',
            message,
            { response: isCatalog ? catalogRes : statusRes },
            (text) =>
              setView({
                loading: false,
                error: text,
                catalog: catalogRecord.ok === true ? catalogRecord.value : null,
                status: statusRecord.ok === true ? statusRecord.value : null,
              }),
          )
          return
        }
        setView({
          loading: false,
          error: null,
          catalog: asRecord(catalogRes).value,
          status: asRecord(statusRes).value,
        })
      })
      .catch((error: unknown) => {
        if (!aliveRef.current) return
        showDnnCaught('runtime-catalog', error, (text) =>
          setView((prev) => ({
            ...prev,
            loading: false,
            error: text,
          })),
        )
      })
  }

  react.useEffect(() => {
    aliveRef.current = true
    void reload()
    return () => {
      aliveRef.current = false
    }
  }, [])

  return { view, reload }
}
