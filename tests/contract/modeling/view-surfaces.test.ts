import { ESLint } from 'eslint'
import fs from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { pkgPath } from '../../helpers/pkg'

const TAB_ID = 'blender-modeling-tasks'
const BUNDLE_PATH = pkgPath('lib', 'client.js')
const BUNDLE = fs.readFileSync(BUNDLE_PATH, 'utf8')

const react = {
  createElement: () => null,
  useState: (value: unknown) => [value, () => {}] as const,
  useEffect: () => {},
  useRef: (value: unknown) => ({ current: value }),
}

function loadBundle(source = BUNDLE) {
  let registration: any = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load: (definition: any) => {
          registration = definition
        },
      },
    },
    console: { warn() {}, info() {}, error() {} },
  }
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' })
  return registration
}

function materialize(registration: any) {
  return registration.factory((id: string) => {
    if (id === 'react') return react
    throw new Error('unexpected require: ' + id)
  })
}

function makeBundleHost(connection?: unknown) {
  const panels: Array<{ slot: string; options: any; component: any }> = []
  const tabDefs: any[] = []
  const opened: string[] = []
  const effects: Array<{ name?: string }> = []
  const slots: string[] = []
  const ctx: any = {
    get: () => undefined,
    effect(callback: () => any, name?: string) {
      effects.push({ name })
      const result = callback()
      return typeof result === 'function' ? result : () => {}
    },
    inject(names: string[], callback: (scope: any) => void) {
      if (names[0] !== 'connection' || !connection) return
      callback({
        get: (key: string) => (key === 'connection' ? connection : undefined),
        effect: (inner: () => any) => {
          const result = inner()
          return typeof result === 'function' ? result : () => {}
        },
      })
    },
    slots: {
      inject(name: string, callback: () => any) {
        slots.push(name)
        const result = callback()
        return typeof result === 'function' ? result : () => {}
      },
      register(options: any, component: any) {
        panels.push({ slot: options.name, options, component })
        return () => {}
      },
    },
    sidebarRight: {
      openTab(kind: string) {
        opened.push(kind)
        return { kind }
      },
    },
    sidebarRightTabs: {
      register(definition: any) {
        tabDefs.push(definition)
        return () => {}
      },
    },
  }
  return { ctx, panels, tabDefs, opened, effects, slots }
}

async function flushAsync(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve()
}

