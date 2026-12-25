/**
 * DNN config-card pure helpers, extracted from the old browser bundle.
 *
 * No DOM, no React and no Node API here: the client bundle keeps its copy until
 * the web migration (3.2) consumes this module, but the offline tests import
 * this source of truth directly instead of evaluating the bundle in a vm.
 */

export const DNN_DOCS_URL =
  'https://github.com/sixtysevenlf/dsh-blender-plugin/blob/main/docs/vision-custom-backend.md'
/** Must name GPL-3.0, CPU default, unstable results and self-provided GPU. */
export const DNN_EXPERIMENTAL_TEXT =
  '实验性功能：YOLOv5 预训练模型（GPL-3.0），默认仅 CPU 推理；检测结果可能不稳定，GPU 需要自备 ONNX Runtime 环境。插件不自动安装依赖，也不在运行时联网。'
/** Same order as src/features/dnn/pins.ts. */
export const DNN_MODEL_IDS = ['yolov5n', 'yolov5s', 'yolov5m', 'yolov5l', 'yolov5x'] as const
const DNN_MODEL_LABELS: Record<string, string> = {
  yolov5n: 'yolov5n（nano，最小，默认）',
  yolov5s: 'yolov5s（small）',
  yolov5m: 'yolov5m（medium）',
  yolov5l: 'yolov5l（large）',
  yolov5x: 'yolov5x（xlarge，最大）',
}
const DNN_MODEL_NOTES: Record<string, string> = {
  yolov5n: '最快、精度最低，适合 CPU 冒烟',
  yolov5s: 'CPU 上较慢，精度更高',
  yolov5m: '建议 GPU / 自备 onnxruntime',
  yolov5l: '建议 GPU / 自备 onnxruntime',
  yolov5x: '建议 GPU / 自备 onnxruntime',
}
/** Poll interval while pending / switching. */
export const DNN_STATUS_POLL_MS = 1500

/** Owner-only managed runtime RPC channel/endpoint and fixed methods. */
export const RUNTIME_RPC_CHANNEL = '/dsh-blender-runtime'
export const RUNTIME_RPC_ENDPOINT = 'runtime'
export const RUNTIME_RPC_METHODS = [
  'vision.runtime.catalog',
  'vision.runtime.status',
  'vision.runtime.plan',
  'vision.runtime.install',
  'vision.runtime.cancel',
  'vision.runtime.retry',
  'vision.runtime.remove',
] as const
export type RuntimeRpcMethod = (typeof RUNTIME_RPC_METHODS)[number]

export function dnnRuntimeRpcPayload(method: string, extra?: Obj): Obj {
  const out: Obj = { method }
  if (extra) {
    for (const key of Object.keys(extra)) {
      if (key === 'method') continue
      if (extra[key] !== undefined) out[key] = extra[key]
    }
  }
  return out
}

export type PresenceRpcCall = (
  channel: string,
  endpoint: string,
  payload: unknown,
) => Promise<unknown> | unknown

