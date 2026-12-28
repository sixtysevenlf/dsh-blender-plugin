/** Presence panel: data selectors plus the right-sidebar React view. */
import { asArray, asRecord, text } from '../../contracts/dynamic.js'
import type { PresenceRow, Obj, ReactLike } from './context.js'
import { PRESENCE_POLL_MS, VIRTUAL_GUI_COLOR } from './data.js'
import type { DataApi } from './data.js'
import { showAndReportUiError } from './ui-diagnostics.js'

export { PRESENCE_POLL_MS, VIRTUAL_GUI_COLOR }

type Rpc = (channel: string, endpoint: string, payload: unknown) => Promise<unknown>
type Element = ReturnType<ReactLike['createElement']>

export interface PresenceDeps {
  React: ReactLike
  data: DataApi
  presenceRpc(): Rpc | null
}

interface PresenceView {
  loading: boolean
  error: string | null
  sessions: unknown[]
  virtualGui: ReturnType<typeof virtualGuiCounts>
}

interface PermissionState {
  loaded: boolean
  allowed: boolean
  source: string
  saving: boolean
  error: string | null
}

/** One web module instance; React and the data API are process singletons. */
let React: ReactLike
let api: DataApi
let rpcOf: () => Rpc | null

function showPresenceError(
  action: string,
  message: string,
  source: { response?: unknown; error?: unknown } = {},
  display?: (text: string) => void,
): void {
  showAndReportUiError(api?.uiDiagnostics, {
    view: 'presence',
    action,
    phase: 'rpc',
    message,
    response: source.response,
    error: source.error,
    display,
  })
}

export function formatPresenceTime(ms: unknown): string {
  const value = Number(ms || 0)
  if (!value) return '—'
  try {
    return new Date(value).toLocaleTimeString()
  } catch {
    return '—'
  }
}

export function presenceRowsFromState(body: unknown): PresenceRow[] {
  const presence = asRecord(asRecord(body).presence)
  const rows: PresenceRow[] = []
  for (const rawSession of asArray(presence.sessions)) {
    const session = asRecord(rawSession)
    if (!rawSession || typeof rawSession !== 'object') continue
    for (const rawAgent of asArray(session.agents)) {
      const agent = asRecord(rawAgent)
      if (!rawAgent || typeof rawAgent !== 'object') continue
      const view = asRecord(agent.view)
      rows.push({
        sessionId: text(session.id),
        sessionKind: text(session.kind),
        isVirtualGui: text(session.kind) === 'virtual-gui',
        instanceId: text(session.instanceId),
        shortId: text(agent.shortId),
        id: text(agent.id),
        displayName: text(agent.displayName) || 'agent',
        color: text(agent.color) || '#4C8DFF',
        activity: text(agent.lastActivity || agent.activity),
        lastActivityAt: Number(agent.lastActivityAt || agent.lastSeen || 0),
        viewpoint: view && typeof agent.view === 'object' ? text(view.viewpoint) : '',
        observation: agent.view ? 'current' : 'none',
      })
    }
  }
  return rows
}

export function virtualGuiCounts(body: unknown): {
  total: number
  userGui: number
  virtualGui: number
  enabled: boolean
  ready: boolean
  missing: unknown[]
  reason: string
} {
  const vg = asRecord(asRecord(body).virtualGui)
  const userGui = Number(vg.userGui || 0)
  const virtualGui = Number(vg.virtualGui || 0)
  let total = Number(vg.total || vg.guiConnections || 0)
  if (!total) total = userGui + virtualGui
  let resolvedUserGui = userGui
  if (total && !userGui && !virtualGui) resolvedUserGui = total
  return {
    total,
    userGui: resolvedUserGui,
    virtualGui,
    enabled: vg.enabled !== false,
    ready: vg.ready === true,
    missing: Array.isArray(vg.missingRequired)
      ? vg.missingRequired
      : Array.isArray(vg.missing)
        ? vg.missing
        : [],
    reason: vg.reason ? String(vg.reason) : '',
  }
}

export function planMissing(plan: unknown): boolean {
  return !!plan && asRecord(plan).ok !== true
}

