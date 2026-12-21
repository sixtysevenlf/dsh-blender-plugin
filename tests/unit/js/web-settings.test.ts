import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactLike } from '../../../src/surfaces/web/context.js'
import { createData } from '../../../src/surfaces/web/data.js'
import {
  bindConfig,
  applyVirtualGuiStatus,
  installOf,
  permissionOf,
  requestVirtualGuiInstall,
  recheckVirtualGuiAfterManual,
  showVirtualGuiError,
  syncVirtualGuiPermission,
  toggleVirtualGuiPermission,
  useVirtualGuiConfigCore,
  type VirtualGuiCore,
  type VirtualGuiView,
} from '../../../src/surfaces/web/settings/config.js'
import {
  ConfigActions,
  ConfigBody,
  ConfigCapabilityStatus,
  ConfigHeader,
  ConfigMissingBanner,
  ConfigPrerequisiteRow,
  ConfigPrerequisites,
  ConfigSwitch,
} from '../../../src/surfaces/web/settings/config-body.js'
import {
  BlenderPluginConfigPage,
  BlenderPluginConfigPanel,
  ConfigInstallModal,
  ConfigPromptActions,
  ConfigPromptDetails,
  ConfigPromptModal,
} from '../../../src/surfaces/web/settings/config-page.js'
import {
  bindShell,
  ConfigButton,
  ConfigModalShell,
  ConfigNotice,
} from '../../../src/surfaces/web/settings/shell.js'
import { createSettings } from '../../../src/surfaces/web/settings/index.js'
import {
  bindDnnCore,
  dnnRpc,
  runDnnAction,
  runDnnRequest,
  setDnnBusy,
  useDnnConfigCore,
  type DnnActions,
  type DnnCore,
} from '../../../src/surfaces/web/settings/dnn-core.js'
import {
  bindDnnFields,
  DnnFeedback,
  DnnField,
  DnnSelect,
  DnnStatusDetails,
} from '../../../src/surfaces/web/settings/dnn-fields.js'
import {
  bindDnnModals,
  DnnDownloadModal,
  DnnProbeModal,
} from '../../../src/surfaces/web/settings/dnn-modals.js'
import { bindDnn, DnnConfigSection } from '../../../src/surfaces/web/settings/dnn.js'

interface FakeElement {
  type: unknown
  props: Record<string, unknown> | null
  children: unknown[]
}

function makeReact(seeds: unknown[] = []): {
  react: ReactLike
  created: FakeElement[]
  effects: Array<() => unknown>
} {
  let stateIndex = 0
  const created: FakeElement[] = []
  const effects: Array<() => unknown> = []
  const react = {
    createElement: (
      type: unknown,
      props: Record<string, unknown> | null,
      ...children: unknown[]
    ) => {
      const element = { type, props, children }
      created.push(element)
      if (typeof type === 'function') {
        return (type as (value: Record<string, unknown>) => unknown)({
          ...(props || {}),
          children: children.length === 1 ? children[0] : children,
        })
      }
      return element
    },
    useState: (initial: unknown) => {
      const index = stateIndex++
      const value =
        index < seeds.length
          ? seeds[index]
          : typeof initial === 'function'
            ? (initial as () => unknown)()
            : initial
      return [value, () => {}]
    },
    useEffect: (fn: () => unknown) => {
      effects.push(fn)
    },
    useRef: (value: unknown) => ({ current: value }),
  }
  return { react: react as unknown as ReactLike, created, effects }
}

const validCandidate = {
  features: { dnn: true },
  vision: {
    python: '',
    venv: '',
    model: 'yolov5n',
    dnn: { backend: 'opencv', device: 'cpu' },
  },
}

function view(overrides: Partial<VirtualGuiView> = {}): VirtualGuiView {
  return {
    loading: false,
    error: null,
    permission: { allowed: true, source: 'config', updatedAt: null },
    capability: { enabled: true, ready: true, prerequisites: [] },
    plans: [],
    install: null,
    ...overrides,
  }
}

