/** virtual-gui install / prompt modals and the plugin config page entry. */
import type { CSSProperties, ReactNode } from 'react'
import { asArray, asRecord, text } from '../../../contracts/dynamic.js'
import type { ReactLike } from '../context.js'
import { missingVirtualGuiPlans } from '../presence.js'
import { BlenderPluginConfigSummary, ConfigButton, ConfigModalShell } from './shell.js'
import {
  recheckVirtualGuiAfterManual,
  requestVirtualGuiInstall,
  toggleVirtualGuiPermission,
  useVirtualGuiConfigCore,
  useVirtualGuiInstallPolling,
} from './config.js'
import type { ConfigPrompt, InstallState, Permission, VirtualGuiCore } from './config.js'
import { ConfigBody } from './config-body.js'

type Element = ReturnType<ReactLike['createElement']>

let react: ReactLike

export function bindConfigPage(React: ReactLike): void {
  react = React
}

const PAGE_STYLE: CSSProperties = { padding: '4px 0', width: '100%', boxSizing: 'border-box' }

const PRE_STYLE: CSSProperties = {
  marginTop: 10,
  padding: 8,
  maxHeight: 220,
  overflow: 'auto',
  borderRadius: 6,
  background: 'rgba(127,127,127,.12)',
  fontSize: 11,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-all',
}

export interface ConfigInstallModalProps {
  install: InstallState | null
}

export function ConfigInstallModal(props: ConfigInstallModalProps): Element {
  const install: InstallState = props.install || {}
  const lines = asArray(install.lines)
  return react.createElement(
    ConfigModalShell,
    null,
    react.createElement(
      'div',
      { style: { fontWeight: 600, marginBottom: 8 } },
      '正在安装 ' + text(install.label || install.planId),
    ),
    react.createElement(
      'div',
      { style: { color: 'var(--dsh-text-secondary, #888)', fontSize: 12 } },
      '安装命令运行期间请保持此窗口打开；完成后会自动重新检测依赖。',
    ),
    react.createElement(
      'pre',
      { style: PRE_STYLE },
      lines.length ? lines.join('\n') : '等待安装命令输出…',
    ),
  )
}

export interface ConfigPromptDetailsProps {
  prompt: ConfigPrompt
}

export function ConfigPromptDetails(props: ConfigPromptDetailsProps): ReactNode[] {
  const prompt = props.prompt
  const children: ReactNode[] = []
  if (prompt.detail) {
    children.push(
      react.createElement(
        'div',
        {
          key: 'detail',
          style: { fontSize: 12, color: 'var(--dsh-text-secondary, #888)', marginBottom: 8 },
        },
        String(prompt.detail),
      ),
    )
  }
  if (prompt.mode === 'missing' || prompt.mode === 'manual') {
    const labels: string[] = []
    for (const raw of prompt.plans || []) {
      const item = asRecord(raw)
      if (raw)
        labels.push(
          text(item.label || item.id || '') + (item.reason ? '：' + text(item.reason) : ''),
        )
    }
    children.push(
      react.createElement(
        'div',
        { key: 'list', style: { fontSize: 12, marginBottom: 8 } },
        labels.map((line, index) => react.createElement('div', { key: 'missing-' + index }, line)),
      ),
    )
  }
  if (prompt.command) {
    children.push(
      react.createElement(
        'pre',
        {
          key: 'command',
          style: {
            margin: '8px 0',
            padding: 8,
            borderRadius: 6,
            background: 'rgba(127,127,127,.12)',
            fontSize: 11,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-all',
          },
        },
        String(prompt.command),
      ),
    )
  }
  const steps = asArray(prompt.steps)
  if (steps.length) {
    children.push(
      react.createElement(
        'div',
        { key: 'steps', style: { fontSize: 12, marginTop: 6 } },
        steps.map((step, index) => {
          const record = asRecord(step)
          return react.createElement(
            'div',
            { key: 'step-' + index, style: { marginTop: 4 } },
            text(record.description) + (record.command ? '：' + String(record.command) : ''),
          )
        }),
      ),
    )
  }
  return children
}

export interface ConfigPromptActionsProps {
  prompt: ConfigPrompt
  permission: Permission
  onInstall(plan: unknown, enableAfter: boolean): void
  onRecheck(): void
  onCancel(): void
  onDisable(): void
}