export function callDnnRuntimeRpc(
  rpc: PresenceRpcCall,
  method: string,
  extra?: Obj,
): Promise<unknown> {
  try {
    return Promise.resolve(
      rpc(RUNTIME_RPC_CHANNEL, RUNTIME_RPC_ENDPOINT, dnnRuntimeRpcPayload(method, extra)),
    )
  } catch (error) {
    return Promise.reject(error)
  }
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

export interface DnnCandidate {
  features: { dnn: boolean }
  vision: {
    python: string
    venv: string
    model: string
    dnn: { backend: string; device: string; runtime?: string; executionProfile?: unknown }
  }
}

export interface DnnModelOption {
  id: string
  label: string
  note: string
}

export function dnnModelOptions(): DnnModelOption[] {
  return DNN_MODEL_IDS.map((id) => ({
    id,
    label: DNN_MODEL_LABELS[id] || id,
    note: DNN_MODEL_NOTES[id] || '',
  }))
}

export function dnnDefaultSelection(): string[] {
  return ['yolov5n']
}

export function dnnRpcPayload(op: string, extra?: Obj): Obj {
  const out: Obj = { op }
  if (extra) for (const key of Object.keys(extra)) out[key] = extra[key]
  return out
}

/** /doctor active/previous are {revision,values}; older payloads may be flat. */
function dnnUnwrapValues(raw: unknown): Obj | null {
  if (!isObj(raw)) return null
  return isObj(raw.values) ? raw.values : raw
}

export function dnnCandidateFromStatus(status: unknown): DnnCandidate {
  const s = isObj(status) ? status : {}
  const config = isObj(s.config) ? s.config : {}
  let flat = dnnUnwrapValues(config.active)
  if (!flat) {
    const saved = isObj(s.saved) ? s.saved : {}
    if (isObj(saved.vision)) {
      const vision = saved.vision
      const savedDnn = isObj(vision.dnn) ? vision.dnn : {}
      flat = {
        dnn: !!(isObj(saved.features) && saved.features.dnn === true),
        python: vision.python,
        venv: vision.venv,
        model: vision.model,
        backend: savedDnn.backend,
        device: savedDnn.device,
        runtime: savedDnn.runtime,
        executionProfile: savedDnn.executionProfile,
      }
    }
  }
  flat = flat || {}
  const backend = flat.backend === 'onnxruntime' ? 'onnxruntime' : 'opencv'
  let device = flat.device === 'auto' || flat.device === 'gpu' ? flat.device : 'cpu'
  if (backend === 'opencv') device = 'cpu'
  const model = typeof flat.model === 'string' && flat.model.trim() !== '' ? flat.model : 'yolov5n'
  const features = isObj(s.features) ? s.features : {}
  const effectiveEnabled = typeof features.dnn === 'boolean' ? features.dnn : null
  const enabled = effectiveEnabled !== null ? effectiveEnabled : flat.dnn === true
  const dnn: { backend: string; device: string; runtime?: string; executionProfile?: unknown } = {
    backend,
    device,
  }
  if (flat.runtime === 'cpu' || flat.runtime === 'cuda' || flat.runtime === 'directml') {
    dnn.runtime = flat.runtime
  }
  if (isObj(flat.executionProfile)) dnn.executionProfile = flat.executionProfile
  return {
    features: { dnn: enabled },
    vision: {
      python: typeof flat.python === 'string' ? flat.python : '',
      venv: typeof flat.venv === 'string' ? flat.venv : '',
      model,
      dnn,
    },
  }
}

/** Form identity: decides whether a download should immediately apply the form. */
function dnnCandidateSignature(candidate: unknown): string {
  const c = isObj(candidate) ? candidate : {}
  const vision = isObj(c.vision) ? c.vision : {}
  const dnn = isObj(vision.dnn) ? vision.dnn : {}
  return JSON.stringify([
    !!(isObj(c.features) && c.features.dnn),
    String(vision.python || ''),
    String(vision.venv || ''),
    String(vision.model || ''),
    String(dnn.backend || 'opencv'),
    String(dnn.device || 'cpu'),
    String(dnn.runtime || ''),
    JSON.stringify(dnn.executionProfile ?? null),
  ])
}

/**
 * The download dialog only says the switch will be enabled; it is not saved.
 * After a download, apply when the form still differs from the active config.
 */
export function dnnShouldApplyAfterDownload(form: unknown, status: unknown): boolean {
  if (!form || dnnCandidateInvalidReason(form)) return false
  return dnnCandidateSignature(form) !== dnnCandidateSignature(dnnCandidateFromStatus(status))
}

/** Pre-submit validation: null means valid, otherwise the user-facing reason. */
export function dnnCandidateInvalidReason(candidate: unknown): string | null {
  if (!isObj(candidate) || !isObj(candidate.vision)) return 'DNN 配置缺失'
  const vision = candidate.vision
  const dnn = isObj(vision.dnn) ? vision.dnn : {}
  const backend = dnn.backend === undefined || dnn.backend === null ? 'opencv' : dnn.backend
  const device = dnn.device === undefined || dnn.device === null ? 'cpu' : dnn.device
  if (backend !== 'opencv' && backend !== 'onnxruntime')
    return 'backend 只能是 opencv 或 onnxruntime'
  if (device !== 'cpu' && device !== 'auto' && device !== 'gpu')
    return 'device 只能是 cpu / auto / gpu'
  if (backend === 'opencv' && device !== 'cpu')
    return 'backend=opencv 只支持 device=cpu；GPU 需要自备 vision.venv + backend=onnxruntime'
  if (
    dnn.runtime !== undefined &&
    dnn.runtime !== '' &&
    dnn.runtime !== 'cpu' &&
    dnn.runtime !== 'cuda' &&
    dnn.runtime !== 'directml'
  )
    return 'runtime 只能是空 / cpu / cuda / directml'
  if (
    dnn.executionProfile !== undefined &&
    dnn.executionProfile !== null &&
    !isObj(dnn.executionProfile)
  )
    return 'executionProfile 必须是 JSON 对象或 null'
  const model = String(vision.model || '')
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(model))
    return '模型 id 非法（只能是字母/数字/._-，不允许路径或 URL）'
  return null
}

