import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import type { ReactLike } from '../../../src/surfaces/web/context.js'
import { createWebPlugin } from '../../../src/surfaces/web/index.js'

function fakeReact(): ReactLike {
  let index = 0
  const react = {
    createElement: (
      type: unknown,
      props: Record<string, unknown> | null,
      ...children: unknown[]
    ) => {
      const element = { type, props, children }
      if (typeof type === 'function') {
        return (type as (value: Record<string, unknown>) => unknown)({
          ...(props || {}),
          children: children.length === 1 ? children[0] : children,
        })
      }
      return element
    },
    useState: (initial: unknown) => [
      typeof initial === 'function' ? (initial as () => unknown)() : initial,
      () => {},
    ],
    useEffect: () => {},
    useRef: (value: unknown) => ({ current: value }),
    __index: () => index++,
  }
  return react as unknown as ReactLike
}

function fakeSlots() {
  const registrations: Array<{ options: Record<string, unknown>; component: unknown }> = []
  return {
    registrations,
    inject(_name: string, fn: () => unknown) {
      return fn()
    },
    register(options: Record<string, unknown>, component: unknown) {
      registrations.push({ options, component })
      return {}
    },
  }
}

describe('web plugin under a real Cordis context', () => {
  it('keeps authenticated RPC bound until the fiber is disposed', async () => {
    const root = new Context()
    const calls: unknown[][] = []
    const rpc = {
      call: async (...args: unknown[]) => {
        calls.push(args)
        return { ok: true, value: { allowed: false } }
      },
    }
    const slots = fakeSlots()
    await root.plugin({
      name: 'web-cordis-rpc-services',
      apply(ctx) {
        ctx.provide('slots' as never, slots as never)
        ctx.provide('sidebarRight' as never, { openTab() {} } as never)
        ctx.provide('sidebarRightTabs' as never, { register: () => () => {} } as never)
        ctx.provide('connection' as never, { rpc } as never)
      },
    })

    const plugin = createWebPlugin(fakeReact())
    const fiber = root.plugin(plugin)
    await fiber

    expect(typeof plugin.__selftest.getPresenceRpc).toBe('function')
    const getPresenceRpc = plugin.__selftest.getPresenceRpc
    expect(getPresenceRpc()).toBe(rpc.call)
    const bound = getPresenceRpc()
    expect(typeof bound).toBe('function')
    await expect(
      (bound as (...args: unknown[]) => Promise<unknown>)(
        'dsh-blender-plugin',
        'virtual-gui-permission',
        {},
      ),
    ).resolves.toEqual({ ok: true, value: { allowed: false } })
    const expected = [
      ['/dsh-blender-modeling', 'status', {}, expect.any(AbortSignal)],
      ['dsh-blender-plugin', 'virtual-gui-permission', {}],
    ]
    expect(calls).toEqual(expected)
    const lifetime = calls[0][3] as AbortSignal
    expect(lifetime.aborted).toBe(false)
    expect(
      slots.registrations.some(({ options }) => options.key === 'blender-modeling-tasks'),
    ).toBe(false)

    await fiber.dispose()
    expect(lifetime.aborted).toBe(true)
    expect(calls).toEqual(expected)
    expect(getPresenceRpc()).toBeNull()
  })
})
