import type { ModelingReadClientConnection } from '../host-read-transport-contract.js'
import { TaskViewController, type TaskViewControllerOptions } from './controller.js'
import {
  deliveryGateRow,
  deliveryStatusColors,
  evidenceRows,
  flattenTaskTree,
  formatTaskTime,
  initialTaskViewState,
  nodeAcceptanceText,
  nodeBlockerText,
  nodeDeliveryGapText,
  nodeGoalText,
  nodeReopenText,
  phaseLabel,
  reopenEventRows,
  safeText,
  staleReasonsText,
  summaryText,
  taskStatusColors,
  taskStatusLabel,
  type EvidenceRow,
  type FlatTaskNode,
  type ReopenEventRow,
  type TaskViewState,
} from './state.js'

export interface TaskReact {
  createElement: (
    type: unknown,
    props: Record<string, unknown> | null,
    ...children: unknown[]
  ) => unknown
  useState: (initial: unknown) => [unknown, (next: unknown) => void]
  useEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => void
  useRef: (initial: unknown) => { current: unknown }
}

export interface TaskPanelOptions {
  connection: ModelingReadClientConnection
  profileKey?: string
  profileOf?: () => string
  now?: () => number
  timers?: TaskViewControllerOptions['timers']
  pollWaitMs?: number
  reconnectBaseMs?: number
  reconnectMaxMs?: number
  minPollGapMs?: number
}

const rootStyle: Record<string, unknown> = {
  padding: '12px 12px 16px',
  width: '100%',
  boxSizing: 'border-box',
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  fontSize: 12,
  lineHeight: 1.45,
  color: 'var(--dsh-text-primary, inherit)',
  overflowWrap: 'anywhere',
  wordBreak: 'break-word',
}
const headerStyle: Record<string, unknown> = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 6,
  minWidth: 0,
}
const titleStyle: Record<string, unknown> = {
  margin: 0,
  fontSize: 14,
  fontWeight: 600,
  minWidth: 0,
  overflowWrap: 'anywhere',
}
const badgeStyle: Record<string, unknown> = {
  display: 'inline-block',
  padding: '1px 6px',
  borderRadius: 999,
  border: '1px solid var(--dsh-border, rgba(127,127,127,.25))',
  color: 'var(--dsh-text-secondary, #888)',
  fontSize: 10,
  whiteSpace: 'nowrap',
}
const secondaryText: Record<string, unknown> = {
  margin: 0,
  fontSize: 11,
  color: 'var(--dsh-text-secondary, #888)',
  minWidth: 0,
  overflowWrap: 'anywhere',
  wordBreak: 'break-word',
}
const bannerStyle: Record<string, unknown> = {
  padding: '8px 10px',
  borderRadius: 6,
  fontSize: 11,
  color: '#9a6700',
  background: 'rgba(210,153,34,.12)',
  border: '1px solid rgba(210,153,34,.35)',
  overflowWrap: 'anywhere',
}
const errorBannerStyle: Record<string, unknown> = {
  ...bannerStyle,
  color: '#cf222e',
  background: 'rgba(207,34,46,.08)',
  border: '1px solid rgba(207,34,46,.3)',
}
const treeStyle: Record<string, unknown> = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  minWidth: 0,
}
const evidenceStyle: Record<string, unknown> = {
  margin: 0,
  padding: '4px 6px',
  borderRadius: 4,
  background: 'var(--dsh-surface-secondary, rgba(127,127,127,.06))',
  fontSize: 11,
  color: 'var(--dsh-text-secondary, #888)',
  minWidth: 0,
  overflowWrap: 'anywhere',
  wordBreak: 'break-word',
}
const deliveryGateStyle: Record<string, unknown> = {
  display: 'flex',
  flexDirection: 'column',
  gap: 3,
  padding: '6px 8px',
  borderRadius: 6,
  border: '1px solid var(--dsh-border, rgba(127,127,127,.25))',
  minWidth: 0,
  overflowWrap: 'anywhere',
  wordBreak: 'break-word',
}

