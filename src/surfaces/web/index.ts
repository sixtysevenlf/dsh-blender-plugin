/**
 * Browser entry: `apply` / `inject` / `__selftest`.
 *
 * Slice assembly only: transport and data live in data.ts (+ data/*), the
 * presence panel in presence.ts, the selection bridge in presence-bridge.ts and
 * the settings UI in settings/. This module wires them to the DSH ctx.
 */
import { asRecord } from '../../contracts/dynamic.js'
import * as dnn from '../../features/dnn/client.js'
import type { ReactLike, WebCtx } from './context.js'
import { createData, type DataApi } from './data.js'
import {
  PLUGIN_CONFIG_ID,
  PLUGIN_ROW_CONFIG_KEY,
  PRESENCE_PANEL_ID,
  PRESENCE_TAB_KIND,
  SELECTION_DRAFT_NAME_LIMIT,
  SELECTION_POLL_MS,
  SUB_DRAFT_INDEX_LIMIT,
} from './data/constants.js'
import { stripTrailingSlashes } from './data/transport.js'
import { createSelectionBridge } from './presence-bridge.js'
import {
  attachModelingTasksView,
  profileKeyOf,
  type ModelingTasksOptions,
} from './modeling-tasks.js'
import {
  createPresence,
  formatPresenceTime,
  missingVirtualGuiPlans,
  presenceRowsFromState,
  virtualGuiCounts,
} from './presence.js'
import { createSettings } from './settings/index.js'

type Obj = Record<string, unknown>
type Presence = ReturnType<typeof createPresence>
type Settings = ReturnType<typeof createSettings>
type Bridge = ReturnType<typeof createSelectionBridge>

interface ApplyCtx extends WebCtx {
  inject?: (names: string[], fn: (scope: WebCtx) => void) => void
  effect?: (fn: () => unknown, label: string) => void
  slots?: {
    inject?: (name: string, fn: () => unknown) => void
    register?: (options: Obj, component: unknown) => unknown
  }
  sidebarRight?: { openTab?: (kind: string) => void }
  sidebarRightTabs?: { register: (options: Obj) => unknown }
  notify?: (text: string) => void
}

interface Wiring {
  ctx: ApplyCtx
  React: ReactLike
  data: DataApi
  presence: Presence
  settings: Settings
  bridge: Bridge
  modelingTasks: ModelingTasksOptions
  reset: () => void
}

export interface Selftest {
  getPresenceRpc: DataApi['getPresenceRpc']
  splitRef: DataApi['splitRef']
  onPickItem: DataApi['onPickItem']
  blenderCodec: DataApi['blenderCodec']
  sceneItemCandidates: DataApi['sceneItemCandidates']
  stripTrailingSlashes: (value: unknown) => string
  SELECTION_POLL_MS: number
  SELECTION_DRAFT_NAME_LIMIT: number
  SUB_DRAFT_INDEX_LIMIT: number
  selectionMessageText: DataApi['selectionMessageText']
  subSelectionText: DataApi['subSelectionText']
  applySelectionToDraft: DataApi['applySelectionToDraft']
  notifyError: DataApi['notifyError']
  makeSelectionBridge: Bridge
  PRESENCE_PANEL_ID: string
  PRESENCE_TAB_KIND: string
  presenceRowsFromState: typeof presenceRowsFromState
  formatPresenceTime: typeof formatPresenceTime
  missingVirtualGuiPlans: typeof missingVirtualGuiPlans
  virtualGuiCounts: typeof virtualGuiCounts
  dnnStatusText: typeof dnn.dnnStatusText
  dnnProbeText: typeof dnn.dnnProbeText
  dnnFormatBytes: typeof dnn.dnnFormatBytes
  dnnErrorText: typeof dnn.dnnErrorText
  dnnControlState: typeof dnn.dnnControlState
  dnnCandidateFromStatus: typeof dnn.dnnCandidateFromStatus
  uiDiagnostics: DataApi['uiDiagnostics']
  createUiRequestId: DataApi['createUiRequestId']
  [key: string]: unknown
}

