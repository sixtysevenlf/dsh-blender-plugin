import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { ReactLike } from '../../../src/surfaces/web/context.js'
import { createData } from '../../../src/surfaces/web/data.js'
import {
  bindPortConfig,
  PortConfigSectionView,
  usePortConfigCore,
  type PortConfigCore,
  type PortConfigView,
} from '../../../src/surfaces/web/settings/port.js'
import {
  confirmationMessage,
  occupancySummary,
  portFailureText,
  portLockText,
  portSourceLabel,
  parsePortSetResponse,
  recoverySummary,
  type PortStateValue,
} from '../../../src/surfaces/web/settings/port-core.js'

interface Hooks {
  react: ReactLike
  states: unknown[]
  effects: Array<() => unknown>
}

function makeHooks(): Hooks {
  const states: unknown[] = []
  const effects: Array<() => unknown> = []
  let index = 0
  const react = {
    createElement: () => null,
    useState: (initial: unknown) => {
      const slot = index++
      if (!(slot in states)) {
        states[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      }
      return [
        states[slot],
        (next: unknown) => {
          states[slot] =
            typeof next === 'function' ? (next as (prev: unknown) => unknown)(states[slot]) : next
        },
      ]
    },
    useEffect: (fn: () => unknown) => {
      effects.push(fn)
    },
    useRef: (value: unknown) => ({ current: value }),
  }
  return { react: react as unknown as ReactLike, states, effects }
}

function stateValue(overrides: Partial<PortStateValue> = {}): PortStateValue {
  return {
    effectivePort: 52001,
    source: 'profile_config',
    locked: false,
    gateway: { status: 'ready', port: 52001, hostId: 'host-1' },
    occupancy: {
      revision: 'r5',
      generatedAt: 100,
      sessions: [],
      categories: [],
      counts: { userGui: 0, virtualGui: 0, activePy: 0 },
      starting: { count: 0 },
      canConfirm: false,
      blocking: [],
    },
    ...overrides,
  }
}

function userOccupancy(revision = 'r5', activePy = false) {
  const sessions = [
    {
      sessionId: 'user-gui:u1',
      kind: 'user-gui',
      status: 'ready',
      instanceId: 'inst-1',
      activePy: activePy ? { holder: {}, startedAt: 3 } : null,
      liveness: 'alive',
    },
  ]
  return {
    revision,
    generatedAt: 100,
    sessions,
    categories: activePy ? ['user-gui', 'active-py'] : ['user-gui'],
    counts: { userGui: 1, virtualGui: 0, activePy: activePy ? 1 : 0 },
    starting: { count: 0 },
    canConfirm: !activePy,
    blocking: activePy ? [{ sessionId: 'user-gui:u1', kind: 'user-gui', reason: 'active_py' }] : [],
  }
}

function makeElementReact(): {
  react: ReactLike
  roots: Array<{ type: unknown; props: Record<string, unknown>; children: unknown[] }>
} {
  const roots: Array<{ type: unknown; props: Record<string, unknown>; children: unknown[] }> = []
  const react = {
    createElement: (
      type: unknown,
      props: Record<string, unknown> | null,
      ...children: unknown[]
    ) => {
      const element = { type, props: props ?? {}, children }
      roots.push(element)
      return element
    },
    useState: () => [null, () => {}],
    useEffect: () => {},
    useRef: (value: unknown) => ({ current: value }),
  }
  return { react: react as unknown as ReactLike, roots }
}

function collectText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(collectText).join(' ')
  if (node && typeof node === 'object') {
    const obj = node as { children?: unknown[] }
    return (obj.children ?? []).map(collectText).join(' ')
  }
  return ''
}