export function dnnApplyPayload(candidate: unknown): Obj {
  return { op: 'apply', candidate }
}

/** Merge one edit into the form (patch fields are flat). */
export function dnnFormUpdate(form: unknown, patch: unknown): DnnCandidate {
  const base = isObj(form) ? form : dnnCandidateFromStatus(null)
  const p = isObj(patch) ? patch : {}
  const vision = isObj(base.vision) ? base.vision : {}
  const baseDnn = isObj(vision.dnn) ? vision.dnn : { backend: 'opencv', device: 'cpu' }
  const nextDnn: { backend: string; device: string; runtime?: string; executionProfile?: unknown } =
    {
      backend: String(p.backend !== undefined ? p.backend : baseDnn.backend),
      device: String(p.device !== undefined ? p.device : baseDnn.device),
    }
  const runtimeValue = p.runtime !== undefined ? p.runtime : baseDnn.runtime
  if (
    runtimeValue === '' ||
    runtimeValue === 'cpu' ||
    runtimeValue === 'cuda' ||
    runtimeValue === 'directml'
  ) {
    nextDnn.runtime = runtimeValue
  }
  if (p.executionProfile !== undefined) {
    if (p.executionProfile !== null) nextDnn.executionProfile = p.executionProfile
  } else if (baseDnn.executionProfile !== undefined && baseDnn.executionProfile !== null) {
    nextDnn.executionProfile = baseDnn.executionProfile
  }
  if (nextDnn.backend === 'opencv') nextDnn.device = 'cpu'
  const features = isObj(base.features) ? base.features : {}
  const enabled = p.dnn !== undefined ? p.dnn === true : features.dnn === true
  return {
    features: { dnn: enabled },
    vision: {
      python: p.python !== undefined ? String(p.python) : String(vision.python || ''),
      venv: p.venv !== undefined ? String(p.venv) : String(vision.venv || ''),
      model: p.model !== undefined ? String(p.model) : String(vision.model || 'yolov5n'),
      dnn: nextDnn as { backend: string; device: string },
    },
  }
}

/** env lock freezes only features.dnn; DIY fields stay editable. */
export function dnnControlState(
  status: unknown,
  busy: unknown,
  connected: unknown,
): { switchDisabled: boolean; fieldDisabled: boolean } {
  const s = isObj(status) ? status : {}
  return {
    switchDisabled: !!s.envLocked || !!busy || !connected,
    fieldDisabled: !!busy,
  }
}

export function dnnStatusText(status: unknown): string {
  if (!status) return '正在读取 DNN 状态…'
  const s = isObj(status) ? status : {}
  const config = isObj(s.config) ? s.config : {}
  const activeRevision = config.activeRevision
  const pendingRevision = config.pendingRevision
  if (s.envLocked) return 'features.dnn 已由 DSH_BLENDER_DNN 环境变量锁定；配置卡不能改写该开关。'
  if (config.phase === 'failed') {
    const err = isObj(config.lastSwitchError) ? config.lastSwitchError : {}
    let tail =
      '上次切换失败：' +
      String(err.code || 'dnn_config_switch_failed') +
      (err.message ? '（' + String(err.message) + '）' : '')
    if (pendingRevision !== null && pendingRevision !== undefined)
      tail += '；pending revision ' + String(pendingRevision) + ' 仍保留，可回滚上一版。'
    return tail
  }
  if (config.phase === 'switching') {
    const waitingFor = isObj(config.waitingFor) ? config.waitingFor : {}
    const waiting = waitingFor.op ? '（' + String(waitingFor.op) + '）' : ''
    return (
      '切换中：active revision ' +
      String(activeRevision) +
      ' → pending revision ' +
      String(pendingRevision) +
      '，等待在途请求结束' +
      waiting +
      '…'
    )
  }
  if (config.phase === 'pending')
    return (
      '待应用：active revision ' +
      String(activeRevision) +
      ' → pending revision ' +
      String(pendingRevision) +
      '；Gateway 下一次 /doctor 或 vision_* 请求时切换。'
    )
  if (activeRevision !== null && activeRevision !== undefined)
    return (
      '已生效：revision ' +
      String(activeRevision) +
      (pendingRevision !== null && pendingRevision !== undefined
        ? '（pending ' + String(pendingRevision) + '）'
        : '') +
      '。'
    )
  return '尚未保存 DNN 运行时配置。'
}