/** Prefer the injected scope's effect (disposed with the service), else ctx. */
function scopedEffect(ctx: ApplyCtx, scope: WebCtx, fn: () => unknown, label: string): void {
  const effect = asRecord(scope).effect
  if (typeof effect === 'function')
    (effect as (callback: () => unknown, name: string) => unknown).call(scope, fn, label)
  else ctx.effect?.(fn, label)
}

/** Auth RPC for the virtual-gui permission switch and the read-only modeling task view. */
function wireConnection(w: Wiring): void {
  w.ctx.inject?.(['connection'], (scope) => {
    const rpc = asRecord(asRecord(w.data.serviceOf(scope, 'connection')).rpc)
    const call = rpc.call
    if (typeof call !== 'function') return
    const bound = call as (channel: string, endpoint: string, payload: unknown) => Promise<unknown>
    w.data.setPresenceRpc(bound)
    scopedEffect(
      w.ctx,
      scope,
      () => {
        const connection = {
          rpc: {
            call: (channel: string, endpoint: string, payload: unknown, signal?: AbortSignal) =>
              (call as (this: unknown, ...args: unknown[]) => Promise<unknown>).call(
                rpc,
                channel,
                endpoint,
                payload,
                signal,
              ),
          },
        }
        const detachModeling = attachModelingTasks(w, scope, connection)
        return () => {
          detachModeling()
          if (w.data.getPresenceRpc() === bound) w.data.setPresenceRpc(null)
        }
      },
      'dsh-blender-plugin: virtual-gui permission RPC',
    )
  })
}

function attachModelingTasks(
  w: Wiring,
  scope: WebCtx,
  connection: {
    rpc: {
      call: (
        channel: string,
        endpoint: string,
        payload: unknown,
        signal?: AbortSignal,
      ) => Promise<unknown>
    }
  },
): () => void {
  try {
    return attachModelingTasksView(
      w.ctx,
      w.React,
      connection,
      () => profileKeyOf(w.ctx, scope),
      w.modelingTasks,
    )
  } catch {
    return () => {}
  }
}

/** @-mention source over GET /host/scene-items. */
function wireMentions(w: Wiring): void {
  w.ctx.inject?.(['inputTriggers'], (scope) => {
    const triggers = w.data.serviceOf(scope, 'inputTriggers')
    const register = asRecord(triggers).registerSource
    if (typeof register !== 'function') return
    scopedEffect(
      w.ctx,
      scope,
      () => {
        ;(register as (source: Obj) => unknown).call(triggers, {
          trigger: '@',
          name: 'blender',
          candidates: (_session: unknown, req: unknown) => w.data.sceneItemCandidates(req),
          onPick: w.data.onPickItem,
          codec: w.data.blenderCodec,
        })
      },
      'dsh-blender-plugin: @ blender scene items',
    )
  })
}

/** Headless native-selection dock. */
function wireSelection(w: Wiring): void {
  w.ctx.slots?.inject?.('conversation.input.dock', () => {
    return w.ctx.slots?.register?.(
      {
        name: 'conversation.input.dock',
        id: 'blender-selection-bridge',
        order: 90,
        inject: (sessionId: string) => w.data.sessionFallback(w.ctx, sessionId),
      },
      w.bridge,
    )
  })
}

/** Right-sidebar presence tab, guide entry and slot. */
function wirePresence(w: Wiring): void {
  w.ctx.effect?.(() => {
    return w.ctx.sidebarRightTabs?.register({
      id: PRESENCE_PANEL_ID,
      kind: PRESENCE_TAB_KIND,
      priority: 'extension',
      title: () => 'Blender Presence',
      guide: [
        {
          id: 'presence',
          order: 40,
          title: () => 'Blender Presence',
          description: () => '查看已连接的 Blender agent 与最近观察位置',
          icon: w.presence.PresencePanelIcon,
        },
      ],
    })
  }, 'dsh-blender-plugin: presence right tab type')
  w.ctx.slots?.inject?.('sidebar.right.pane.tab', () => {
    return w.ctx.slots?.register?.(
      { name: 'sidebar.right.pane.tab', key: PRESENCE_PANEL_ID },
      w.presence.BlenderPresencePanel,
    )
  })
}