function findElements(
  node: unknown,
  predicate: (el: {
    type: unknown
    props: Record<string, unknown>
    children: unknown[]
  }) => boolean,
): Array<{ type: unknown; props: Record<string, unknown>; children: unknown[] }> {
  const found: Array<{ type: unknown; props: Record<string, unknown>; children: unknown[] }> = []
  function walk(value: unknown) {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    const el = value as { type?: unknown; props?: Record<string, unknown>; children?: unknown[] }
    if (el.props && Array.isArray(el.children)) {
      const candidate = {
        type: el.type,
        props: el.props,
        children: el.children,
      }
      if (predicate(candidate)) found.push(candidate)
      for (const child of el.children) walk(child)
    }
  }
  walk(node)
  return found
}

function seededCore(view: PortConfigView): PortConfigCore {
  return {
    view,
    setView: () => {},
    aliveRef: { current: true },
    load: async () => {},
    submit: async () => {},
    confirm: async () => {},
    cancel: () => {},
    setInput: () => {},
  }
}

function renderView(view: PortConfigView) {
  const el = makeElementReact()
  bindPortConfig(el.react, createData())
  const root = PortConfigSectionView({ core: seededCore(view) })
  return { root, text: collectText(root), elements: findElements(root, () => true) }
}

describe('port config pure helpers', () => {
  it('formats source, lock, occupancy and confirmation copy', () => {
    expect(portSourceLabel('profile_config')).toContain('profile')
    expect(portSourceLabel('env')).toContain('DSH_BLENDER_GATEWAY_PORT')
    expect(portSourceLabel('unknown')).toBe('未知来源')
    expect(portLockText(true)).toContain('已锁定')
    expect(portLockText(false)).toContain('当前 profile')
    expect(occupancySummary({})).toBe('暂无占用信息')
    expect(occupancySummary(userOccupancy('r5'))).toContain('user-gui 1')
    expect(occupancySummary(userOccupancy('r5'))).toContain('user-gui:u1')
    expect(occupancySummary({ ...userOccupancy('r5', true), starting: { count: 2 } })).toContain(
      'activePy',
    )
    expect(occupancySummary({ ...userOccupancy('r5', true), starting: { count: 2 } })).toContain(
      'starting 2',
    )
    expect(occupancySummary(userOccupancy('r5', true))).toContain('阻塞：active_py')
    const message = confirmationMessage(userOccupancy('r5'))
    expect(message).toContain('headless')
    expect(message).toContain('vision')
    expect(message).toContain('不会自动恢复')
  })

  it('renders switch_failed recovery with stopped sessions and follow-up, never claiming sessions restored', () => {
    const recovery = {
      oldGatewayRestored: true,
      newGatewayStopped: true,
      configRestored: true,
      sharedEntryRestored: true,
      gatewayAvailable: true,
      activePort: 52001,
      effectivePort: 52001,
      stoppedSessionIds: ['user-gui:u1', 'virtual-gui:v1'],
      sessionsRestored: false,
      sessionsRestorable: false,
      sessionFollowUp: 'mixed',
    }
    const text = recoverySummary(recovery)
    expect(text).toContain('user-gui:u1')
    expect(text).toContain('virtual-gui:v1')
    expect(text).toContain('不会自动恢复')
    expect(text).toContain('会话恢复状态：未恢复')
    expect(text).toContain('请重新附着 user-gui 并重新启动 virtual-gui')
    expect(text).toContain('配置回滚：成功')
    expect(text).toContain('Gateway 可用：是（端口 52001）')
    expect(text).not.toContain('会话已恢复')
    expect(
      portFailureText({
        code: 'switch_failed',
        message: 'switch failed',
        details: { failedStage: 'stop_sessions', retryable: true, recovery },
      }),
    ).toContain('失败阶段：stop_sessions')
    expect(
      portFailureText({
        code: 'port_locked',
        message: 'locked',
        details: { effectivePort: 52001, source: 'env', locked: true },
      }),
    ).toContain('DSH_BLENDER_GATEWAY_PORT')
    expect(
      portFailureText({
        code: 'switch_blocked',
        message: 'blocked',
        details: { ...userOccupancy('r5', true) },
      }),
    ).toContain('active_py')
  })

  it('parses set confirmation and invalid success shapes', () => {
    const confirmation = parsePortSetResponse(
      {
        ok: false,
        status: 0,
        body: null,
        error: 'needs confirm',
        errorCode: 'confirmation_required',
        details: userOccupancy('r9') as unknown as Record<string, unknown>,
      },
      52002,
    )
    expect(confirmation).toMatchObject({
      kind: 'confirmation',
      port: 52002,
      revision: 'r9',
      occupancy: { revision: 'r9', canConfirm: true },
    })
    const invalid = parsePortSetResponse(
      { ok: true, status: 200, body: { effectivePort: 52002 }, error: null },
      52002,
    )
    expect(invalid).toMatchObject({ kind: 'failure', failure: { code: 'invalid_response' } })
  })
})

