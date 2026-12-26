/** DNN probe and model-download modals. */
import { asArray, asRecord } from '../../../contracts/dynamic.js'
import type { ReactLike } from '../context.js'
import {
  DNN_MODEL_IDS,
  dnnFormatBytes,
  dnnModelOptions,
  dnnProbeText,
} from '../../../features/dnn/client.js'
import { ConfigButton, ConfigModalShell } from './shell.js'

type Element = ReturnType<ReactLike['createElement']>

let react: ReactLike

export function bindDnnModals(React: ReactLike): void {
  react = React
}

export interface DnnProbeModalProps {
  result: unknown
  onClose(): void
}

export function DnnProbeModal(props: DnnProbeModalProps): Element {
  const result = asRecord(props.result)
  const checks = asArray(result.checks)
  const rows: Element[] = []
  for (let index = 0; index < checks.length; index++) {
    const check = asRecord(checks[index])
    const status = String(check.status || '')
    const color = status === 'pass' ? '#2da44e' : status === 'warn' ? '#9a6700' : '#d33'
    const label = status === 'pass' ? '通过' : status === 'warn' ? '警告' : '失败'
    rows.push(
      react.createElement(
        'div',
        {
          key: 'probe-' + String(check.id || index),
          style: {
            padding: '7px 0',
            borderTop: '1px solid var(--dsh-border, rgba(127,127,127,.14))',
            fontSize: 12,
          },
        },
        react.createElement(
          'div',
          { style: { display: 'flex', gap: 8, alignItems: 'baseline' } },
          react.createElement('span', { style: { color: color, fontWeight: 600 } }, label),
          react.createElement(
            'span',
            { style: { fontWeight: 500 } },
            String(check.label || check.id || ''),
          ),
          react.createElement(
            'span',
            { style: { color: 'var(--dsh-text-secondary, #888)' } },
            String(check.detail || ''),
          ),
        ),
        check.fix
          ? react.createElement(
              'div',
              { style: { marginTop: 2, color: '#9a6700' } },
              '修复：' + String(check.fix),
            )
          : null,
      ),
    )
  }
  return react.createElement(
    ConfigModalShell,
    null,
    react.createElement('div', { style: { fontWeight: 600, marginBottom: 8 } }, 'DNN 可用性检测'),
    react.createElement(
      'div',
      { style: { fontSize: 12, marginBottom: 6 } },
      dnnProbeText(props.result),
    ),
    result.error
      ? react.createElement('div', { style: { color: '#d33', fontSize: 12 } }, String(result.error))
      : null,
    rows,
    react.createElement(
      'div',
      { style: { display: 'flex', justifyContent: 'flex-end', marginTop: 12 } },
      react.createElement(ConfigButton, { onClick: props.onClose }, '关闭'),
    ),
  )
}

interface DnnDownloadRowProps {
  id: string
  label: string
  note: string
  pin: unknown
  checked: boolean
  disabled: boolean
  onToggle(id: string): void
}