/** Installed-plugin row config and Settings section. */
function wireSettings(w: Wiring): void {
  w.ctx.slots?.inject?.('plugins.row.config', () => {
    return w.ctx.slots?.register?.(
      { name: 'plugins.row.config', key: PLUGIN_ROW_CONFIG_KEY },
      w.settings.BlenderPluginConfigPanel,
    )
  })
  w.ctx.slots?.inject?.('settings.section', () => {
    return w.ctx.slots?.register?.(
      { name: 'settings.section', id: PLUGIN_CONFIG_ID, order: 60, label: () => 'Blender' },
      w.settings.BlenderPluginConfigPanel,
    )
  })
}

/** /blender-presence command opens the tab. */
function wireCommands(w: Wiring): void {
  w.ctx.inject?.(['commandUi'], (scope) => {
    const commandUi = w.data.serviceOf(scope, 'commandUi')
    if (typeof asRecord(commandUi).register !== 'function') return
    scopedEffect(
      w.ctx,
      scope,
      () => {
        ;(asRecord(commandUi).register as (command: Obj) => unknown).call(commandUi, {
          name: 'blender-presence',
          label: () => 'Blender Presence',
          description: () => '查看已连接的 Blender agent 与最近观察位置',
          available: () => true,
          ui: { kind: 'action', run: () => w.ctx.sidebarRight?.openTab?.(PRESENCE_TAB_KIND) },
        })
      },
      'dsh-blender-plugin: /blender-presence',
    )
  })
}

function wireReset(w: Wiring): void {
  w.ctx.effect?.(() => w.reset, 'dsh-blender-plugin: reset apply guard')
}

function attach(w: Wiring): void {
  wireConnection(w)
  wireMentions(w)
  wireSelection(w)
  wirePresence(w)
  wireSettings(w)
  wireCommands(w)
  wireReset(w)
}

function buildSelftest(data: DataApi, bridge: Bridge): Selftest {
  return {
    getPresenceRpc: data.getPresenceRpc,
    splitRef: data.splitRef,
    onPickItem: data.onPickItem,
    blenderCodec: data.blenderCodec,
    sceneItemCandidates: data.sceneItemCandidates,
    stripTrailingSlashes,
    SELECTION_POLL_MS,
    SELECTION_DRAFT_NAME_LIMIT,
    SUB_DRAFT_INDEX_LIMIT,
    selectionMessageText: data.selectionMessageText,
    subSelectionText: data.subSelectionText,
    applySelectionToDraft: data.applySelectionToDraft,
    notifyError: data.notifyError,
    makeSelectionBridge: bridge,
    PRESENCE_PANEL_ID,
    PRESENCE_TAB_KIND,
    presenceRowsFromState,
    formatPresenceTime,
    missingVirtualGuiPlans,
    virtualGuiCounts,
    uiDiagnostics: data.uiDiagnostics,
    createUiRequestId: data.createUiRequestId,
    ...dnn,
  }
}

export interface WebPluginOptions {
  modelingTasks?: ModelingTasksOptions
}

export function createWebPlugin(
  React: ReactLike,
  options: WebPluginOptions = {},
): {
  apply: (ctx: ApplyCtx | object) => void
  inject: string[]
  __selftest: Selftest
} {
  const data = createData()
  const presence = createPresence({ React, data, presenceRpc: () => data.getPresenceRpc() })
  const settings = createSettings({ React, data })
  const bridge = createSelectionBridge({ React, data })
  let started = false
  const reset = () => {
    started = false
    data.disposeUiDiagnostics()
  }

  function apply(ctx: ApplyCtx | object): void {
    if (started) return
    started = true
    const scopeCtx = ctx as ApplyCtx
    let notify: ((text: string) => void) | null = null
    try {
      const maybeNotify = asRecord(ctx).notify
      if (typeof maybeNotify === 'function') notify = maybeNotify as (text: string) => void
    } catch {
      notify = null
    }
    data.setUiDiagnosticsNotify(notify)
    data.installUiDiagnostics()
    attach({
      ctx: scopeCtx,
      React,
      data,
      presence,
      settings,
      bridge,
      modelingTasks: options.modelingTasks ?? {},
      reset,
    })
  }

  return {
    apply,
    inject: ['slots', 'sidebarRight', 'sidebarRightTabs'],
    __selftest: buildSelftest(data, bridge),
  }
}