function core(overrides: Partial<VirtualGuiCore> = {}): VirtualGuiCore {
  return {
    view: view(),
    setView: (() => {}) as never,
    prompt: null,
    setPrompt: (() => {}) as never,
    busy: false,
    setBusy: (() => {}) as never,
    aliveRef: { current: true },
    pendingEnableRef: { current: false },
    writePermission: async () => ({ allowed: true }),
    loadStatus: async () => {},
    ...overrides,
  }
}

function textOf(element: FakeElement): string {
  const parts: string[] = []
  const walk = (value: unknown): void => {
    if (value === null || value === undefined) return
    if (typeof value === 'string' || typeof value === 'number') {
      parts.push(String(value))
      return
    }
    if (Array.isArray(value)) {
      value.forEach(walk)
      return
    }
    if (typeof value === 'object' && 'children' in value) {
      walk((value as FakeElement).children)
    }
  }
  walk(element)
  return parts.join(' ')
}

let data = createData()

beforeEach(() => {
  const { react } = makeReact()
  data = createData()
  data.setPresenceRpc(async () => ({ ok: true, value: { allowed: true, source: 'config' } }))
  createSettings({ React: react, data })
})

describe('settings shell primitives', () => {
  it('renders buttons in primary and disabled states', () => {
    const { react, created } = makeReact()
    bindShell(react)
    const primary = ConfigButton({ primary: true, children: 'Go' }) as unknown as FakeElement
    expect(primary.type).toBe('button')
    expect(primary.props?.disabled).toBe(false)
    expect((primary.props?.style as Record<string, unknown>).cursor).toBe('pointer')
    const disabled = ConfigButton({ disabled: true }) as unknown as FakeElement
    expect(disabled.props?.disabled).toBe(true)
    expect((disabled.props?.style as Record<string, unknown>).opacity).toBe(0.55)
    expect(created.length).toBe(2)
  })

  it('renders warning and neutral notices plus the summary and modal shell', () => {
    const { react } = makeReact()
    bindShell(react)
    const warning = ConfigNotice({ kind: 'warning', children: 'w' }) as unknown as FakeElement
    expect((warning.props?.style as Record<string, unknown>).color).toBe('#9a6700')
    const neutral = ConfigNotice({ children: 'n' }) as unknown as FakeElement
    expect((neutral.props?.style as Record<string, unknown>).color).toContain(
      '--dsh-text-secondary',
    )
    const shell = ConfigModalShell({ children: 'x' }) as unknown as FakeElement
    expect(shell.type).toBe('div')
    const summary = BlenderPluginConfigPanel({ view: 'summary' }) as unknown as FakeElement
    expect(summary.type).toBe('div')
  })
})

