import { describe, expect, it } from 'vitest'
import { publishPresence } from '../../../runtime/core/sessions/presence-publish.js'
import { createPresencePublisher } from '../../../runtime/gateway/presence-push.js'
import type { SessionRecord } from '../../../runtime/core/sessions/types.js'

const session = (over: Record<string, unknown> = {}): SessionRecord =>
  ({ kind: 'user-gui', instanceId: 'inst-1', paused: false, ...over }) as unknown as SessionRecord

interface SendCall {
  type: string
  params: Record<string, unknown>
  timeoutMs: number | undefined
  opts: unknown
}

function fakeClient(
  impl?: (call: SendCall) => Promise<unknown>,
  supports = false,
): {
  calls: SendCall[]
  publisher: ReturnType<typeof createPresencePublisher>
} {
  const calls: SendCall[] = []
  const client = {
    supports: () => supports,
    async send(type: string, params: unknown, timeoutMs?: number, opts?: unknown) {
      const call = { type, params: params as Record<string, unknown>, timeoutMs, opts }
      calls.push(call)
      return impl ? impl(call) : null
    },
  }
  return { calls, publisher: createPresencePublisher(client as never) }
}

describe('3.1 presence delivery', () => {
  it('delivers the snapshot through the pause-safe internal command', () => {
    const { calls, publisher } = fakeClient()

    publishPresence(publisher, session({ paused: true }), [
      { displayName: 'agent-main', view: { viewpoint: 'viewport' } },
    ])

    expect(calls).toHaveLength(1)
    expect(calls[0].type).toBe('get_viewport_screenshot')
    expect(calls[0].timeoutMs).toBe(3000)
    expect(calls[0].opts).toEqual({ instanceId: 'inst-1' })
    expect(JSON.parse(String(calls[0].params.presence))).toEqual({
      instanceId: 'inst-1',
      paused: true,
      agents: [{ displayName: 'agent-main', view: { viewpoint: 'viewport' } }],
    })
  })

  it('forwards a transient notice when the snapshot has one', () => {
    const { calls, publisher } = fakeClient()

    publishPresence(
      publisher,
      session({ notice: { seq: 7, text: 'SEE full · 整窗口截图，未记录观察位姿', at: 1 } }),
      [],
    )

    expect(JSON.parse(String(calls[0].params.presence))).toMatchObject({
      notice: { seq: 7, text: 'SEE full · 整窗口截图，未记录观察位姿' },
    })
  })

  it('publishes user-gui snapshots and ignores headless sessions', () => {
    const { calls, publisher } = fakeClient()

    publishPresence(publisher, session({ paused: true }), [{ displayName: 'agent-main' }])
    publishPresence(publisher, session({ kind: 'headless' }), [{ displayName: 'agent-main' }])

    expect(calls).toHaveLength(1)
    expect(JSON.parse(String(calls[0].params.presence))).toMatchObject({
      instanceId: 'inst-1',
      paused: true,
    })
  })

  it('does not publish when the App has no bound publisher', () => {
    expect(() => publishPresence(null, session(), [])).not.toThrow()
  })

  it('uses the presence_update capability when the add-on advertises it', () => {
    const { calls, publisher } = fakeClient(undefined, true)

    publishPresence(publisher, session({ paused: false }), [])

    expect(calls).toHaveLength(1)
    expect(calls[0].type).toBe('presence_update')
    expect(calls[0].params.presence).toEqual({ instanceId: 'inst-1', paused: false, agents: [] })
  })

  it('swallows add-on delivery failures instead of failing the session', async () => {
    const { publisher } = fakeClient(async () => {
      throw new Error('AI 操作已暂停')
    })
    publishPresence(publisher, session(), [])
    await Promise.resolve()
  })
})
