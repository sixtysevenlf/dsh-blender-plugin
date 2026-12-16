/**
 * Gateway port config card: read effectivePort/source/locked/gateway/occupancy,
 * submit a new port, show session confirmation and truthful failure/recovery.
 * All network access is through the bound owner-only web RPC.
 */
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { ReactLike } from '../context.js'
import type { DataApi } from '../data.js'
import { ConfigButton, ConfigNotice } from './shell.js'
import {
  confirmationMessage,
  fetchPortState,
  parsePortInput,
  portFailureText,
  portStateLines,
  submitPortState,
  type PortConfirmationState,
  type PortFailureView,
  type PortStateValue,
} from './port-core.js'

type Element = ReturnType<ReactLike['createElement']>

let react: ReactLike
let api: DataApi

export function bindPortConfig(React: ReactLike, data: DataApi): void {
  react = React
  api = data
}

export interface PortConfigView {
  loading: boolean
  rpcAvailable: boolean
  busy: boolean
  state: PortStateValue | null
  error: PortFailureView | null
  notice: string | null
  confirmation: PortConfirmationState | null
  input: string
}

export interface PortConfigCore {
  view: PortConfigView
  setView: Dispatch<SetStateAction<PortConfigView>>
  aliveRef: RefObject<boolean>
  load(showLoading?: boolean): Promise<void>
  submit(): Promise<void>
  confirm(): Promise<void>
  cancel(): void
  setInput(value: string): void
}

function initialView(): PortConfigView {
  return {
    loading: true,
    rpcAvailable: !!api.getPresenceRpc(),
    busy: false,
    state: null,
    error: null,
    notice: null,
    confirmation: null,
    input: '',
  }
}

interface PortConfigRuntime {
  api: DataApi
  aliveRef: RefObject<boolean>
  setView: Dispatch<SetStateAction<PortConfigView>>
}

function rpcUnavailableFailure(): PortFailureView {
  return {
    code: 'rpc_unavailable',
    message: 'DSH 连接服务不可用，端口配置已禁用',
    details: {},
  }
}

async function loadPortConfig(ctx: PortConfigRuntime, showLoading = true): Promise<void> {
  if (!ctx.api.getPresenceRpc()) {
    ctx.setView((prev) => ({
      ...prev,
      loading: false,
      rpcAvailable: false,
      state: null,
      error: rpcUnavailableFailure(),
      notice: null,
    }))
    return
  }
  if (showLoading) {
    ctx.setView((prev) => ({ ...prev, loading: true, rpcAvailable: true, error: null }))
  }
  const outcome = await fetchPortState(ctx.api)
  if (!ctx.aliveRef.current) return
  if (outcome.kind === 'state') {
    ctx.setView((prev) => ({
      ...prev,
      loading: false,
      rpcAvailable: true,
      state: outcome.value,
      error: null,
      notice: null,
      input: showLoading ? String(outcome.value.effectivePort) : prev.input,
    }))
    return
  }
  ctx.setView((prev) => ({
    ...prev,
    loading: false,
    rpcAvailable: !outcome.rpcUnavailable && prev.rpcAvailable,
    state: null,
    error: outcome.failure,
  }))
}

async function refreshPortConfigAfterFailure(ctx: PortConfigRuntime): Promise<void> {
  const outcome = await fetchPortState(ctx.api)
  if (!ctx.aliveRef.current) return
  if (outcome.kind === 'state') {
    ctx.setView((prev) => ({
      ...prev,
      loading: false,
      rpcAvailable: true,
      state: outcome.value,
    }))
    return
  }
  ctx.setView((prev) => ({
    ...prev,
    loading: false,
    rpcAvailable: outcome.rpcUnavailable ? false : prev.rpcAvailable,
    state: null,
  }))
}

async function applyPortSet(
  ctx: PortConfigRuntime,
  payload: { port: string | number; confirm?: boolean; revision?: string },
): Promise<void> {
  if (!ctx.api.getPresenceRpc()) {
    ctx.setView((prev) => ({
      ...prev,
      rpcAvailable: false,
      busy: false,
      state: null,
      notice: null,
      error: rpcUnavailableFailure(),
    }))
    return
  }
  ctx.setView((prev) => ({ ...prev, busy: true, error: null }))
  const outcome = await submitPortState(ctx.api, payload)
  if (!ctx.aliveRef.current) return
  if (outcome.kind === 'invalid') {
    ctx.setView((prev) => ({
      ...prev,
      busy: false,
      error: { code: 'invalid_params', message: outcome.message, details: { field: 'port' } },
    }))
    return
  }
  if (outcome.kind === 'success') {
    ctx.setView((prev) => ({
      ...prev,
      busy: false,
      rpcAvailable: true,
      state: outcome.value,
      input: String(outcome.value.effectivePort),
      error: null,
      confirmation: null,
      notice:
        '端口已切换为 ' +
        String(outcome.value.effectivePort) +
        '（原端口 ' +
        String(outcome.value.previousPort) +
        '）。',
    }))
    return
  }
  if (outcome.kind === 'confirmation') {
    ctx.setView((prev) => ({
      ...prev,
      busy: false,
      rpcAvailable: true,
      error: null,
      notice: null,
      confirmation: {
        port: outcome.port,
        revision: outcome.revision,
        occupancy: outcome.occupancy,
        message: outcome.message,
      },
    }))
    return
  }
  ctx.setView((prev) => ({
    ...prev,
    busy: false,
    rpcAvailable: outcome.rpcUnavailable ? false : prev.rpcAvailable,
    error: outcome.failure,
    notice: null,
    confirmation: null,
  }))
  if (!outcome.rpcUnavailable) await refreshPortConfigAfterFailure(ctx)
}