export function requiredPlanIds(capability: unknown): string[] {
  const ids: string[] = []
  for (const raw of asArray(asRecord(capability).prerequisites)) {
    const row = asRecord(raw)
    if (row && row.optional !== true && row.id) ids.push(String(row.id))
  }
  return ids
}

export function missingVirtualGuiPlans(capability: unknown, plans: unknown): unknown[] {
  const missing: unknown[] = []
  const reported = asArray(asRecord(capability).missing).map(String)
  const required = requiredPlanIds(capability)
  for (const plan of asArray(plans)) {
    if (!planMissing(plan)) continue
    const id = text(asRecord(plan).id)
    if (required.length) {
      if (required.indexOf(id) >= 0) missing.push(plan)
      continue
    }
    if (reported.length && reported.indexOf(id) >= 0) missing.push(plan)
  }
  return missing
}

export function virtualGuiCapabilityText(capability: unknown): string {
  if (!capability) return ''
  const c = asRecord(capability)
  if (!c.enabled)
    return '后端能力门未开启（features.virtualGui=' + (text(c.feature) || 'off') + '）'
  if (c.provider_implemented === false) return '当前平台还没有 virtual-gui provider'
  if (c.ready) return '依赖已就绪'
  return text(c.reason) || '依赖尚未就绪'
}

function PresenceDot(props: Obj): Element {
  return React.createElement('span', {
    style: {
      display: 'inline-block',
      width: 8,
      height: 8,
      marginRight: 8,
      borderRadius: 999,
      background: props.color || '#4C8DFF',
      flex: '0 0 auto',
    },
  })
}

function PresencePanelIcon(props: Obj): Element {
  const size = props && props.size ? props.size : 18
  return React.createElement(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
    React.createElement('path', {
      d: 'M 4 8.5h3l1.4-2h7.2l1.4 2h3v9H4z',
      stroke: 'currentColor',
      strokeWidth: 1.8,
      strokeLinejoin: 'round',
    }),
    React.createElement('circle', {
      cx: 12,
      cy: 13,
      r: 3,
      stroke: 'currentColor',
      strokeWidth: 1.8,
    }),
  )
}

function PresenceHeader(props: { rows: PresenceRow[]; virtualGui: PresenceView['virtualGui'] }) {
  const { rows, virtualGui } = props
  return React.createElement(
    'div',
    { style: { display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 12 } },
    React.createElement(
      'h2',
      { style: { margin: 0, fontSize: 15, fontWeight: 600 } },
      'Blender Presence',
    ),
    React.createElement(
      'span',
      { style: { color: 'var(--dsh-text-secondary, #888)', fontSize: 12 } },
      rows.length +
        ' 个 agent · ' +
        virtualGui.total +
        ' 个 GUI Blender' +
        (virtualGui.total
          ? '（user-gui ' + virtualGui.userGui + ' · virtual-gui ' + virtualGui.virtualGui + '）'
          : ''),
    ),
  )
}