describe('config helpers and state', () => {
  it('normalizes permission and install payloads', () => {
    const fallback = { allowed: false, source: 'config', updatedAt: null }
    expect(permissionOf(null, fallback)).toBe(fallback)
    expect(permissionOf({ allowed: true, source: 'runtime', updatedAt: 5 }, fallback)).toEqual({
      allowed: true,
      source: 'runtime',
      updatedAt: '5',
    })
    expect(permissionOf({ allowed: false }, fallback)).toEqual({
      allowed: false,
      source: 'config',
      updatedAt: null,
    })
    expect(installOf(null)).toBeNull()
    expect(
      installOf({ state: 'installing', label: 'L', planId: 'p', detail: 'd', lines: ['a'] }),
    ).toEqual({
      state: 'installing',
      label: 'L',
      planId: 'p',
      detail: 'd',
      lines: ['a'],
    })
    expect(installOf({})).toEqual({
      state: undefined,
      label: undefined,
      planId: undefined,
      detail: undefined,
      lines: undefined,
    })
  })

  it('applies status and errors through the setter', () => {
    const updates: unknown[] = []
    applyVirtualGuiStatus((next) => updates.push(next), null)
    applyVirtualGuiStatus((next) => updates.push(next), {
      permission: { allowed: true, source: 'x' },
      capability: { ready: true },
      plans: [1],
      install: { state: 'done' },
    })
    showVirtualGuiError((next) => updates.push(next), 'boom')
    expect(updates).toHaveLength(2)
    expect((updates[0] as (prev: unknown) => unknown)(view())).toMatchObject({
      permission: { allowed: true },
      capability: { ready: true },
      plans: [1],
    })
    expect((updates[1] as (prev: unknown) => unknown)(view())).toMatchObject({ error: 'boom' })
  })

  it('syncs permission only for a ready capability', async () => {
    const prompts: unknown[] = []
    const errors: unknown[] = []
    const busy: boolean[] = []
    const base = core({
      setPrompt: ((value: unknown) => prompts.push(value)) as never,
      setView: ((fn: (prev: VirtualGuiView) => VirtualGuiView) => errors.push(fn(view()))) as never,
      setBusy: ((value: boolean) => busy.push(value)) as never,
    })
    expect(syncVirtualGuiPermission(base, null, false)).toBe(false)
    expect(errors).toHaveLength(1)

    expect(
      syncVirtualGuiPermission(
        base,
        {
          capability: { ready: false, prerequisites: [{ id: 'x' }] },
          plans: [{ id: 'x', ok: false }],
        },
        true,
      ),
    ).toBe(false)
    expect(prompts[0]).toMatchObject({ mode: 'missing', enableAfter: true })

    const written: boolean[] = []
    const ok = core({ writePermission: async (next) => (written.push(next), { allowed: true }) })
    await expect(
      syncVirtualGuiPermission(
        ok,
        { capability: { ready: true, prerequisites: [] }, plans: [] },
        true,
      ),
    ).resolves.toBe(true)
    expect(written).toEqual([true])
    expect(
      syncVirtualGuiPermission(
        ok,
        { capability: { ready: true, prerequisites: [] }, plans: [] },
        false,
      ),
    ).toBe(true)

    const rejected = core({
      writePermission: async () => {
        throw new Error('denied')
      },
    })
    await expect(
      syncVirtualGuiPermission(
        rejected,
        { capability: { ready: true, prerequisites: [] }, plans: [] },
        true,
      ),
    ).resolves.toBe(false)
  })

  it('requests install with manual and generic failures', async () => {
    const prompts: unknown[] = []
    const errors: unknown[] = []
    const installs: unknown[] = []
    const base = core({
      setPrompt: ((value: unknown) => prompts.push(value)) as never,
      setView: ((fn: (prev: VirtualGuiView) => VirtualGuiView) => errors.push(fn(view()))) as never,
      setBusy: (() => {}) as never,
    })
    data.setPresenceRpc(async () => ({
      ok: false,
      error: { code: 'manual_install_required', message: 'manual', details: { command: 'apt' } },
    }))
    requestVirtualGuiInstall(base, { id: 'p', command: 'fallback' }, true)
    await vi.waitFor(() => expect(prompts).toHaveLength(1))
    expect(prompts.some((item) => item && (item as { mode?: string }).mode === 'manual')).toBe(true)

    data.setPresenceRpc(async () => ({ ok: false, error: { message: 'nope' } }))
    requestVirtualGuiInstall(base, { id: 'p' }, false)
    await vi.waitFor(() => expect(errors).toHaveLength(1))

    data.setPresenceRpc(async () => ({ ok: true, value: { install: { state: 'installing' } } }))
    const applied = core({
      setView: ((fn: (prev: VirtualGuiView) => VirtualGuiView) =>
        installs.push(fn(view()))) as never,
    })
    requestVirtualGuiInstall(applied, { id: 'p' }, false)
    await vi.waitFor(() => expect(installs).toHaveLength(1))
    expect(installs[0]).toMatchObject({ install: { state: 'installing' } })
  })

  it('toggles permission in both directions', async () => {
    const prompts: unknown[] = []
    const busy: boolean[] = []
    const writes: boolean[] = []
    const base = core({
      setPrompt: ((value: unknown) => prompts.push(value)) as never,
      setBusy: ((value: boolean) => busy.push(value)) as never,
      writePermission: async (next) => {
        writes.push(next)
        return { allowed: next }
      },
    })
    toggleVirtualGuiPermission(base, false)
    await vi.waitFor(() => expect(writes).toEqual([false]))
    expect(prompts).toContain(null)

    data.setPresenceRpc(async () => ({ ok: false, error: { message: 'no' } }))
    toggleVirtualGuiPermission(base, true)
    await vi.waitFor(() => expect(busy.length).toBeGreaterThan(0))

    data.setPresenceRpc(async () => ({
      ok: true,
      value: { capability: { ready: true }, plans: [] },
    }))
    toggleVirtualGuiPermission(base, true)
    await vi.waitFor(() => expect(writes).toContain(true))
  })

  it('rechecks after a manual install', async () => {
    data.setPresenceRpc(async () => ({
      ok: true,
      value: { capability: { ready: true }, plans: [] },
    }))
    const updates: unknown[] = []
    const base = core({
      setView: ((fn: (prev: VirtualGuiView) => VirtualGuiView) =>
        updates.push(fn(view()))) as never,
      writePermission: async () => ({ allowed: true }),
    })
    recheckVirtualGuiAfterManual(base)
    await vi.waitFor(() => expect(updates.length).toBeGreaterThan(0))

    data.setPresenceRpc(async () => ({ ok: false, error: { message: 'no' } }))
    recheckVirtualGuiAfterManual(base)
    await vi.waitFor(() => expect(updates.length).toBeGreaterThan(1))
  })

  it('runs the config hook once and exposes its actions', () => {
    const { react, effects } = makeReact()
    bindConfig(react, data)
    const hook = useVirtualGuiConfigCore()
    expect(hook.view.loading).toBe(true)
    expect(hook.aliveRef.current).toBe(true)
    expect(typeof hook.writePermission).toBe('function')
    expect(effects).toHaveLength(1)
    hook.aliveRef.current = false
  })
})