function renderBadge(React: TaskReact, text: string, style?: Record<string, unknown>): unknown {
  return React.createElement(
    'span',
    { style: { ...badgeStyle, ...(style || {}) } },
    safeText(text, 40),
  )
}

function renderHeader(React: TaskReact, view: TaskViewState): unknown {
  return React.createElement(
    'div',
    { style: headerStyle },
    React.createElement('h2', { style: titleStyle }, '建模任务'),
    renderBadge(React, '只读'),
    renderBadge(React, phaseLabel(view.phase)),
    React.createElement(
      'span',
      { style: secondaryText },
      '最后成功：' + formatTaskTime(view.lastSuccessAt),
    ),
  )
}

function renderBanner(React: TaskReact, view: TaskViewState): unknown {
  const error = safeText(view.error, 240) || '建模只读连接不可用'
  const stale =
    view.snapshot !== null ? '；显示上次成功快照（' + formatTaskTime(view.lastSuccessAt) + '）' : ''
  const message =
    view.phase === 'reconnecting'
      ? '暂不可用 · 正在重新连接…：' + error + stale
      : '暂不可用：' + error + stale
  return React.createElement(
    'div',
    {
      'data-modeling-tasks': 'status',
      style: view.phase === 'unavailable' ? errorBannerStyle : bannerStyle,
    },
    message,
  )
}

function renderSummary(React: TaskReact, snapshot: unknown): unknown {
  return React.createElement(
    'p',
    { style: { ...secondaryText, color: 'var(--dsh-text-primary, inherit)' } },
    summaryText(snapshot),
  )
}

function renderDeliveryGate(React: TaskReact, view: TaskViewState): unknown {
  const gate = deliveryGateRow(view.snapshot)
  if (!gate) return null
  const live = view.phase === 'live'
  const label = live
    ? gate.statusLabel + (gate.status === 'released' && !gate.clean ? ' · 未洁净' : '')
    : '上次记录 · ' + gate.statusLabel
  const colors = live
    ? deliveryStatusColors(gate.status, gate.clean)
    : { color: '#6e7781', background: 'rgba(110,119,129,.12)' }
  const meta = live
    ? '上次真实核验记录 · 任务完成不等于最终通过'
    : '离线快照：仅为上次真实核验记录，不代表当前放行'
  const children: unknown[] = [
    React.createElement(
      'div',
      { key: 'head', style: { ...headerStyle, gap: 5 } },
      React.createElement('span', { key: 'label', style: { fontWeight: 600 } }, '交付门'),
      renderBadge(React, label, colors),
    ),
    React.createElement('p', { key: 'meta', style: secondaryText }, meta + ' · ' + gate.counts),
  ]
  if (gate.reasons) {
    children.push(
      React.createElement(
        'p',
        {
          key: 'reasons',
          style: {
            ...secondaryText,
            color:
              live && gate.status === 'blocked' ? '#cf222e' : 'var(--dsh-text-secondary, #888)',
          },
        },
        '原因：' + gate.reasons,
      ),
    )
  }
  return React.createElement(
    'div',
    { 'data-modeling-tasks': 'delivery-gate', style: deliveryGateStyle },
    ...children,
  )
}

function renderNote(React: TaskReact, kind: string, text: string): unknown {
  return React.createElement(
    'p',
    { 'data-modeling-tasks': kind, style: secondaryText },
    safeText(text, 400),
  )
}

function evidenceLine(row: EvidenceRow): string {
  const parts = ['证据 ' + row.kind + (row.ref ? ' ' + row.ref : '')]
  parts.push(row.fresh ? '新鲜' : '已过期')
  parts.push('提交者 ' + row.owner)
  if (row.staleReasons) parts.push(row.staleReasons)
  if (row.coverage) parts.push('覆盖 ' + row.coverage)
  if (row.ruleVersion) parts.push('规则 ' + row.ruleVersion)
  if (row.acceptanceVersion) parts.push('验收 v' + row.acceptanceVersion)
  return parts.join(' · ')
}