export function usePortConfigCore(): PortConfigCore {
  const state = react.useState<PortConfigView>(initialView)
  const [, setViewState] = state
  const viewRef = react.useRef<PortConfigView>(initialView())
  const setView: Dispatch<SetStateAction<PortConfigView>> = (action) => {
    const prev = viewRef.current
    const next =
      typeof action === 'function'
        ? (action as (previous: PortConfigView) => PortConfigView)(prev)
        : action
    viewRef.current = next
    setViewState(next)
  }
  const aliveRef = react.useRef(true)
  const runtime: PortConfigRuntime = { api, aliveRef, setView }

  react.useEffect(() => {
    aliveRef.current = true
    void loadPortConfig(runtime, true)
    return () => {
      aliveRef.current = false
    }
  }, [])

  return {
    get view(): PortConfigView {
      return viewRef.current
    },
    setView,
    aliveRef,
    load: (showLoading = true) => loadPortConfig(runtime, showLoading),
    submit: () => applyPortSet(runtime, { port: viewRef.current.input }),
    confirm: () => {
      const confirmation = viewRef.current.confirmation
      if (!confirmation) return Promise.resolve()
      return applyPortSet(runtime, {
        port: confirmation.port,
        confirm: true,
        revision: confirmation.revision,
      })
    },
    cancel: () => {
      setView((prev) => ({
        ...prev,
        confirmation: null,
        error: null,
        busy: false,
        notice: '已取消切换（未修改端口）。',
      }))
    },
    setInput: (value: string) => {
      const parsed = parsePortInput(value)
      setView((prev) => ({
        ...prev,
        input: value,
        ...(typeof parsed === 'string' && value.trim().length > 0
          ? { error: { code: 'invalid_params', message: parsed, details: { field: 'port' } } }
          : {}),
      }))
    },
  }
}

function portInputRow(core: PortConfigCore, view: PortConfigView, disabled: boolean): Element {
  return react.createElement(
    'div',
    {
      key: 'port-input-row',
      style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' },
    },
    react.createElement('span', { style: { fontSize: 12 } }, '新端口'),
    react.createElement('input', {
      type: 'text',
      value: view.input,
      disabled,
      placeholder: '1–65535',
      onChange: (event: unknown) => {
        const target = (event as { target?: { value?: unknown } })?.target
        core.setInput(typeof target?.value === 'string' ? target.value : '')
      },
    }),
    react.createElement(
      ConfigButton,
      {
        primary: true,
        disabled: disabled || !view.state || !view.input.trim(),
        onClick: () => {
          void core.submit()
        },
      },
      view.busy ? '切换中…' : '切换端口',
    ),
    react.createElement(
      ConfigButton,
      {
        disabled: view.busy || !view.rpcAvailable,
        onClick: () => {
          void core.load(false)
        },
      },
      '刷新状态',
    ),
  )
}

export interface PortConfigSectionViewProps {
  core: PortConfigCore
}

export function PortConfigSectionView(props: PortConfigSectionViewProps): Element {
  const core = props.core
  const view = core.view
  const locked = view.state?.locked === true
  const switching = view.state?.gateway.status === 'switching'
  const disabled = !view.rpcAvailable || locked || view.busy || !!view.confirmation || switching
  const children: Array<Element | null> = []

  children.push(
    react.createElement(
      'div',
      { key: 'port-head', style: { fontSize: 14, fontWeight: 600, marginTop: 14 } },
      'Gateway 端口',
    ),
  )
  if (!view.rpcAvailable) {
    children.push(
      react.createElement(
        ConfigNotice,
        { key: 'port-rpc', kind: 'warning' },
        'DSH 连接服务不可用：端口配置已禁用（不会保存）。',
      ),
    )
  }
  if (view.loading) {
    children.push(
      react.createElement('div', { key: 'port-loading', style: { fontSize: 12 } }, '加载中…'),
    )
  }
  if (view.state) {
    const lines = portStateLines(view.state)
    children.push(
      react.createElement(
        'div',
        {
          key: 'port-state',
          style: { fontSize: 12, lineHeight: 1.7, marginTop: 4, marginBottom: 8 },
        },
        ...lines.map((line, index) =>
          react.createElement('div', { key: 'port-line-' + String(index) }, line),
        ),
      ),
    )
  }
  if (view.confirmation) {
    const confirmation = view.confirmation
    children.push(
      react.createElement(
        ConfigNotice,
        { key: 'port-confirm', kind: 'warning' },
        react.createElement(
          'div',
          null,
          confirmation.message || confirmationMessage(confirmation.occupancy),
        ),
        react.createElement(
          'div',
          { style: { display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' } },
          react.createElement(
            ConfigButton,
            {
              primary: true,
              disabled: view.busy,
              onClick: () => {
                void core.confirm()
              },
            },
            '确认切换并停止会话',
          ),
          react.createElement(
            ConfigButton,
            {
              disabled: view.busy,
              onClick: () => core.cancel(),
            },
            '取消',
          ),
        ),
      ),
    )
  }
  children.push(portInputRow(core, view, disabled))
  if (view.error) {
    children.push(
      react.createElement(
        'div',
        {
          key: 'port-error',
          style: { color: '#d33', fontSize: 12, lineHeight: 1.6, marginTop: 8 },
        },
        portFailureText(view.error),
      ),
    )
  }
  if (view.notice) {
    children.push(
      react.createElement(
        'div',
        {
          key: 'port-notice',
          style: { color: '#2da44e', fontSize: 12, lineHeight: 1.6, marginTop: 8 },
        },
        view.notice,
      ),
    )
  }
  return react.createElement('div', { key: 'port-section' }, ...children)
}

export function PortConfigSection(): Element {
  const core = usePortConfigCore()
  return PortConfigSectionView({ core })
}