describe('config body components', () => {
  it('renders header, switch, capability and prerequisites', () => {
    expect(textOf(ConfigHeader() as unknown as FakeElement)).toContain('Blender virtual-gui')
    const switchOff = ConfigSwitch({
      permission: { allowed: false, source: 'config', updatedAt: null },
      busy: false,
      installState: null,
      onToggle: () => {},
    }) as unknown as FakeElement
    expect(textOf(switchOff)).toContain('当前不允许')
    const switchBusy = ConfigSwitch({
      permission: { allowed: true, source: 'config', updatedAt: null },
      busy: true,
      installState: 'installing',
      onToggle: () => {},
    }) as unknown as FakeElement
    const input = ((switchBusy.children ?? [])[0] as FakeElement).children[0] as FakeElement
    expect((input.props as Record<string, unknown>).disabled).toBe(true)

    expect(ConfigCapabilityStatus({ capability: null })).toBeNull()
    expect(
      textOf(
        ConfigCapabilityStatus({
          capability: { enabled: false, fix: 'run' },
        }) as unknown as FakeElement,
      ),
    ).toContain('修复：run')
    expect(
      textOf(
        ConfigCapabilityStatus({
          capability: { enabled: true, ready: true },
        }) as unknown as FakeElement,
      ),
    ).toContain('运行依赖已就绪')
    expect(
      textOf(
        ConfigCapabilityStatus({
          capability: { enabled: true, ready: false, reason: 'no' },
        }) as unknown as FakeElement,
      ),
    ).toContain('no')

    const missing = ConfigMissingBanner({
      missing: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B', supported: true, oneClick: true },
      ],
      onInstall: () => {},
      onDisable: () => {},
    }) as unknown as FakeElement
    expect(textOf(missing)).toContain('安装缺失依赖')
    const noInstall = ConfigMissingBanner({
      missing: [{ id: 'a', label: 'A' }],
      onInstall: () => {},
      onDisable: () => {},
    }) as unknown as FakeElement
    expect(textOf(noInstall)).not.toContain('安装缺失依赖')
  })

  it('renders prerequisite rows for ready, optional and missing plans', () => {
    const ok = ConfigPrerequisiteRow({
      prereq: { id: 'a', label: 'A', ok: true },
      plan: null,
      onInstall: () => {},
    }) as unknown as FakeElement
    expect(textOf(ok)).toContain('已就绪')
    const optional = ConfigPrerequisiteRow({
      prereq: { id: 'b', label: 'B', optional: true },
      plan: null,
      onInstall: () => {},
    }) as unknown as FakeElement
    expect(textOf(optional)).toContain('可选缺失')
    const missing = ConfigPrerequisiteRow({
      prereq: { id: 'c', label: 'C', detail: 'detail' },
      plan: { supported: true, oneClick: true, command: 'apt install' },
      onInstall: () => {},
    }) as unknown as FakeElement
    expect(textOf(missing)).toContain('安装')
    expect(textOf(missing)).toContain('apt install')

    expect(ConfigPrerequisites({ capability: {}, plans: [], onInstall: () => {} })).toBeNull()
    const rows = ConfigPrerequisites({
      capability: { prerequisites: [{ id: 'a', label: 'A' }, null] },
      plans: [{ id: 'a', supported: true, oneClick: true }],
      onInstall: () => {},
    }) as unknown as FakeElement
    expect(textOf(rows)).toContain('运行依赖')
  })

  it('renders body branches for errors, missing deps and capabilities', () => {
    const base = core({
      view: view({
        error: 'bad',
        permission: { allowed: true, source: 'config', updatedAt: null },
        capability: { ready: false, prerequisites: [{ id: 'a', label: 'A' }] },
        plans: [{ id: 'a', ok: false, supported: true, oneClick: true }],
      }),
    })
    const body = ConfigBody({
      core: base,
      missing: [{ id: 'a', label: 'A', supported: true, oneClick: true }],
      installState: 'installing',
      onToggle: () => {},
      onInstall: () => {},
      onDisable: () => {},
    }) as unknown as FakeElement
    expect(textOf(body)).toContain('bad')
    expect(textOf(body)).toContain('安装缺失依赖')
    expect(
      ConfigActions({ busy: false, installState: 'installing', onRecheck: () => {} }),
    ).toBeTruthy()
  })
})

