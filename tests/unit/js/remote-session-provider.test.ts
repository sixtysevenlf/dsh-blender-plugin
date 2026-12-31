import { afterEach, describe, expect, it } from 'vitest'
import { EXEC_CTX } from '../../../src/host/exec-context.js'
import {
  configureRemoteSessions,
  RemoteSessionRegistry,
  type RemoteSessionEnsureRequest,
  type RemoteSessionProvider,
} from '../../../src/host/remote-sessions.js'
import { requireReadySession } from '../../../src/tools/shared/session.js'
import type {
  GatewayClient,
  GatewayRequest,
  GatewayResult,
} from '../../../src/gateway-client/index.js'
import { testGatewayBinding } from '../../helpers/gateway-binding.js'

const CALLER = {
  hostId: 'host',
  dshSessionId: 'dsh-session',
  agentId: 'main',
  role: 'main' as const,
}

class FakeClient implements GatewayClient {
  requests: GatewayRequest[] = []
  sessions: Array<Record<string, unknown>> = []

  async health(): Promise<null> {
    return null
  }

  async requestJson<T>(req: GatewayRequest): Promise<GatewayResult<T>> {
    this.requests.push(req)
    const body = (req.body ?? {}) as Record<string, unknown>
    if (req.path === '/lease' && body.action === 'list') {
      return { ok: true, value: { ok: true, sessions: this.sessions } as T }
    }
    if (req.path === '/lease' && body.action === 'attach') {
      const instanceId = String(body.instanceId || 'target-1')
      return {
        ok: true,
        value: {
          ok: true,
          session: {
            id: 'user-gui:' + instanceId,
            kind: 'user-gui',
            status: 'ready',
            instanceId,
          },
        } as T,
      }
    }
    return {
      ok: false,
      failure: { code: 'invalid_request', message: 'unexpected request' } as never,
    }
  }

  async requestNdjson(): Promise<GatewayResult<void>> {
    return { ok: false, failure: { code: 'invalid_request', message: 'not used' } as never }
  }

  async requestBytes(): Promise<GatewayResult<never>> {
    return { ok: false, failure: { code: 'invalid_request', message: 'not used' } as never }
  }
}

function setup(ensure = true) {
  const registry = new RemoteSessionRegistry()
  let ensureCalls = 0
  let stopCalls = 0
  let touches = 0
  if (ensure) {
    const provider: RemoteSessionProvider = {
      id: 'fake',
      async ensure(_request: RemoteSessionEnsureRequest) {
        ensureCalls += 1
        return {
          ok: true,
          session: {
            providerId: 'fake',
            name: 'blender-session',
            targetId: 'target-1',
            instanceId: 'target-1',
          },
        }
      },
      async stop() {
        stopCalls += 1
        return { ok: true }
      },
      touch() {
        touches += 1
      },
    }
    registry.registerProvider(provider)
  }
  configureRemoteSessions(registry)
  return { registry, counts: () => ({ ensureCalls, stopCalls, touches }) }
}

afterEach(() => {
  configureRemoteSessions(null)
})

describe('remote session provider seam', () => {
  it('auto-starts an external session and attaches on a missing GUI session', async () => {
    const { counts } = setup()
    const client = new FakeClient()
    const binding = testGatewayBinding(1, client)
    const outcome = await EXEC_CTX.run({ caller: CALLER }, () => requireReadySession(binding))
    if (!outcome.ok) throw new Error(outcome.failure.text)
    expect(outcome.session).toMatchObject({
      kind: 'user-gui',
      status: 'ready',
      instanceId: 'target-1',
    })
    expect(counts().ensureCalls).toBe(1)
    expect(counts().touches).toBe(1)
    expect(client.requests).toEqual([
      expect.objectContaining({
        path: '/lease',
        body: expect.objectContaining({ action: 'list' }),
      }),
      expect.objectContaining({
        path: '/lease',
        body: expect.objectContaining({ action: 'attach', instanceId: 'target-1' }),
      }),
    ])
  })

  it('does not auto-start without a provider', async () => {
    setup(false)
    const client = new FakeClient()
    const binding = testGatewayBinding(1, client)
    const outcome = await EXEC_CTX.run({ caller: CALLER }, () => requireReadySession(binding))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.failure.envelope.code).toBe('session_required')
    expect(client.requests).toHaveLength(1)
  })

  it('does not auto-start when a session id was explicitly requested', async () => {
    const { counts } = setup()
    const client = new FakeClient()
    const binding = testGatewayBinding(1, client)
    const outcome = await EXEC_CTX.run({ caller: CALLER }, () =>
      requireReadySession(binding, undefined, 'missing'),
    )
    expect(outcome.ok).toBe(false)
    expect(counts().ensureCalls).toBe(0)
  })

  it('reuses a ready session and touches its remote provider', async () => {
    const { counts } = setup()
    const client = new FakeClient()
    client.sessions = [
      { id: 'user-gui:target-9', kind: 'user-gui', status: 'ready', instanceId: 'target-9' },
    ]
    const binding = testGatewayBinding(1, client)
    const outcome = await EXEC_CTX.run({ caller: CALLER }, () => requireReadySession(binding))
    if (!outcome.ok) throw new Error(outcome.failure.text)
    expect(outcome.session.instanceId).toBe('target-9')
    expect(counts().ensureCalls).toBe(0)
    expect(counts().touches).toBe(1)
  })

  it('surfaces a provider start refusal as session_required', async () => {
    const registry = new RemoteSessionRegistry()
    registry.registerProvider({
      id: 'disabled',
      async ensure() {
        return { ok: false, code: 'start_disabled', message: 'remote start is not enabled' }
      },
      async stop() {
        return { ok: true }
      },
    })
    configureRemoteSessions(registry)
    const client = new FakeClient()
    const binding = testGatewayBinding(1, client)
    const outcome = await EXEC_CTX.run({ caller: CALLER }, () => requireReadySession(binding))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.failure.envelope.code).toBe('session_required')
      expect(outcome.failure.envelope.detail).toContain('remote start is not enabled')
    }
  })
})
