import { describe, expect, it } from 'vitest'
import type { ReactLike } from '../../../src/surfaces/web/context'
import { ConfigBody, bindConfigBody } from '../../../src/surfaces/web/settings/config-body'
import { DnnConfigSection } from '../../../src/surfaces/web/settings/dnn'

interface FakeElement {
  type: unknown
  props: Record<string, unknown> | null
  children: unknown[]
}

function fakeReact(): { react: ReactLike; created: FakeElement[] } {
  const created: FakeElement[] = []
  const react = {
    createElement: (
      type: unknown,
      props: Record<string, unknown> | null,
      ...children: unknown[]
    ) => {
      const element = { type, props, children }
      created.push(element)
      return element
    },
    useState: (value: unknown) => [value, () => {}],
    useEffect: () => {},
    useRef: (value: unknown) => ({ current: value }),
  }
  return { react: react as unknown as ReactLike, created }
}

const core = {
  view: {
    error: null,
    permission: { loaded: true, allowed: true, source: 'config', saving: false, error: null },
    capability: null,
    plans: [],
    install: null,
  },
  busy: false,
  prompt: null,
  loadStatus: () => {},
  setPrompt: () => {},
  pendingEnableRef: { current: false },
  setStatus: () => {},
  setPermission: () => {},
  setInstall: () => {},
}

describe('ConfigBody mounts every child section', () => {
  it('includes the DNN config section', () => {
    const { react } = fakeReact()
    bindConfigBody(react, {} as never)
    const element = ConfigBody({
      core: core as never,
      missing: [],
      installState: 'idle',
      onToggle: () => {},
      onInstall: () => {},
      onDisable: () => {},
    }) as unknown as FakeElement
    const children = element.children[0] as FakeElement[]
    const types = children.map((child) => child.type)
    expect(types).toContain(DnnConfigSection)
  })
})
