/** virtual-gui config card body: header, permission switch, capability and prerequisites. */
import type { ReactNode } from 'react'
import { asArray, asRecord, text } from '../../../contracts/dynamic.js'
import type { ReactLike } from '../context.js'
import type { DataApi } from '../data.js'
import { virtualGuiCapabilityText } from '../presence.js'
import { ConfigButton, ConfigNotice } from './shell.js'
import type { Permission, VirtualGuiCore } from './config.js'
import { DnnConfigSection } from './dnn.js'
import { PortConfigSection } from './port.js'

type Element = ReturnType<ReactLike['createElement']>

let react: ReactLike
let api: DataApi

export function bindConfigBody(React: ReactLike, data: DataApi): void {
  react = React
  api = data
}

export interface ConfigInstallStateValue {
  installState: string | null | undefined
}

export function ConfigHeader(): Element {
  return react.createElement(
    'div',
    { style: { marginBottom: 8 } },
    react.createElement('div', { style: { fontSize: 15, fontWeight: 600 } }, 'Blender virtual-gui'),
    react.createElement(
      'div',
      { style: { marginTop: 2, fontSize: 12, color: 'var(--dsh-text-secondary, #888)' } },
      '启用时检测运行依赖；缺依赖先询问是否安装，安装期间保持显示进度。',
    ),
  )
}

export interface ConfigSwitchProps extends ConfigInstallStateValue {
  permission: Permission
  busy: boolean
  onToggle(next: boolean): void
}

export function ConfigSwitch(props: ConfigSwitchProps): Element {
  const dev = props.busy || props.installState === 'installing'
  return react.createElement(
    'div',
    null,
    react.createElement(
      'label',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '10px 0',
          fontSize: 13,
          cursor: dev ? 'default' : 'pointer',
        },
      },
      react.createElement('input', {
        type: 'checkbox',
        checked: props.permission.allowed === true,
        disabled: !api.getPresenceRpc() || dev,
        onChange: (e: unknown) => {
          props.onToggle(!!asRecord(asRecord(e).target).checked)
        },
      }),
      react.createElement('span', null, '允许 agent 启动 virtual-gui（本机虚拟 Blender 窗口）'),
    ),
    react.createElement(
      'div',
      {
        style: {
          marginLeft: 24,
          marginBottom: 10,
          fontSize: 11,
          color: 'var(--dsh-text-secondary, #888)',
        },
      },
      props.permission.allowed
        ? '当前已允许；开关只影响当前 DSH 进程，插件重载后回到 allowVirtualGui 配置值。'
        : '当前不允许；打开时先检测依赖，缺依赖会弹窗询问，拒绝安装则保持关闭。',
    ),
  )
}

export interface ConfigMissingBannerProps {
  missing: unknown[]
  onInstall(plan: unknown, enableAfter: boolean): void
  onDisable(): void
}