describe('config page components', () => {
  it('renders install and prompt modals', () => {
    expect(textOf(ConfigInstallModal({ install: null }) as unknown as FakeElement)).toContain(
      '等待安装命令输出',
    )
    expect(
      textOf(
        ConfigInstallModal({
          install: { label: 'L', lines: ['a', 'b'] },
        }) as unknown as FakeElement,
      ),
    ).toContain('a')

    const details = ConfigPromptDetails({
      prompt: {
        mode: 'manual',
        title: 't',
        detail: 'd',
        plans: [{ id: 'a', label: 'A', reason: 'r' }],
        command: 'apt',
        steps: [{ description: 'step', command: 'do' }],
      },
    }) as unknown as FakeElement[]
    expect(textOf({ type: 'div', props: null, children: details })).toContain('A：r')
    expect(textOf({ type: 'div', props: null, children: details })).toContain('apt')

    const actions = ConfigPromptActions({
      prompt: { mode: 'failed', plans: [{ supported: true, oneClick: true }], enableAfter: true },
      permission: { allowed: true, source: 'config', updatedAt: null },
      onInstall: () => {},
      onRecheck: () => {},
      onCancel: () => {},
      onDisable: () => {},
    }) as unknown as FakeElement
    expect(textOf(actions)).toContain('重试安装')
    expect(textOf(actions)).toContain('关闭 virtual-gui')

    const manual = ConfigPromptActions({
      prompt: { mode: 'manual', plans: [] },
      permission: { allowed: false, source: 'config', updatedAt: null },
      onInstall: () => {},
      onRecheck: () => {},
      onCancel: () => {},
      onDisable: () => {},
    }) as unknown as FakeElement
    expect(textOf(manual)).toContain('我已安装，重新检测')

    expect(
      textOf(
        ConfigPromptModal({
          prompt: { mode: 'missing', plans: [] },
          permission: { allowed: false, source: 'config', updatedAt: null },
          onInstall: () => {},
          onRecheck: () => {},
          onCancel: () => {},
          onDisable: () => {},
        }) as unknown as FakeElement,
      ),
    ).toContain('virtual-gui')
  })

  it('renders the page and panel through their hooks', () => {
    const { react } = makeReact()
    bindConfig(react, data)
    expect(BlenderPluginConfigPanel({ view: 'summary' })).toBeTruthy()
    expect(BlenderPluginConfigPage()).toBeTruthy()
  })
})

