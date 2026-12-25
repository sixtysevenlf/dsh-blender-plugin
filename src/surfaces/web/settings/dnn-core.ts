/**
 * DNN config-card core: status polling, the busy-wrapped RPC flow and the
 * action handlers. Pure DNN helpers are imported from features/dnn/client.ts.
 */
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { asArray, asRecord } from '../../../contracts/dynamic.js'
import type { Obj, ReactLike } from '../context.js'
import type { DataApi } from '../data.js'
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
  loadStatus(showLoading: boolean): Promise<void>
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

export function useDnnConfigCore(): DnnCore {
  const state = react.useState<DnnView>({
    loading: true,
    error: null,
    status: null,
    busy: false,
  })
  const [view, setView] = state
  const aliveRef = react.useRef(true)

  function loadStatus(showLoading: boolean): Promise<void> {
    if (showLoading) {
      setView((prev) => ({ ...prev, loading: true, error: null }))
    }
    return dnnRpc(dnnRpcPayload('status'))
      .then((res) => {
        if (!aliveRef.current) return
        const record = asRecord(res)
        if (!res || !record.ok || !record.value) {
          setView((prev) => ({ ...prev, loading: false, error: dnnErrorText(res) }))
          return
        }
        setView((prev) => ({ ...prev, loading: false, error: null, status: record.value }))
      })
      .catch((error: unknown) => {
        if (!aliveRef.current) return
        setView((prev) => ({ ...prev, loading: false, error: api.errText(error) }))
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
      void loadStatus(false)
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
    deps.setFeedback({ kind: 'error', text: reason })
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
    deps.setDownloadError(message)
    deps.setFeedback({ kind: 'error', text: message })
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
    if (!res || !record.ok || !record.value) deps.setProbe({ error: dnnErrorText(res) })
    else deps.setProbe(record.value)
    deps.setModal('probe')
    return
  }
  if (payload.op === 'download') {
    handleDnnDownload(deps, res)
    return
  }
  if (!res || !record.ok || !record.value) {
    deps.setFeedback({ kind: 'error', text: dnnErrorText(res) })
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
      setView((prev) => ({ ...prev, loading: false, error: 'DSH 连接服务不可用' }))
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
        const error =
          catalogRecord.ok === false
            ? String(asRecord(catalogRecord.error).message || 'runtime catalog 读取失败')
            : statusRecord.ok === false
              ? String(asRecord(statusRecord.error).message || 'runtime status 读取失败')
              : null
        setView({
          loading: false,
          error,
          catalog: catalogRecord.ok === true ? catalogRecord.value : null,
          status: statusRecord.ok === true ? statusRecord.value : null,
        })
      })
      .catch((error: unknown) => {
        if (!aliveRef.current) return
        setView((prev) => ({
          ...prev,
          loading: false,
          error: api.errText(error),
        }))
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
