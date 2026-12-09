import { describe, expect, it } from 'vitest'
import { createPresencePublisher } from '../../../runtime/gateway/presence-push.js'
import type { PresencePush } from '../../../runtime/core/sessions/presence-publish.js'

const push: PresencePush = {
  instanceId: 'inst-1',
  agents: [{ id: 'a', displayName: 'agent' }],
  paused: false,
}

function fakeClient(supports: boolean) {
  const calls: { notify: unknown[][]; send: unknown[][] } = { notify: [], send: [] }
  const client = {
    supports: () => supports,
    notify: (...args: unknown[]) => {
      calls.notify.push(args)
      return true
    },
    send: (...args: unknown[]) => {
      calls.send.push(args)
      return Promise.resolve()
    },
  }
  return { client, calls }
}

describe('presence publisher', () => {
  it('uses fire-and-forget presence_update when the addon declares the capability', () => {
    const { client, calls } = fakeClient(true)
    createPresencePublisher(client as never)(push)
    expect(calls.send).toEqual([])
    expect(calls.notify).toHaveLength(1)
    const [type, params, opts] = calls.notify[0]
    expect(type).toBe('presence_update')
    expect(params).toEqual({
      presence: { instanceId: 'inst-1', paused: false, agents: push.agents },
    })
    expect(opts).toEqual({ instanceId: 'inst-1' })
  })

  it('keeps the legacy screenshot path when the capability is missing', () => {
    const { client, calls } = fakeClient(false)
    createPresencePublisher(client as never)(push)
    expect(calls.notify).toEqual([])
    expect(calls.send).toHaveLength(1)
    const [type, params, timeout] = calls.send[0]
    expect(type).toBe('get_viewport_screenshot')
    expect(params).toMatchObject({ presence: expect.any(String) })
    expect(timeout).toBe(3000)
  })
})