export function ConfigPromptActions(props: ConfigPromptActionsProps): Element {
  const prompt = props.prompt
  const actions: Element[] = []
  const plans = prompt.plans || []
  const firstPlan = plans[0]
  const firstRecord = asRecord(firstPlan)
  if (
    (prompt.mode === 'missing' || prompt.mode === 'failed') &&
    firstPlan &&
    firstRecord.supported &&
    firstRecord.oneClick
  ) {
    actions.push(
      react.createElement(
        ConfigButton,
        {
          key: 'install',
          primary: true,
          onClick: () => {
            props.onInstall(firstPlan, prompt.enableAfter === true)
          },
        },
        prompt.mode === 'failed' ? '重试安装' : prompt.enableAfter === true ? '安装并开启' : '安装',
      ),
    )
  }
  if (prompt.mode === 'manual') {
    actions.push(
      react.createElement(
        ConfigButton,
        { key: 'recheck', primary: true, onClick: props.onRecheck },
        '我已安装，重新检测',
      ),
    )
  }
  actions.push(
    react.createElement(ConfigButton, { key: 'cancel', onClick: props.onCancel }, '暂不安装'),
  )
  if (props.permission.allowed) {
    actions.push(
      react.createElement(
        ConfigButton,
        { key: 'disable', onClick: props.onDisable },
        '关闭 virtual-gui',
      ),
    )
  }
  return react.createElement(
    'div',
    { style: { display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' } },
    actions,
  )
}

export type ConfigPromptModalProps = ConfigPromptActionsProps

export function ConfigPromptModal(props: ConfigPromptModalProps): Element {
  return react.createElement(
    ConfigModalShell,
    null,
    react.createElement(
      'div',
      { style: { fontWeight: 600, marginBottom: 8 } },
      props.prompt.title || 'virtual-gui',
    ),
    react.createElement(ConfigPromptDetails, { prompt: props.prompt }),
    react.createElement(ConfigPromptActions, props),
  )
}

function configPageBody(
  core: VirtualGuiCore,
  missing: unknown[],
  installState: string | null | undefined,
): Element {
  return react.createElement(ConfigBody, {
    core: core,
    missing: missing,
    installState: installState,
    onToggle: (next: boolean) => {
      toggleVirtualGuiPermission(core, next)
    },
    onInstall: (plan: unknown, enableAfter: boolean) => {
      requestVirtualGuiInstall(core, plan, enableAfter)
    },
    onDisable: () => {
      toggleVirtualGuiPermission(core, false)
    },
  })
}

export function BlenderPluginConfigPage(): Element {
  const core = useVirtualGuiConfigCore()
  const installState = core.view.install && core.view.install.state
  const missing = missingVirtualGuiPlans(core.view.capability, core.view.plans)
  useVirtualGuiInstallPolling(core, installState)
  const body = configPageBody(core, missing, installState)
  if (installState === 'installing') {
    return react.createElement(
      'div',
      { style: PAGE_STYLE },
      body,
      react.createElement(ConfigInstallModal, { install: core.view.install }),
    )
  }
  if (core.prompt) {
    return react.createElement(
      'div',
      { style: PAGE_STYLE },
      body,
      react.createElement(ConfigPromptModal, {
        prompt: core.prompt,
        permission: core.view.permission,
        onInstall: (plan: unknown, enableAfter: boolean) => {
          requestVirtualGuiInstall(core, plan, enableAfter)
        },
        onRecheck: () => {
          recheckVirtualGuiAfterManual(core)
        },
        onCancel: () => {
          core.setPrompt(null)
          core.pendingEnableRef.current = false
        },
        onDisable: () => {
          core.setPrompt(null)
          toggleVirtualGuiPermission(core, false)
        },
      }),
    )
  }
  return react.createElement('div', { style: PAGE_STYLE }, body)
}

export interface BlenderPluginConfigPanelProps {
  view?: unknown
}

export function BlenderPluginConfigPanel(props: BlenderPluginConfigPanelProps): Element {
  if (props && props.view === 'summary') return react.createElement(BlenderPluginConfigSummary)
  return react.createElement(BlenderPluginConfigPage)
}