function PermissionBox(props: {
  permission: PermissionState
  available: boolean
  onToggle(next: boolean): void
}) {
  const { permission, available, onToggle } = props
  return React.createElement(
    'div',
    {
      style: {
        padding: '10px 0 12px',
        marginBottom: 6,
        borderBottom: '1px solid var(--dsh-border, rgba(127,127,127,.18))',
      },
    },
    React.createElement(
      'label',
      { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' } },
      React.createElement('input', {
        type: 'checkbox',
        checked: permission.allowed,
        disabled: !available || permission.saving,
        onChange: (e: unknown) => onToggle(!!asRecord(asRecord(e).target).checked),
      }),
      React.createElement('span', null, '允许 agent 启动 virtual-gui（本机虚拟 Blender 窗口）'),
    ),
    React.createElement(
      'div',
      {
        style: {
          marginTop: 4,
          marginLeft: 24,
          fontSize: 11,
          color: permission.error ? '#d33' : 'var(--dsh-text-secondary, #888)',
        },
      },
      permission.error
        ? permission.error
        : permission.saving
          ? '正在更新…'
          : available
            ? '默认由插件配置 allowVirtualGui 决定；此开关只影响当前 DSH 进程。'
            : 'DSH 连接服务不可用，开关禁用；默认不允许。',
    ),
  )
}

function AgentRows(props: { rows: PresenceRow[] }) {
  return React.createElement(
    'div',
    null,
    props.rows.map((row, index) =>
      React.createElement(
        'div',
        {
          key: row.id || row.sessionId + ':' + index,
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '10px 0',
            borderBottom: '1px solid var(--dsh-border, rgba(127,127,127,.18))',
          },
        },
        React.createElement(PresenceDot, {
          color: row.isVirtualGui ? VIRTUAL_GUI_COLOR : row.color,
        }),
        React.createElement(
          'div',
          { style: { minWidth: 0, flex: '1 1 auto' } },
          React.createElement(
            'div',
            { style: { fontSize: 13, fontWeight: 500 } },
            (row.shortId ? row.shortId + ' · ' : '') + row.displayName,
          ),
          React.createElement(
            'div',
            { style: { fontSize: 11, color: 'var(--dsh-text-secondary, #888)', marginTop: 2 } },
            (row.viewpoint ? row.viewpoint + ' · ' : '') +
              (row.observation === 'current' ? 'observation current · ' : 'no observation · ') +
              row.activity +
              ' · ' +
              formatPresenceTime(row.lastActivityAt),
          ),
        ),
        React.createElement(
          'div',
          { style: { fontSize: 11, color: 'var(--dsh-text-secondary, #888)' }, title: row.id },
          row.isVirtualGui
            ? React.createElement(
                'span',
                {
                  style: {
                    display: 'inline-block',
                    padding: '1px 6px',
                    marginBottom: 2,
                    borderRadius: 999,
                    color: '#fff',
                    background: VIRTUAL_GUI_COLOR,
                    fontSize: 10,
                  },
                },
                'virtual-gui',
              )
            : null,
          React.createElement(
            'div',
            null,
            row.sessionKind + (row.instanceId ? ' · ' + row.instanceId.slice(0, 8) : ''),
          ),
        ),
      ),
    ),
  )
}

function readPermission(
  alive: () => boolean,
  setPermission: (next: PermissionState) => void,
): void {
  const rpc = rpcOf()
  if (!rpc) {
    showPresenceError('permission-read', 'DSH 连接服务不可用', {}, (text) => {
      setPermission({
        loaded: true,
        allowed: false,
        source: 'config',
        saving: false,
        error: text,
      })
    })
    return
  }
  rpc('/dsh-blender', 'permission', { op: 'status' })
    .then((res) => {
      if (!alive()) return
      const r = asRecord(res)
      const value = asRecord(r.value)
      if (r.ok && r.value) {
        setPermission({
          loaded: true,
          allowed: value.allowed === true,
          source: String(value.source || 'config'),
          saving: false,
          error: null,
        })
        return
      }
      const error = asRecord(r.error)
      showPresenceError(
        'permission-read',
        String(error.message || '无法读取 virtual-gui 授权状态'),
        { response: res },
        (text) =>
          setPermission({
            loaded: true,
            allowed: false,
            source: 'config',
            saving: false,
            error: text,
          }),
      )
    })
    .catch((error: unknown) => {
      if (!alive()) return
      showPresenceError('permission-read', api.errText(error), { error }, (text) =>
        setPermission({
          loaded: true,
          allowed: false,
          source: 'config',
          saving: false,
          error: text,
        }),
      )
    })
}