function DnnDownloadRow(props: DnnDownloadRowProps): Element {
  const size = props.pin ? dnnFormatBytes(asRecord(props.pin).bytes) : ''
  const sizeText = size ? ' · ' + size : ' · 大小未采集'
  const installed = props.pin && asRecord(props.pin).installed === true ? '（已存在）' : ''
  return react.createElement(
    'label',
    {
      style: { display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0', fontSize: 12 },
    },
    react.createElement('input', {
      type: 'checkbox',
      checked: props.checked,
      disabled: props.disabled,
      onChange: () => {
        props.onToggle(props.id)
      },
    }),
    react.createElement('span', null, props.label + ' — ' + props.note + sizeText + installed),
  )
}

export interface DnnDownloadModalProps {
  selection: string[]
  busy: boolean
  error: string | null
  downloadable: unknown[]
  onToggle(id: string): void
  onCancel(): void
  onConfirm(): void
}

export function DnnDownloadModal(props: DnnDownloadModalProps): Element {
  const rows: Element[] = []
  const downloadable = asArray(props.downloadable)
  const options = dnnModelOptions()
  for (const id of DNN_MODEL_IDS) {
    let pin: unknown = null
    for (const candidate of downloadable) {
      if (candidate && asRecord(candidate).id === id) {
        pin = candidate
        break
      }
    }
    const option = options.find((entry) => entry.id === id)
    rows.push(
      react.createElement(DnnDownloadRow, {
        key: 'model-' + id,
        id: id,
        label: option ? option.label : id,
        note: option ? option.note : '',
        pin: pin,
        checked: props.selection.indexOf(id) >= 0,
        disabled: !!props.busy,
        onToggle: props.onToggle,
      }),
    )
  }
  return react.createElement(
    ConfigModalShell,
    null,
    react.createElement(
      'div',
      { style: { fontWeight: 600, marginBottom: 8 } },
      '下载 YOLOv5 预设模型',
    ),
    react.createElement(
      'div',
      { style: { fontSize: 12, lineHeight: 1.6, color: 'var(--dsh-text-secondary, #888)' } },
      '来源：ultralytics/yolov5 v7.0 GitHub Release；许可：GPL-3.0。下载写入模型目录，并补齐 coco80.txt 与 models.yml（已有同名条目不会被覆盖）。下载完成后无需重启 Gateway，下一次 vision_detect 自动使用。',
    ),
    react.createElement('div', { style: { marginTop: 8 } }, rows),
    props.error
      ? react.createElement(
          'div',
          { style: { color: '#d33', fontSize: 12, marginTop: 6 } },
          String(props.error),
        )
      : null,
    react.createElement(
      'div',
      { style: { fontSize: 11, color: 'var(--dsh-text-secondary, #888)', marginTop: 6 } },
      '取消只会关闭本弹窗：features.dnn 保持开启，警告和下载入口仍会保留。',
    ),
    react.createElement(
      'div',
      { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 } },
      react.createElement(
        ConfigButton,
        { disabled: !!props.busy, onClick: props.onCancel },
        '取消',
      ),
      react.createElement(
        ConfigButton,
        {
          primary: true,
          disabled: !!props.busy || !props.selection.length,
          onClick: props.onConfirm,
        },
        props.busy ? '下载中…' : '开始下载',
      ),
    ),
  )
}

function redactRuntimeDetailText(input: unknown): string {
  let text = String(input ?? '')
  text = text.replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]*@/gi, '$1[redacted]@')
  text = text.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]')
  text = text.replace(
    /(\b[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?|AUTH)[A-Z0-9_]*\s*=\s*)([^\s]+)/gi,
    '$1[redacted]',
  )
  return text
}

export interface DnnRuntimeJobDetailsProps {
  control: unknown
}

/** Redacted install/verify progress summary; never renders raw pip logs or tokens. */
export function DnnRuntimeJobDetails(props: DnnRuntimeJobDetailsProps): Element | null {
  const control = asRecord(props.control)
  const phase = String(control.phase || 'idle')
  if (phase === 'idle') return null
  const job = asRecord(control.job)
  const error = asRecord(control.error)
  const progress = asArray(job.progress)
  const rows: Element[] = []
  if (job.stage || job.status) {
    rows.push(
      react.createElement(
        'div',
        { key: 'job-row', style: { fontSize: 11 } },
        '托管任务：target=' +
          String(control.target || job.target || '') +
          ' · phase=' +
          phase +
          ' · status=' +
          String(job.status || '') +
          ' · stage=' +
          String(job.stage || '') +
          (job.jobId ? ' · jobId=' + String(job.jobId) : ''),
      ),
    )
  }
  if (Object.keys(error).length > 0) {
    rows.push(
      react.createElement(
        'div',
        { key: 'job-error', style: { fontSize: 11, color: '#d33' } },
        '错误：' +
          String(error.code || 'runtime_error') +
          (error.stage ? ' · stage=' + String(error.stage) : '') +
          (error.message ? ' · ' + redactRuntimeDetailText(error.message) : ''),
      ),
    )
  }
  for (let index = 0; index < progress.length; index++) {
    const item = asRecord(progress[index])
    rows.push(
      react.createElement(
        'div',
        { key: 'job-progress-' + String(index), style: { fontSize: 11 } },
        String(item.stage || '') + ': ' + redactRuntimeDetailText(item.message || ''),
      ),
    )
  }
  rows.push(
    react.createElement(
      'div',
      { key: 'job-note', style: { fontSize: 10, color: 'var(--dsh-text-secondary, #888)' } },
      '仅显示脱敏摘要；不包含完整 pip 日志、凭据或原始 options 值。',
    ),
  )
  return react.createElement(
    'div',
    { 'data-dnn-runtime-job-details': 'true', style: { marginTop: 6 } },
    ...rows,
  )
}