describe('modeling task view packaging and surface contract', () => {
  it('keeps the client manifest, web tsconfig and six-tool surface intact', () => {
    const pkg = JSON.parse(fs.readFileSync(pkgPath('package.json'), 'utf8'))
    expect(pkg.dsh.bundle.patch).toBe('./cordis.patch.yml')
    expect(pkg.dsh.client.platform).toBe('web')
    expect(pkg.dsh.client.inject).toEqual([])
    expect(pkg.exports['./client'].default).toBe('./lib/client.js')
    expect(pkg.files).toContain('lib/client.js')
    expect(pkg.files).toContain('lib/client.js.map')

    const tsweb = JSON.parse(fs.readFileSync(pkgPath('tsconfig.web.json'), 'utf8'))
    const include: string[] = tsweb.include
    expect(include).toContain('src/surfaces/web/**/*.ts')
    expect(include).toContain('src/features/dnn/client.ts')
    expect(include).toContain('src/modeling/web/view/**/*.ts')
    const contract = 'src/modeling/web/host-read-transport-contract.ts'
    const host = JSON.parse(fs.readFileSync(pkgPath('tsconfig.json'), 'utf8'))
    const sourceMap = JSON.parse(fs.readFileSync(pkgPath('lib', 'client.js.map'), 'utf8'))
    const bundled = (sourceMap.sources as string[]).map((source) => source.replaceAll('\\', '/'))
    const clientSources = [
      contract,
      ...['component', 'controller', 'state', 'validate'].map(
        (name) => `src/modeling/web/view/${name}.ts`,
      ),
    ]
    for (const source of clientSources) {
      expect(
        bundled.some((file) => file.endsWith('/' + source)),
        source,
      ).toBe(true)
    }
    expect(bundled.filter((file) => file.includes('/src/modeling/web/'))).toHaveLength(5)
    expect(bundled.some((file) => file.includes('/src/modeling/tasks/'))).toBe(false)
    expect(host.include).toContain('src')
    expect(host.exclude).toContain('src/modeling/web/view')
    expect(host.exclude).not.toContain(contract)
    expect(include).not.toContain(contract)
    expect(include).not.toContain('src/modeling/web/host-read-transport.ts')
    expect(include).not.toContain('src/modeling/web/host-read-transport-state.ts')
    expect(include).not.toContain('src/modeling/web/**/*.ts')

    const publicContract = JSON.parse(
      fs.readFileSync(pkgPath('tests', 'fixtures', 'public-contract.json'), 'utf8'),
    )
    expect(publicContract.tools).toBe(6)
    expect(publicContract.toolNames).toEqual([
      'blender_inspect',
      'blender_op',
      'blender_py',
      'blender_run',
      'blender_see',
      'blender_session',
    ])
  })

  it('ships a browser-safe client bundle with the read-only view and no server-only or write surface', () => {
    expect(BUNDLE).not.toMatch(/^\s*(import|export)\s/m)
    expect(BUNDLE).not.toMatch(/^await\s/m)
    expect(BUNDLE).not.toMatch(
      /require\(['"](?:node:)?(?:fs|path|net|http|https|child_process|crypto|sqlite|os|url)['"]\)/,
    )
    expect(BUNDLE).not.toMatch(/from\s*['"]node:/)
    for (const marker of [
      'host-read-transport-state',
      'readTaskProjection',
      'resolveLedgerFile',
      'openLedgerStore',
      'better-sqlite3',
      'node:sqlite',
      'randomBytes',
    ]) {
      expect(BUNDLE).not.toContain(marker)
    }
    for (const marker of ['dangerouslySetInnerHTML', 'innerHTML', 'outerHTML', 'document.write']) {
      expect(BUNDLE).not.toContain(marker)
    }
    for (const marker of ['modeling_task_']) {
      expect(BUNDLE).not.toContain(marker)
    }
    const escaped = (text: string) =>
      [...text]
        .map((char) => {
          const code = char.charCodeAt(0)
          return code > 0x7f ? '\\u' + code.toString(16).toUpperCase().padStart(4, '0') : char
        })
        .join('')
    for (const expected of [
      TAB_ID,
      '建模任务',
      '/dsh-blender-modeling',
      '只读',
      '暂不可用',
      '最后成功',
      '已重开',
      '验收',
    ]) {
      expect(BUNDLE.includes(expected) || BUNDLE.includes(escaped(expected)), expected).toBe(true)
    }
  })

  it('registers the native right-sidebar tab only after status enables the panel and keeps old entries', async () => {
    const disabled = {
      rpc: {
        call: async () => ({
          ok: true,
          value: { protocol: 1, enabled: false, projection: true, transport: true, panel: false },
        }),
      },
    }
    const registration = loadBundle()
    const exported = materialize(registration)
    expect(exported.inject).toEqual(['slots', 'sidebarRight', 'sidebarRightTabs'])
    const disabledHost = makeBundleHost(disabled)
    exported.apply(disabledHost.ctx)
    await flushAsync()
    expect(disabledHost.tabDefs.map((tab) => tab.id)).toEqual(['blender-presence'])
    expect(disabledHost.panels).toHaveLength(4)
    expect(disabledHost.opened).toEqual([])

    const enabled = {
      rpc: {
        call: async (channel: string, endpoint: string) => {
          expect(channel).toBe('/dsh-blender-modeling')
          expect(endpoint).toBe('status')
          return {
            ok: true,
            value: { protocol: 1, enabled: true, projection: true, transport: true, panel: true },
          }
        },
      },
    }
    const host = makeBundleHost(enabled)
    materialize(loadBundle()).apply(host.ctx)
    await flushAsync()
    expect(host.tabDefs.map((tab) => tab.id)).toEqual(['blender-presence', TAB_ID])
    const definition = host.tabDefs.find((tab) => tab.id === TAB_ID)
    expect(definition).toMatchObject({ id: TAB_ID, kind: TAB_ID, priority: 'extension' })
    expect(definition.title()).toBe('建模任务')
    expect(definition.guide).toHaveLength(1)
    expect(definition.guide[0]).toMatchObject({ id: 'tasks', order: 41 })
    expect(definition.guide[0].title()).toBe('建模任务')
    expect(definition.guide[0].description()).toContain('只读')
    expect(definition.guide[0].icon).toBeTypeOf('function')
    const body = host.panels.find(
      (panel) => panel.slot === 'sidebar.right.pane.tab' && panel.options.key === TAB_ID,
    )
    expect(body).toBeTruthy()
    expect(body!.component).toBeTypeOf('function')
    expect(host.panels.some((panel) => panel.options.key === 'blender-presence')).toBe(true)
    expect(host.panels.some((panel) => panel.options.name === 'conversation.input.dock')).toBe(true)
    expect(host.panels.some((panel) => panel.options.name === 'settings.section')).toBe(true)
    expect(host.panels.some((panel) => panel.options.name === 'plugins.row.config')).toBe(true)
    expect(host.opened).toEqual([])
    host.ctx.sidebarRight.openTab(TAB_ID)
    expect(host.opened).toEqual([TAB_ID])
  })

  it('keeps the surface edge one-way and never opens tools to modeling or node imports in the view', async () => {
    const lint = new ESLint({ cwd: pkgPath() })
    const rulesFor = async (filePath: string, source: string) => {
      const [report] = await lint.lintText(source, { filePath })
      return report.messages.map((message) => message.ruleId)
    }
    expect(
      await rulesFor(
        'src/surfaces/web/probe.ts',
        "import { createModelingTaskPanel } from '../../modeling/web/view/component.js'\nvoid createModelingTaskPanel",
      ),
    ).not.toContain('boundaries/dependencies')
    expect(
      await rulesFor(
        'src/surfaces/web/probe.ts',
        "import { callModelingRead } from '../../modeling/web/host-read-transport-contract.js'\nvoid callModelingRead",
      ),
    ).not.toContain('boundaries/dependencies')
    expect(
      await rulesFor(
        'src/surfaces/web/probe.ts',
        "import { registerModelingReadTransport } from '../../modeling/web/host-read-transport.js'\nvoid registerModelingReadTransport",
      ),
    ).toContain('boundaries/dependencies')
    expect(
      await rulesFor(
        'src/tools/op/probe.ts',
        "import { createModelingTaskPanel } from '../../modeling/web/view/component.js'\nvoid createModelingTaskPanel",
      ),
    ).toContain('boundaries/dependencies')
    expect(
      await rulesFor(
        'src/modeling/web/view/probe.ts',
        "import { createData } from '../../../surfaces/web/data.js'\nvoid createData",
      ),
    ).toContain('boundaries/dependencies')
    expect(
      await rulesFor(
        'src/host/probe.ts',
        "import { workflowSelectors } from '../modeling/rollout.js'\nvoid workflowSelectors",
      ),
    ).toContain('boundaries/dependencies')
    expect(
      await rulesFor(
        'src/modeling/web/view/probe.ts',
        "import { randomBytes } from 'node:crypto'\nvoid randomBytes",
      ),
    ).toContain('no-restricted-imports')
    expect(
      await rulesFor(
        'src/modeling/web/view/probe.ts',
        "import { registerModelingReadTransport } from '../host-read-transport.js'\nvoid registerModelingReadTransport",
      ),
    ).toContain('no-restricted-imports')
  })
})