export function dnnDownloadPromptVisible(status: unknown): boolean {
  const s = isObj(status) ? status : {}
  const features = isObj(s.features) ? s.features : {}
  if (features.dnn !== true) return false
  const models = isObj(s.models) ? s.models : {}
  return Number(models.onnxCount) === 0
}

export function dnnProbeSummary(result: unknown): {
  pass: number
  warn: number
  fail: number
  ok: boolean
} {
  const r = isObj(result) ? result : {}
  const summary = isObj(r.summary) ? r.summary : {}
  return {
    pass: Number(summary.pass) || 0,
    warn: Number(summary.warn) || 0,
    fail: Number(summary.fail) || 0,
    ok: r.ok === true,
  }
}

export function dnnProbeText(result: unknown): string {
  if (!result) return '尚未检测'
  const r = isObj(result) ? result : {}
  if (r.error) return '检测失败：' + String(r.error)
  const summary = dnnProbeSummary(result)
  if (summary.fail > 0)
    return (
      '不可用：' +
      summary.fail +
      ' 项失败' +
      (summary.warn > 0 ? '，' + summary.warn + ' 项警告' : '')
    )
  if (summary.warn > 0) return '可用，但有 ' + summary.warn + ' 项警告'
  return '可用（全部通过）'
}

export function dnnProbeChecksText(result: unknown): string {
  const r = isObj(result) ? result : {}
  const checks = Array.isArray(r.checks) ? r.checks : []
  const lines: string[] = []
  for (const raw of checks) {
    const check = isObj(raw) ? raw : {}
    const status = String(check.status || '')
    const label = status === 'pass' ? '通过' : status === 'warn' ? '警告' : '失败'
    lines.push(
      '[' +
        label +
        '] ' +
        String(check.label || check.id || '') +
        '：' +
        String(check.detail || '') +
        (check.fix ? '（修复：' + String(check.fix) + '）' : ''),
    )
  }
  return lines.join('\n')
}

export function dnnCanRollback(status: unknown): boolean {
  const s = isObj(status) ? status : {}
  const config = isObj(s.config) ? s.config : {}
  let revision = config.previousRevision
  if (revision === null || revision === undefined) {
    const previous = isObj(config.previous) ? config.previous : null
    revision = previous ? previous.revision : null
  }
  return Number.isSafeInteger(Number(revision)) && Number(revision) > 0
}

export function dnnCanCancelPending(status: unknown): boolean {
  const s = isObj(status) ? status : {}
  const config = isObj(s.config) ? s.config : {}
  return config.pendingRevision !== null && config.pendingRevision !== undefined
}

export function dnnFormatBytes(bytes: unknown): string {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return ''
  if (value >= 1024 * 1024 * 1024) return (value / (1024 * 1024 * 1024)).toFixed(1) + ' GiB'
  if (value >= 1024 * 1024) return (value / (1024 * 1024)).toFixed(1) + ' MiB'
  if (value >= 1024) return (value / 1024).toFixed(0) + ' KiB'
  return value + ' B'
}

export function dnnDownloadSelectionText(selection: unknown): string {
  const list = Array.isArray(selection) ? selection : []
  if (list.length === 0) return '请至少选择一个模型'
  return '已选 ' + list.length + ' 个模型：' + list.join('、')
}

export function dnnErrorText(res: unknown): string {
  const r = isObj(res) ? res : {}
  const error = isObj(r.error) ? r.error : {}
  let text = error.message
    ? String(error.message)
    : error.code
      ? String(error.code)
      : 'DNN 请求失败'
  const details = isObj(error.details) ? error.details : null
  if (details) {
    if (details.savedForNextStart === true) text += '（配置已保存，下次启动生效）'
    else if (details.applied === false && details.revision !== undefined)
      text += '（revision ' + String(details.revision) + ' 尚未生效）'
  }
  return text
}