function renderEvidence(React: TaskReact, node: Record<string, unknown>): unknown[] {
  return evidenceRows(node).map((row, index) =>
    React.createElement('p', { key: 'evidence-' + index, style: evidenceStyle }, evidenceLine(row)),
  )
}

function renderNodeDetails(
  React: TaskReact,
  node: Record<string, unknown>,
  live: boolean,
): unknown[] {
  const details: unknown[] = []
  const goal = nodeGoalText(node)
  if (goal)
    details.push(React.createElement('p', { key: 'goal', style: secondaryText }, '目标：' + goal))
  details.push(
    React.createElement(
      'p',
      { key: 'acceptance', style: secondaryText },
      '验收：' + nodeAcceptanceText(node),
    ),
  )
  const blocker = nodeBlockerText(node)
  if (blocker) {
    details.push(
      React.createElement(
        'p',
        { key: 'blocker', style: { ...secondaryText, color: '#cf222e' } },
        blocker,
      ),
    )
  }
  const delivery = nodeDeliveryGapText(node, live)
  if (delivery) {
    details.push(
      React.createElement(
        'p',
        { key: 'delivery', 'data-modeling-tasks': 'delivery', style: secondaryText },
        delivery,
      ),
    )
  }
  const stale = staleReasonsText(node.staleReasons)
  if (stale) {
    details.push(
      React.createElement('p', { key: 'stale', style: secondaryText }, '状态原因：' + stale),
    )
  }
  const reopened = nodeReopenText(node)
  if (reopened) {
    details.push(React.createElement('p', { key: 'reopened', style: secondaryText }, reopened))
  }
  const progress = node.progress
  if (typeof progress === 'object' && progress !== null && !Array.isArray(progress)) {
    const record = progress as Record<string, unknown>
    const note = safeText(record.note, 200)
    if (note) {
      const percent =
        typeof record.percent === 'number' && Number.isFinite(record.percent)
          ? ' (' + record.percent + '%)'
          : ''
      details.push(
        React.createElement(
          'p',
          { key: 'progress', style: secondaryText },
          '进度：' + note + percent,
        ),
      )
    }
  }
  details.push(...renderEvidence(React, node))
  return details
}

function renderNode(React: TaskReact, row: FlatTaskNode, index: number, live: boolean): unknown {
  const node = row.node
  const title = safeText(node.title, 200) || safeText(node.id, 80) || '未命名任务'
  const colors = taskStatusColors(node.status)
  const headerChildren: unknown[] = [
    React.createElement('span', { key: 'title', style: { fontWeight: 600, minWidth: 0 } }, title),
    renderBadge(React, taskStatusLabel(node.status), colors),
  ]
  if (node.staleDone === true) headerChildren.push(renderBadge(React, '已过期'))
  if (node.blocked === true) headerChildren.push(renderBadge(React, '阻塞'))
  if (node.needsRecovery === true) headerChildren.push(renderBadge(React, '待恢复'))
  if (node.required === false) headerChildren.push(renderBadge(React, '可选'))
  return React.createElement(
    'div',
    {
      key: 'node-' + index,
      'data-modeling-task-node': safeText(node.id, 80),
      style: {
        marginLeft: row.depth * 12,
        paddingLeft: 8,
        borderLeft: '2px solid var(--dsh-border, rgba(127,127,127,.25))',
        display: 'flex',
        flexDirection: 'column',
        gap: 3,
        minWidth: 0,
      },
    },
    React.createElement('div', { style: { ...headerStyle, gap: 5 } }, ...headerChildren),
    ...renderNodeDetails(React, node, live),
  )
}

function renderTree(React: TaskReact, flat: FlatTaskNode[], live: boolean): unknown {
  return React.createElement(
    'div',
    { 'data-modeling-tasks': 'tree', style: treeStyle },
    ...flat.map((row, index) => renderNode(React, row, index, live)),
  )
}

