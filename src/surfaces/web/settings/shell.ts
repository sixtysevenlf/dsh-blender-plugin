/** Settings shell primitives: buttons, notices, the summary line and the modal frame. */
import type { ReactNode } from 'react'
import type { ReactLike } from '../context.js'

type Element = ReturnType<ReactLike['createElement']>

let react: ReactLike

export function bindShell(React: ReactLike): void {
  react = React
}

export interface ButtonProps {
  primary?: boolean
  disabled?: boolean
  onClick?: () => void
  children?: ReactNode
}

export function ConfigButton(props: ButtonProps): Element {
  return react.createElement(
    'button',
    {
      type: 'button',
      disabled: !!props.disabled,
      onClick: props.onClick,
      style: {
        padding: '4px 10px',
        borderRadius: 6,
        border: '1px solid var(--dsh-border, rgba(127,127,127,.3))',
        background: props.primary ? 'var(--dsh-accent, #4C8DFF)' : 'transparent',
        color: props.primary ? '#fff' : 'var(--dsh-text, inherit)',
        cursor: props.disabled ? 'default' : 'pointer',
        opacity: props.disabled ? 0.55 : 1,
        fontSize: 12,
      },
    },
    props.children,
  )
}

export interface NoticeProps {
  kind?: string
  children?: ReactNode
}

export function ConfigNotice(props: NoticeProps): Element {
  const warning = props.kind === 'warning'
  return react.createElement(
    'div',
    {
      style: {
        padding: '8px 10px',
        margin: '8px 0',
        borderRadius: 6,
        fontSize: 12,
        lineHeight: 1.5,
        color: warning ? '#9a6700' : 'var(--dsh-text-secondary, #888)',
        background: warning ? 'rgba(210,153,34,.12)' : 'rgba(127,127,127,.08)',
        border: warning ? '1px solid rgba(210,153,34,.35)' : '1px solid rgba(127,127,127,.18)',
      },
    },
    props.children,
  )
}

export function BlenderPluginConfigSummary(): Element {
  return react.createElement(
    'div',
    { style: { fontSize: 12, color: 'var(--dsh-text-secondary, #888)' } },
    '管理 virtual-gui 的运行依赖与 agent 启动许可，配置实验性 DNN 视觉检测。',
  )
}

export interface ModalShellProps {
  children?: ReactNode
}

export function ConfigModalShell(props: ModalShellProps): Element {
  return react.createElement(
    'div',
    {
      style: {
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        background: 'rgba(0,0,0,.42)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      },
    },
    react.createElement(
      'div',
      {
        style: {
          width: 'min(520px, 100%)',
          maxHeight: '80vh',
          overflow: 'auto',
          padding: 18,
          borderRadius: 10,
          background: 'var(--dsh-bg, #1f1f23)',
          color: 'var(--dsh-text, inherit)',
          boxShadow: '0 12px 40px rgba(0,0,0,.35)',
          fontSize: 13,
        },
      },
      props.children,
    ),
  )
}
