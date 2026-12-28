import { asRecord } from '../../contracts/dynamic.js'
import {
  callModelingRead,
  type ModelingReadClientConnection,
  type ModelingReadStatusValue,
} from '../../modeling/web/host-read-transport-contract.js'
import {
  createModelingTaskPanel,
  type TaskPanelOptions,
  type TaskReact,
} from '../../modeling/web/view/component.js'
import { isEnabledStatus } from '../../modeling/web/view/validate.js'
import type { ReactLike } from './context.js'

export const MODELING_TASKS_TAB_ID = 'blender-modeling-tasks'
export const MODELING_TASKS_TITLE = '建模任务'
export const MODELING_TASKS_DESCRIPTION = '只读查看当前会话的建模任务树、验收与证据状态'

export type ModelingTasksOptions = Pick<
  TaskPanelOptions,
  'now' | 'timers' | 'pollWaitMs' | 'reconnectBaseMs' | 'reconnectMaxMs' | 'minPollGapMs'
>

function profileNameFrom(source: unknown): string {
  if (!source) return ''
  const record = asRecord(source)
  try {
    // Cordis guards direct service access. The client does not require a profile service.
    const get = record.get
    const service =
      typeof get === 'function'
        ? (get as (name: string) => unknown).call(source, 'profileContext')
        : Object.getOwnPropertyDescriptor(record, 'profileContext')?.value
    const name = asRecord(service).name
    return typeof name === 'string' ? name : ''
  } catch {
    return ''
  }
}

/** Resolve the active client profile when the host exposes it; connection changes still re-mount the view. */
export function profileKeyOf(ctx: unknown, scope?: unknown): string {
  return profileNameFrom(ctx) || profileNameFrom(scope) || 'default'
}

function pushDisposer(list: Array<() => unknown>, value: unknown): void {
  if (typeof value === 'function') list.push(value as () => unknown)
}

function registerModelingTasks(
  target: Record<string, unknown>,
  React: ReactLike,
  connection: ModelingReadClientConnection,
  profile: string | (() => string),
  options: ModelingTasksOptions,
  disposers: Array<() => unknown>,
): void {
  const view = createModelingTaskPanel(React as unknown as TaskReact, {
    connection,
    profileOf: () => (typeof profile === 'function' ? profile() : profile),
    now: options.now,
    timers: options.timers,
    pollWaitMs: options.pollWaitMs,
    reconnectBaseMs: options.reconnectBaseMs,
    reconnectMaxMs: options.reconnectMaxMs,
    minPollGapMs: options.minPollGapMs,
  })
  const registerTab = (): unknown => {
    const tabs = asRecord(target.sidebarRightTabs)
    const register = tabs.register
    if (typeof register !== 'function') return undefined
    return (register as (options: Record<string, unknown>) => unknown).call(tabs, {
      id: MODELING_TASKS_TAB_ID,
      kind: MODELING_TASKS_TAB_ID,
      priority: 'extension',
      title: () => MODELING_TASKS_TITLE,
      guide: [
        {
          id: 'tasks',
          order: 41,
          title: () => MODELING_TASKS_TITLE,
          description: () => MODELING_TASKS_DESCRIPTION,
          icon: view.Icon,
        },
      ],
    })
  }
  try {
    const effect = target.effect
    const tabDisposer =
      typeof effect === 'function'
        ? (effect as (fn: () => unknown, label: string) => unknown).call(
            target,
            registerTab,
            'dsh-blender-plugin: modeling tasks right tab type',
          )
        : registerTab()
    pushDisposer(disposers, tabDisposer)
  } catch {}
  const registerSlot = (): unknown => {
    const slots = asRecord(target.slots)
    const register = slots.register
    if (typeof register !== 'function') return undefined
    return (register as (options: Record<string, unknown>, component: unknown) => unknown).call(
      slots,
      { name: 'sidebar.right.pane.tab', key: MODELING_TASKS_TAB_ID },
      view.Panel,
    )
  }
  try {
    const slots = asRecord(target.slots)
    const inject = slots.inject
    const slotDisposer =
      typeof inject === 'function'
        ? (inject as (name: string, fn: () => unknown) => unknown).call(
            slots,
            'sidebar.right.pane.tab',
            registerSlot,
          )
        : registerSlot()
    pushDisposer(disposers, slotDisposer)
  } catch {}
}

/** Discover the panel through the real status endpoint before registering the native tab and slot. */
export function attachModelingTasksView(
  ctx: unknown,
  React: ReactLike,
  connection: ModelingReadClientConnection,
  profile: string | (() => string),
  options: ModelingTasksOptions = {},
): () => void {
  const target = asRecord(ctx)
  let disposed = false
  const disposers: Array<() => unknown> = []
  const abort = typeof AbortController === 'function' ? new AbortController() : null
  const detach = (): void => {
    if (disposed) return
    disposed = true
    try {
      abort?.abort()
    } catch {}
    while (disposers.length > 0) {
      const dispose = disposers.pop()
      try {
        dispose?.()
      } catch {}
    }
  }
  void callModelingRead<ModelingReadStatusValue>(connection, 'status', {}, abort?.signal).then(
    (result) => {
      if (disposed || !result.ok || !isEnabledStatus(result.value)) return
      registerModelingTasks(target, React, connection, profile, options, disposers)
    },
  )
  return detach
}