function renderReopenEvents(React: TaskReact, rows: ReopenEventRow[]): unknown {
  return React.createElement(
    'div',
    {
      'data-modeling-tasks': 'reopened',
      style: { display: 'flex', flexDirection: 'column', gap: 4 },
    },
    React.createElement('h3', { style: { ...titleStyle, fontSize: 12 } }, '重开记录'),
    ...rows.map((row, index) =>
      React.createElement(
        'p',
        { key: 'reopen-' + index, style: secondaryText },
        '#' +
          row.seq +
          (row.taskId ? ' 任务 ' + row.taskId + ' · ' : ' ') +
          '已重开' +
          (row.reason ? '：' + row.reason : '') +
          ' · ' +
          row.actor,
      ),
    ),
  )
}

function renderPanel(React: TaskReact, view: TaskViewState): unknown {
  const children: unknown[] = [renderHeader(React, view)]
  if (view.phase === 'unavailable' || view.phase === 'reconnecting') {
    children.push(renderBanner(React, view))
  }
  if (view.snapshot) {
    children.push(renderSummary(React, view.snapshot))
    const gate = renderDeliveryGate(React, view)
    if (gate !== null) children.push(gate)
    const flat = flattenTaskTree(view.snapshot.tree)
    if (flat.length === 0) {
      children.push(
        renderNote(
          React,
          'empty',
          '当前会话还没有建模任务记录。使用建模任务工具创建后，这里会显示只读进度。',
        ),
      )
    } else {
      children.push(renderTree(React, flat, view.phase === 'live'))
    }
    const reopenRows = reopenEventRows(view.snapshot.events)
    if (reopenRows.length > 0) children.push(renderReopenEvents(React, reopenRows))
  } else if (view.phase === 'loading') {
    children.push(renderNote(React, 'loading', '正在读取当前会话的建模任务…'))
  }
  return React.createElement(
    'div',
    { 'data-modeling-tasks': 'view', style: rootStyle },
    ...children,
  )
}

/** Factory for the read-only modeling task panel; React is supplied by the client entry. */
export function createModelingTaskPanel(
  React: TaskReact,
  options: TaskPanelOptions,
): {
  Panel: (props: Record<string, unknown>) => unknown
  Icon: (props: Record<string, unknown>) => unknown
} {
  function Icon(props: Record<string, unknown>): unknown {
    const size = typeof props.size === 'number' ? props.size : 18
    return React.createElement(
      'svg',
      { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
      React.createElement('path', {
        d: 'M 5 6.5 h 14 v 11 H 5 z',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinejoin: 'round',
      }),
      React.createElement('path', {
        d: 'M 8 10 l 1.5 1.5 L 12 9 M 8 14 h 8',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }),
    )
  }

  function Panel(props: Record<string, unknown>): unknown {
    const sessionId =
      typeof props?.sessionId === 'string' && props.sessionId.length > 0 ? props.sessionId : null
    const profileKey = options.profileOf ? options.profileOf() : (options.profileKey ?? '')
    const initial = { ...initialTaskViewState(profileKey), sessionId }
    const [view, setView] = React.useState(initial) as [
      TaskViewState,
      (next: TaskViewState) => void,
    ]
    React.useEffect(() => {
      if (!sessionId) {
        setView({
          ...initialTaskViewState(profileKey),
          sessionId: null,
          phase: 'unavailable',
          error: '当前会话不可用',
        })
        return undefined
      }
      const controller = new TaskViewController({
        connection: options.connection,
        profileKey,
        now: options.now,
        timers: options.timers,
        pollWaitMs: options.pollWaitMs,
        reconnectBaseMs: options.reconnectBaseMs,
        reconnectMaxMs: options.reconnectMaxMs,
        minPollGapMs: options.minPollGapMs,
      })
      const unsubscribe = controller.subscribe(setView)
      controller.start(sessionId, profileKey)
      setView(controller.getState())
      return () => {
        unsubscribe()
        controller.stop()
      }
    }, [sessionId, profileKey])
    const visible: TaskViewState =
      view.sessionId === sessionId && view.profileKey === profileKey
        ? view
        : {
            ...initialTaskViewState(profileKey),
            sessionId,
            phase: sessionId ? 'loading' : 'unavailable',
            error: sessionId ? null : '当前会话不可用',
          }
    return renderPanel(React, visible)
  }
  return { Panel, Icon }
}