describe('DNN core', () => {
  it('reports an unavailable RPC', async () => {
    data.setPresenceRpc(null)
    await expect(dnnRpc({ op: 'status' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'rpc_unavailable' },
    })
  })

  it('runs a request with busy and failure handling', async () => {
    const updates: unknown[] = []
    const fake: DnnCore = {
      view: { loading: false, error: null, status: null, busy: false },
      setView: ((fn: (prev: unknown) => unknown) => updates.push(fn({ busy: false }))) as never,
      aliveRef: { current: true },
      loadStatus: async () => {},
    }
    data.setPresenceRpc(async () => ({ ok: true, value: { applied: true } }))
    let done: unknown = null
    runDnnRequest(fake, { op: 'status' }, (res) => {
      done = res
    })
    await vi.waitFor(() => expect(done).toMatchObject({ ok: true }))
    expect(updates.length).toBeGreaterThan(1)

    data.setPresenceRpc(async () => {
      throw new Error('rpc down')
    })
    runDnnRequest(fake, { op: 'status' }, (res) => {
      done = res
    })
    await vi.waitFor(() => expect(done).toMatchObject({ ok: false }))

    setDnnBusy(fake, true)
    expect(updates.length).toBeGreaterThan(0)
  })

  it('runs DNN actions for probe, download, apply and rollback', async () => {
    const probes: unknown[] = []
    const modals: unknown[] = []
    const feedback: unknown[] = []
    const errors: unknown[] = []
    const forms: unknown[] = []
    const deps: DnnActions = {
      core: {
        view: { loading: false, error: null, status: null, busy: false },
        setView: (() => {}) as never,
        aliveRef: { current: true },
        loadStatus: async () => {},
      } satisfies DnnCore,
      effective: validCandidate as never,
      status: null,
      setProbe: (value) => probes.push(value),
      setModal: (value) => modals.push(value),
      setForm: (value) => forms.push(value),
      setFeedback: (value) => feedback.push(value),
      setDownloadError: (value) => errors.push(value),
    }
    data.setPresenceRpc(async () => ({ ok: true, value: { checks: [] } }))
    runDnnAction(deps, { op: 'probe', candidate: validCandidate })
    await vi.waitFor(() => expect(modals).toContain('probe'))
    expect(probes).toHaveLength(1)

    data.setPresenceRpc(async () => ({
      ok: true,
      value: { ok: true, items: [{ state: 'downloaded' }, { state: 'skipped' }] },
    }))
    runDnnAction(deps, { op: 'download' })
    await vi.waitFor(() => expect(feedback.length).toBeGreaterThan(0))
    expect(errors).toContain(null)

    data.setPresenceRpc(async () => ({ ok: true, value: { applied: true, revision: 2 } }))
    runDnnAction(deps, { op: 'apply', candidate: validCandidate })
    await vi.waitFor(() => expect(forms).toContain(null))
    expect(feedback.some((item) => (item as { kind?: string }).kind === 'ok')).toBe(true)

    data.setPresenceRpc(async () => ({ ok: true, value: { revision: 3 } }))
    runDnnAction(deps, { op: 'rollback' })
    await vi.waitFor(() => expect(feedback.length).toBeGreaterThan(1))

    data.setPresenceRpc(async () => ({ ok: false, error: { message: 'bad' } }))
    runDnnAction(deps, { op: 'cancel-pending' })
    await vi.waitFor(() =>
      expect(feedback.some((item) => (item as { kind?: string }).kind === 'error')).toBe(true),
    )

    runDnnAction(deps, { op: 'apply', candidate: { features: {}, vision: { model: 'bad/name' } } })
    expect(feedback.some((item) => (item as { kind?: string }).kind === 'error')).toBe(true)
  })

  it('renders the DNN hook and section', () => {
    const { react, effects } = makeReact()
    bindDnnCore(react, data)
    bindDnn(react, data)
    const hook = useDnnConfigCore()
    expect(hook.view.loading).toBe(true)
    expect(effects.length).toBeGreaterThan(0)
    expect(DnnConfigSection()).toBeTruthy()
  })
})