function usePresenceState(): [PresenceView, (next: PresenceView) => void] {
  const [view, setView] = React.useState<PresenceView>({
    loading: true,
    error: null,
    sessions: [],
    virtualGui: virtualGuiCounts(null),
  })
  React.useEffect(() => {
    let alive = true
    let pollFailed = false
    let failureText: string | null = null
    function load(): void {
      api.webRpc('host-state').then((r) => {
        if (!alive) return
        const body = asRecord(r.body)
        if (!r.ok || !r.body) {
          const message = r.error || 'Gateway 不可达'
          if (!pollFailed) {
            showPresenceError('host-state', message, { response: r }, (text) => {
              failureText = text
              setView({
                loading: false,
                error: text,
                sessions: [],
                virtualGui: virtualGuiCounts(null),
              })
            })
            pollFailed = true
            return
          }
          setView({
            loading: false,
            error: failureText || message,
            sessions: [],
            virtualGui: virtualGuiCounts(null),
          })
          return
        }
        pollFailed = false
        failureText = null
        const presence = asRecord(body.presence)
        setView({
          loading: false,
          error: null,
          sessions: Array.isArray(presence.sessions) ? presence.sessions : [],
          virtualGui: virtualGuiCounts(body),
        })
      })
    }
    load()
    const timer = window.setInterval(load, PRESENCE_POLL_MS)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [])
  return [view, setView]
}

export function BlenderPresencePanel(): Element {
  const [view] = usePresenceState()
  const [permission, setPermission] = React.useState<PermissionState>({
    loaded: false,
    allowed: false,
    source: 'config',
    saving: false,
    error: null,
  })
  React.useEffect(() => {
    let alive = true
    readPermission(
      () => alive,
      (next) => setPermission((prev) => (prev.saving ? prev : next)),
    )
    return () => {
      alive = false
    }
  }, [])
  const rpc = rpcOf()
  function toggle(next: boolean): void {
    const call = rpcOf()
    if (!call || permission.saving) return
    setPermission({ ...permission, saving: true, error: null })
    call('/dsh-blender', 'permission', { op: 'set', allow: next })
      .then((res) => {
        const r = asRecord(res)
        const value = asRecord(r.value)
        if (r.ok && r.value) {
          setPermission({
            loaded: true,
            allowed: value.allowed === true,
            source: String(value.source || 'runtime'),
            saving: false,
            error: null,
          })
          return
        }
        const error = asRecord(r.error)
        showPresenceError(
          'permission-toggle',
          String(error.message || '无法更新 virtual-gui 授权'),
          { response: res },
          (text) => setPermission({ ...permission, saving: false, error: text }),
        )
      })
      .catch((error: unknown) => {
        showPresenceError('permission-toggle', api.errText(error), { error }, (text) =>
          setPermission({ ...permission, saving: false, error: text }),
        )
      })
  }
  const rows = presenceRowsFromState({ presence: { sessions: view.sessions } })
  const children: Element[] = [
    React.createElement(PresenceHeader, { key: 'header', rows, virtualGui: view.virtualGui }),
    React.createElement(PermissionBox, {
      key: 'permission',
      permission,
      available: !!rpc,
      onToggle: toggle,
    }),
  ]
  if (permission.allowed && view.virtualGui.missing.length) {
    children.push(
      React.createElement(
        'div',
        {
          key: 'missing-deps',
          style: {
            color: '#9a6700',
            background: 'rgba(210,153,34,.12)',
            border: '1px solid rgba(210,153,34,.35)',
            borderRadius: 6,
            padding: '8px 10px',
            fontSize: 12,
            marginBottom: 12,
          },
        },
        'virtual-gui 缺少依赖：' +
          view.virtualGui.missing.map(String).join('、') +
          '。到 DSH 设置 → Blender（或 DSH Plugins → 已安装 → dsh-blender-plugin → 配置）安装，或关闭 virtual-gui。',
      ),
    )
  }
  if (view.error) {
    children.push(
      React.createElement(
        'div',
        { key: 'error', style: { color: '#d33', fontSize: 13, marginBottom: 12 } },
        '无法读取 Gateway：' + view.error,
      ),
    )
  }
  if (!rows.length && !view.loading) {
    children.push(
      React.createElement(
        'div',
        { key: 'empty', style: { color: 'var(--dsh-text-secondary, #888)', fontSize: 13 } },
        '暂无 agent 观察记录。运行 blender_see 后，这里会显示它的位置和最近活动。',
      ),
    )
  }
  children.push(React.createElement(AgentRows, { key: 'rows', rows }))
  return React.createElement(
    'div',
    { style: { padding: '14px 16px', width: '100%', boxSizing: 'border-box', minWidth: 0 } },
    children,
  )
}

export interface PresenceApi {
  PresenceDot(props: Obj): Element
  PresencePanelIcon(props: Obj): Element
  BlenderPresencePanel(): Element
}

export function createPresence(deps: PresenceDeps): PresenceApi {
  React = deps.React
  api = deps.data
  rpcOf = deps.presenceRpc
  return { PresenceDot, PresencePanelIcon, BlenderPresencePanel }
}
