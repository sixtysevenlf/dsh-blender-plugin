/** DNN field primitives and the status / feedback rows. */
import { asRecord } from '../../../contracts/dynamic.js'
import type { ReactLike } from '../context.js'
import type { DnnFeedbackState } from './dnn-core.js'

type Element = ReturnType<ReactLike['createElement']>

let react: ReactLike

export function bindDnnFields(React: ReactLike): void {
  react = React
}

export interface DnnStatusDetailsProps {
  status: unknown
}

export function DnnStatusDetails(props: DnnStatusDetailsProps): Element | null {
  const status = asRecord(props.status)
  const config = asRecord(status.config)
  const parts: string[] = []
  if (config.activeRevision !== null && config.activeRevision !== undefined)
    parts.push('active revision ' + String(config.activeRevision))
  if (config.pendingRevision !== null && config.pendingRevision !== undefined)
    parts.push('pending revision ' + String(config.pendingRevision))
  let previous = config.previousRevision
  const previousConfig = asRecord(config.previous)
  if ((previous === null || previous === undefined) && config.previous && previousConfig.revision)
    previous = previousConfig.revision
  if (previous !== null && previous !== undefined) parts.push('上一版 revision ' + String(previous))
  const waitingFor = asRecord(config.waitingFor)
  if (config.waitingFor && waitingFor.op) parts.push('等待 ' + String(waitingFor.op))
  const gateway = asRecord(status.gateway)
  if (status.gateway && gateway.reachable === false) parts.push('Gateway 未运行')
  const models = asRecord(status.models)
  if (status.models && models.modelsDir)
    parts.push(
      '模型目录 ' + String(models.modelsDir) + '（onnx ' + Number(models.onnxCount || 0) + '）',
    )
  const runtimeRaw = Object.keys(asRecord(asRecord(status.dnn).runtime)).length
    ? asRecord(asRecord(status.dnn).runtime)
    : asRecord(status.runtime)
  if (Object.keys(runtimeRaw).length > 0) {
    if (runtimeRaw.source) parts.push('执行来源 ' + String(runtimeRaw.source))
    if (runtimeRaw.backend || runtimeRaw.engine)
      parts.push(
        '执行路径 ' +
          String(runtimeRaw.backend || '?') +
          '/' +
          String(runtimeRaw.engine || '?') +
          (runtimeRaw.target ? ' · target ' + String(runtimeRaw.target) : ''),
      )
    if ('provider' in runtimeRaw)
      parts.push(
        'provider ' + (runtimeRaw.provider === null ? 'null' : String(runtimeRaw.provider)),
      )
    const runtimeDevice = asRecord(runtimeRaw.device)
    if (Object.keys(runtimeDevice).length > 0)
      parts.push(
        'device.used ' +
          (runtimeDevice.used === null || runtimeDevice.used === undefined
            ? '未执行'
            : String(runtimeDevice.used)),
      )
    if (runtimeRaw.verified === true) parts.push('验证 已验证')
    else parts.push('验证 未验证（' + String(runtimeRaw.evidenceStage || 'configured') + '）')
  }
  if (!parts.length) return null
  return react.createElement(
    'div',
    {
      style: {
        marginTop: 4,
        fontSize: 11,
        lineHeight: 1.6,
        color: 'var(--dsh-text-secondary, #888)',
        wordBreak: 'break-all',
      },
    },
    parts.join(' · '),
  )
}

export interface DnnFeedbackProps {
  feedback: DnnFeedbackState | null
}

export function DnnFeedback(props: DnnFeedbackProps): Element | null {
  const feedback = props.feedback
  if (!feedback) return null
  const kind = feedback.kind
  const color = kind === 'error' ? '#d33' : kind === 'ok' ? '#2da44e' : '#9a6700'
  const bg =
    kind === 'error'
      ? 'rgba(221,51,51,.1)'
      : kind === 'ok'
        ? 'rgba(45,164,78,.1)'
        : 'rgba(210,153,34,.12)'
  return react.createElement(
    'div',
    {
      style: {
        margin: '8px 0',
        padding: '8px 10px',
        borderRadius: 6,
        fontSize: 12,
        lineHeight: 1.5,
        color: color,
        background: bg,
      },
    },
    String(feedback.text || ''),
  )
}

export interface DnnFieldProps {
  label: string
  hint?: string
  value: string
  disabled?: boolean
  placeholder?: string
  onChange(value: string): void
}

export function DnnField(props: DnnFieldProps): Element {
  return react.createElement(
    'label',
    { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12 } },
    react.createElement('span', { style: { fontWeight: 500 } }, props.label),
    react.createElement('input', {
      type: 'text',
      value: props.value,
      disabled: !!props.disabled,
      placeholder: props.placeholder || '',
      onChange: (e: unknown) => {
        props.onChange(String(asRecord(asRecord(e).target).value || ''))
      },
      style: {
        padding: '5px 8px',
        borderRadius: 6,
        border: '1px solid var(--dsh-border, rgba(127,127,127,.3))',
        background: 'transparent',
        color: 'inherit',
        fontSize: 12,
      },
    }),
    props.hint
      ? react.createElement(
          'span',
          { style: { fontSize: 11, color: 'var(--dsh-text-secondary, #888)' } },
          props.hint,
        )
      : null,
  )
}

export interface DnnSelectOption {
  value: string
  label?: string
}

export interface DnnSelectProps {
  label: string
  hint?: string
  value: string
  disabled?: boolean
  options: DnnSelectOption[]
  onChange(value: string): void
}

export function DnnSelect(props: DnnSelectProps): Element {
  const options: Element[] = []
  for (const option of props.options) {
    options.push(
      react.createElement(
        'option',
        { key: String(option.value), value: option.value },
        String(option.label || option.value),
      ),
    )
  }
  return react.createElement(
    'label',
    { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12 } },
    react.createElement('span', { style: { fontWeight: 500 } }, props.label),
    react.createElement(
      'select',
      {
        value: props.value,
        disabled: !!props.disabled,
        onChange: (e: unknown) => {
          props.onChange(String(asRecord(asRecord(e).target).value || ''))
        },
        style: {
          padding: '5px 8px',
          borderRadius: 6,
          border: '1px solid var(--dsh-border, rgba(127,127,127,.3))',
          background: 'transparent',
          color: 'inherit',
          fontSize: 12,
        },
      },
      options,
    ),
    props.hint
      ? react.createElement(
          'span',
          { style: { fontSize: 11, color: 'var(--dsh-text-secondary, #888)' } },
          props.hint,
        )
      : null,
  )
}