export function ConfigMissingBanner(props: ConfigMissingBannerProps): Element {
  let installable: unknown = null
  for (const plan of props.missing) {
    const record = asRecord(plan)
    if (record.supported === true && record.oneClick) {
      installable = plan
      break
    }
  }
  return react.createElement(
    ConfigNotice,
    { kind: 'warning' },
    react.createElement(
      'div',
      null,
      'virtual-gui 正开着，但依赖已缺失：' +
        props.missing
          .map((plan) => {
            const record = asRecord(plan)
            return text(record.label || record.id)
          })
          .join('、') +
        '。',
    ),
    react.createElement(
      'div',
      { style: { display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' } },
      installable
        ? react.createElement(
            ConfigButton,
            {
              primary: true,
              onClick: () => {
                props.onInstall(installable, false)
              },
            },
            '安装缺失依赖',
          )
        : null,
      react.createElement(ConfigButton, { onClick: props.onDisable }, '关闭 virtual-gui'),
    ),
  )
}

export interface ConfigCapabilityStatusProps {
  capability: unknown
}

export function ConfigCapabilityStatus(props: ConfigCapabilityStatusProps): Element | null {
  const capability = props.capability
  if (!capability) return null
  const record = asRecord(capability)
  if (!record.enabled || record.provider_implemented === false) {
    return react.createElement(
      ConfigNotice,
      { kind: 'warning' },
      virtualGuiCapabilityText(capability),
      record.fix ? react.createElement('div', null, '修复：' + text(record.fix)) : null,
    )
  }
  if (record.ready) {
    return react.createElement(
      'div',
      { style: { fontSize: 12, color: '#2da44e', margin: '8px 0' } },
      '运行依赖已就绪。',
    )
  }
  return react.createElement(
    ConfigNotice,
    { kind: 'warning' },
    virtualGuiCapabilityText(capability),
  )
}

export interface ConfigPrerequisiteRowProps {
  prereq: unknown
  plan: unknown
  onInstall(plan: unknown, enableAfter: boolean): void
}

export function ConfigPrerequisiteRow(props: ConfigPrerequisiteRowProps): Element {
  const prereq = asRecord(props.prereq)
  const plan = props.plan ? asRecord(props.plan) : null
  const ok = prereq.ok === true || (plan !== null && plan.ok === true)
  const optional = prereq.optional === true
  return react.createElement(
    'div',
    {
      style: {
        display: 'flex',
        alignItems: 'flex-start',
        gap: 8,
        padding: '7px 0',
        borderTop: '1px solid var(--dsh-border, rgba(127,127,127,.12))',
        fontSize: 12,
      },
    },
    react.createElement(
      'div',
      { style: { flex: '1 1 auto', minWidth: 0 } },
      react.createElement(
        'div',
        { style: { fontWeight: 500 } },
        String(prereq.label || prereq.id) + (optional ? '（可选）' : ''),
      ),
      react.createElement(
        'div',
        { style: { marginTop: 2, color: 'var(--dsh-text-secondary, #888)' } },
        text(prereq.detail || prereq.check || ''),
      ),
      !ok && plan && plan.command
        ? react.createElement(
            'code',
            {
              style: {
                display: 'block',
                marginTop: 4,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
                fontSize: 11,
              },
            },
            text(plan.command),
          )
        : null,
    ),
    react.createElement(
      'span',
      {
        style: {
          flex: '0 0 auto',
          color: ok ? '#2da44e' : optional ? '#9a6700' : '#d33',
        },
      },
      ok ? '已就绪' : optional ? '可选缺失' : '缺失',
    ),
    !ok && plan && plan.supported && plan.oneClick
      ? react.createElement(
          ConfigButton,
          {
            onClick: () => {
              props.onInstall(props.plan, false)
            },
          },
          '安装',
        )
      : null,
  )
}

export interface ConfigPrerequisitesProps {
  capability: unknown
  plans: unknown[]
  onInstall(plan: unknown, enableAfter: boolean): void
}

export function ConfigPrerequisites(props: ConfigPrerequisitesProps): Element | null {
  const capability = asRecord(props.capability)
  const prerequisites = asArray(capability.prerequisites)
  if (!prerequisites.length) return null
  const rows: ReactNode[] = []
  for (const raw of prerequisites) {
    const prereq = asRecord(raw)
    if (!raw || !prereq.id) continue
    let plan: unknown = null
    for (const candidate of props.plans) {
      if (candidate && asRecord(candidate).id === prereq.id) {
        plan = candidate
        break
      }
    }
    rows.push(
      react.createElement(ConfigPrerequisiteRow, {
        key: 'prereq-' + text(prereq.id),
        prereq: raw,
        plan: plan,
        onInstall: props.onInstall,
      }),
    )
  }
  return react.createElement(
    'div',
    { style: { marginTop: 6 } },
    react.createElement(
      'div',
      { style: { fontSize: 12, fontWeight: 600, marginBottom: 2 } },
      '运行依赖',
    ),
    rows,
  )
}

export interface ConfigActionsProps extends ConfigInstallStateValue {
  busy: boolean
  onRecheck(): void
}

export function ConfigActions(props: ConfigActionsProps): Element {
  return react.createElement(
    'div',
    { style: { display: 'flex', gap: 8, marginTop: 12 } },
    react.createElement(
      ConfigButton,
      {
        disabled: props.busy || props.installState === 'installing',
        onClick: props.onRecheck,
      },
      props.installState === 'installing' ? '安装中…' : '重新检测',
    ),
  )
}

export interface ConfigBodyProps extends ConfigInstallStateValue {
  core: VirtualGuiCore
  missing: unknown[]
  onToggle(next: boolean): void
  onInstall(plan: unknown, enableAfter: boolean): void
  onDisable(): void
}

export function ConfigBody(props: ConfigBodyProps): Element {
  const core = props.core
  const view = core.view
  const capability = view.capability
  const children: ReactNode[] = [react.createElement(ConfigHeader, { key: 'header' })]
  if (view.error) {
    children.push(
      react.createElement(
        'div',
        { key: 'error', style: { color: '#d33', fontSize: 12, margin: '8px 0' } },
        view.error,
      ),
    )
  }
  children.push(
    react.createElement(ConfigSwitch, {
      key: 'switch',
      permission: view.permission,
      busy: core.busy,
      installState: props.installState,
      onToggle: props.onToggle,
    }),
  )
  if (view.permission.allowed && props.missing.length) {
    children.push(
      react.createElement(ConfigMissingBanner, {
        key: 'missing-banner',
        missing: props.missing,
        onInstall: props.onInstall,
        onDisable: props.onDisable,
      }),
    )
  }
  if (capability) {
    children.push(
      react.createElement(ConfigCapabilityStatus, {
        key: 'capability',
        capability: capability,
      }),
    )
    children.push(
      react.createElement(ConfigPrerequisites, {
        key: 'prerequisites',
        capability: capability,
        plans: view.plans,
        onInstall: props.onInstall,
      }),
    )
  }
  children.push(
    react.createElement(ConfigActions, {
      key: 'actions',
      busy: core.busy,
      installState: props.installState,
      onRecheck: core.loadStatus,
    }),
  )
  children.push(react.createElement(DnnConfigSection, { key: 'dnn' }))
  children.push(react.createElement(PortConfigSection, { key: 'port' }))
  return react.createElement('div', null, children)
}