describe('DNN field and modal components', () => {
  beforeEach(() => {
    const { react } = makeReact()
    bindDnnFields(react)
    bindDnnModals(react)
  })

  it('renders status details for every field', () => {
    expect(DnnStatusDetails({ status: null })).toBeNull()
    const element = DnnStatusDetails({
      status: {
        config: {
          activeRevision: 1,
          pendingRevision: 2,
          previousRevision: 3,
          waitingFor: { op: 'x' },
        },
        gateway: { reachable: false },
        models: { modelsDir: '/m', onnxCount: 2 },
      },
    }) as unknown as FakeElement
    expect(textOf(element)).toContain('active revision 1')
    expect(textOf(element)).toContain('Gateway 未运行')
  })

  it('renders feedback in every kind', () => {
    expect(DnnFeedback({ feedback: null })).toBeNull()
    for (const kind of ['ok', 'warning', 'error'] as const) {
      const element = DnnFeedback({ feedback: { kind, text: kind } }) as unknown as FakeElement
      expect(textOf(element)).toContain(kind)
    }
  })

  it('renders fields and selects and forwards changes', () => {
    const changes: string[] = []
    const field = DnnField({
      label: 'L',
      hint: 'h',
      value: 'v',
      onChange: (value) => changes.push(value),
    }) as unknown as FakeElement
    expect(textOf(field)).toContain('L')
    const input = (field.children as FakeElement[])[1]
    ;(input.props?.onChange as (e: unknown) => void)({ target: { value: 'next' } })
    expect(changes).toEqual(['next'])

    const select = DnnSelect({
      label: 'S',
      hint: 'h',
      value: 'a',
      options: [{ value: 'a' }, { value: 'b', label: 'B' }],
      onChange: (value) => changes.push(value),
    }) as unknown as FakeElement
    const selectNode = (select.children as FakeElement[])[1]
    ;(selectNode.props?.onChange as (e: unknown) => void)({ target: { value: 'b' } })
    expect(changes).toContain('b')
  })

  it('renders probe and download modals', () => {
    const probe = DnnProbeModal({
      result: {
        ok: false,
        error: 'bad',
        checks: [
          { id: 'a', status: 'pass', label: 'A' },
          { id: 'b', status: 'warn', label: 'B', fix: 'fix' },
          { id: 'c', status: 'fail' },
        ],
      },
      onClose: () => {},
    }) as unknown as FakeElement
    expect(textOf(probe)).toContain('通过')
    expect(textOf(probe)).toContain('修复：fix')

    const download = DnnDownloadModal({
      selection: ['yolov5n'],
      busy: true,
      error: 'bad',
      downloadable: [{ id: 'yolov5n', bytes: 1024, installed: true }],
      onToggle: () => {},
      onCancel: () => {},
      onConfirm: () => {},
    }) as unknown as FakeElement
    expect(textOf(download)).toContain('下载中')
    expect(textOf(download)).toContain('已存在')
  })
})