describe('port config core and view', () => {
  it('loads state, asks for confirmation, confirms with the same revision, and updates on success', async () => {
    const data = createData()
    const calls: Array<Record<string, unknown>> = []
    data.setPresenceRpc(async (_channel, endpoint, payload) => {
      expect(endpoint).toBe('web')
      const body = payload as Record<string, unknown>
      calls.push(body)
      if (body.op === 'gateway-port-get') return { ok: true, value: stateValue() }
      if (body.op === 'gateway-port-set' && body.confirm !== true) {
        return {
          ok: false,
          error: {
            code: 'confirmation_required',
            message: 'confirm needed',
            details: userOccupancy('r5'),
          },
        }
      }
      return {
        ok: true,
        value: {
          ...stateValue({
            effectivePort: 52002,
            gateway: { status: 'ready', port: 52002, hostId: 'host-1' },
          }),
          switched: true,
          previousPort: 52001,
        },
      }
    })
    const hooks = makeHooks()
    bindPortConfig(hooks.react, data)
    const core = usePortConfigCore()
    await core.load(true)
    expect(core.view.state?.effectivePort).toBe(52001)
    expect(core.view.input).toBe('52001')
    expect(core.view.rpcAvailable).toBe(true)

    core.setInput('52002')
    await core.submit()
    expect(calls).toHaveLength(2)
    expect(calls[1]).toMatchObject({ op: 'gateway-port-set', port: 52002 })
    expect(core.view.confirmation).toMatchObject({ port: 52002, revision: 'r5' })
    expect(core.view.error).toBeNull()
    expect(core.view.notice).toBeNull()
    expect(core.view.state?.effectivePort).toBe(52001)

    await core.confirm()
    expect(calls).toHaveLength(3)
    expect(calls[2]).toMatchObject({
      op: 'gateway-port-set',
      port: 52002,
      confirm: true,
      revision: 'r5',
    })
    expect(core.view.state?.effectivePort).toBe(52002)
    expect(core.view.notice).toContain('已切换为 52002')
    expect(core.view.confirmation).toBeNull()
    expect(core.view.error).toBeNull()
  })

  it('cancel clears confirmation without any RPC and keeps the effective port unchanged', async () => {
    const data = createData()
    const calls: Array<Record<string, unknown>> = []
    data.setPresenceRpc(async (_channel, _endpoint, payload) => {
      const body = payload as Record<string, unknown>
      calls.push(body)
      if (body.op === 'gateway-port-get') return { ok: true, value: stateValue() }
      return {
        ok: false,
        error: {
          code: 'confirmation_required',
          message: 'confirm needed',
          details: userOccupancy('r5'),
        },
      }
    })
    const hooks = makeHooks()
    bindPortConfig(hooks.react, data)
    const core = usePortConfigCore()
    await core.load(true)
    core.setInput('52002')
    await core.submit()
    expect(core.view.confirmation).not.toBeNull()
    const before = calls.length
    core.cancel()
    expect(calls.length).toBe(before)
    expect(core.view.confirmation).toBeNull()
    expect(core.view.state?.effectivePort).toBe(52001)
    expect(core.view.notice).toContain('已取消')
  })

  it('shows switch_failed recovery details and refreshes get on failure without masking downgrade', async () => {
    const data = createData()
    const calls: string[] = []
    let getCount = 0
    data.setPresenceRpc(async (_channel, _endpoint, payload) => {
      const body = payload as Record<string, unknown>
      const op = String(body.op)
      calls.push(op)
      if (op === 'gateway-port-get') {
        getCount += 1
        if (getCount === 1) return { ok: true, value: stateValue() }
        return {
          ok: false,
          error: {
            code: 'gateway_unreachable',
            message: 'Gateway 不可达',
            details: { operation: 'gateway-port-get', targetPort: null, cause: 'down' },
          },
        }
      }
      return {
        ok: false,
        error: {
          code: 'switch_failed',
          message: 'switch failed',
          details: {
            failedStage: 'stop_sessions',
            retryable: true,
            recovery: {
              oldGatewayRestored: true,
              newGatewayStopped: true,
              configRestored: true,
              sharedEntryRestored: true,
              gatewayAvailable: true,
              activePort: 52001,
              effectivePort: 52001,
              stoppedSessionIds: ['user-gui:u1'],
              sessionsRestored: false,
              sessionsRestorable: false,
              sessionFollowUp: 'reattach_user_gui',
            },
          },
        },
      }
    })
    const hooks = makeHooks()
    bindPortConfig(hooks.react, data)
    const core = usePortConfigCore()
    await core.load(true)
    core.setInput('52002')
    await core.submit()
    await Promise.resolve()
    expect(calls).toEqual(['gateway-port-get', 'gateway-port-set', 'gateway-port-get'])
    expect(core.view.error?.code).toBe('switch_failed')
    expect(core.view.notice).toBeNull()
    // Refresh failed: old success state is cleared rather than masking downgrade.
    expect(core.view.state).toBeNull()
    const text = portFailureText(core.view.error!)
    expect(text).toContain('user-gui:u1')
    expect(text).toContain('不会自动恢复')
    expect(text).toContain('会话恢复状态：未恢复')
  })

  it('refreshes occupancy on confirmation_stale and local validation rejects invalid ports', async () => {
    const data = createData()
    let getCount = 0
    data.setPresenceRpc(async (_channel, _endpoint, payload) => {
      const body = payload as Record<string, unknown>
      if (body.op === 'gateway-port-get') {
        getCount += 1
        return {
          ok: true,
          value: stateValue({
            occupancy:
              getCount === 1
                ? { ...userOccupancy('r1') }
                : { ...userOccupancy('r2'), canConfirm: false, sessions: [] },
          }) as unknown as Record<string, unknown>,
        }
      }
      return {
        ok: false,
        error: {
          code: 'confirmation_stale',
          message: 'stale',
          details: { ...userOccupancy('r2') },
        },
      }
    })
    const hooks = makeHooks()
    bindPortConfig(hooks.react, data)
    const core = usePortConfigCore()
    await core.load(true)
    core.setInput('not-a-port')
    await core.submit()
    expect(core.view.error?.code).toBe('invalid_params')
    expect(core.view.error?.message).toContain('1–65535')
    core.setInput('52002')
    await core.submit()
    await Promise.resolve()
    expect(core.view.error?.code).toBe('confirmation_stale')
    expect(core.view.state?.occupancy?.revision).toBe('r2')
    expect(getCount).toBe(2)
  })

  it('disables the UI when the bound DSH RPC is unavailable and never reports saved', async () => {
    const data = createData()
    const hooks = makeHooks()
    bindPortConfig(hooks.react, data)
    const core = usePortConfigCore()
    await core.load(true)
    expect(core.view.rpcAvailable).toBe(false)
    expect(core.view.state).toBeNull()
    expect(core.view.error?.code).toBe('rpc_unavailable')
    await core.submit()
    expect(core.view.notice).toBeNull()
    expect(core.view.error?.code).toBe('rpc_unavailable')
    const rendered = renderView(core.view)
    expect(rendered.text).toContain('端口配置已禁用（不会保存）')
    const inputs = rendered.elements.filter((el) => el.type === 'input')
    expect(inputs).toHaveLength(1)
    expect(inputs[0].props.disabled).toBe(true)
    const buttons = rendered.elements.filter((el) => typeof el.type === 'function')
    expect(buttons.length).toBeGreaterThan(0)
    expect(
      buttons
        .filter((el) => el.children.some((c) => c === '切换端口' || c === '刷新状态'))
        .every((el) => el.props.disabled === true),
    ).toBe(true)
  })

  it('renders locked state, confirmation buttons, and failure recovery details', () => {
    const locked = renderView({
      loading: false,
      rpcAvailable: true,
      busy: false,
      state: stateValue({ source: 'env', locked: true }),
      error: null,
      notice: null,
      confirmation: null,
      input: '52001',
    })
    expect(locked.text).toContain('DSH_BLENDER_GATEWAY_PORT')
    expect(locked.text).toContain('已锁定')
    expect(locked.elements.find((el) => el.type === 'input')?.props.disabled).toBe(true)

    const confirmation = renderView({
      loading: false,
      rpcAvailable: true,
      busy: false,
      state: stateValue(),
      error: null,
      notice: null,
      confirmation: {
        port: 52002,
        revision: 'r5',
        occupancy: userOccupancy('r5') as any,
        message: confirmationMessage(userOccupancy('r5')),
      },
      input: '52002',
    })
    expect(confirmation.text).toContain('确认切换并停止会话')
    expect(confirmation.text).toContain('取消')
    expect(confirmation.text).toContain('headless')
    expect(confirmation.elements.find((el) => el.type === 'input')?.props.disabled).toBe(true)

    const failure = renderView({
      loading: false,
      rpcAvailable: true,
      busy: false,
      state: null,
      error: {
        code: 'switch_failed',
        message: 'switch failed',
        details: {
          failedStage: 'activate_new_gateway',
          recovery: {
            oldGatewayRestored: true,
            newGatewayStopped: true,
            configRestored: true,
            sharedEntryRestored: true,
            gatewayAvailable: true,
            activePort: 52001,
            effectivePort: 52001,
            stoppedSessionIds: ['user-gui:u1'],
            sessionsRestored: false,
            sessionsRestorable: false,
            sessionFollowUp: 'reattach_user_gui',
          },
        },
      },
      notice: null,
      confirmation: null,
      input: '',
    })
    expect(failure.text).toContain('activate_new_gateway')
    expect(failure.text).toContain('user-gui:u1')
    expect(failure.text).toContain('不会自动恢复')
    expect(failure.text).not.toContain('已切换为')
  })

  it('browser port UI and transport contain no Gateway port hardcoding or direct fetch', () => {
    const files = [
      'src/surfaces/web/settings/port-core.ts',
      'src/surfaces/web/settings/port.ts',
      'src/surfaces/web/data/transport.ts',
    ]
    for (const rel of files) {
      const source = fs.readFileSync(path.join(process.cwd(), rel), 'utf8')
      expect(source, rel).not.toMatch(
        /127\.0\.0\.1|localhost|DEFAULT_BACKEND|LS_BACKEND_KEY|__DSH_BLENDER_BACKEND__|39877|29877|9877/,
      )
      expect(source, rel).not.toMatch(/\bfetch\s*\(/)
    }
    const core = fs.readFileSync(
      path.join(process.cwd(), 'src/surfaces/web/settings/port-core.ts'),
      'utf8',
    )
    expect(core).toContain("data.webRpc('gateway-port-get')")
    expect(core).toContain("data.webRpc('gateway-port-set', payload)")
  })
})
