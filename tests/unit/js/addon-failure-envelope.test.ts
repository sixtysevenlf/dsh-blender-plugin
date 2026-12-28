import { describe, expect, it } from 'vitest'
import { GatewayChannelError } from '../../../runtime/transport/addon-ws.js'
import { AddonRequestBroker } from '../../../runtime/transport/addon-requests.js'
import { createEngineMetrics, installAddonSend } from '../../../runtime/core/engine/lifecycle.js'
import type { AddonClient } from '../../../runtime/transport/probes.js'

function brokerWithPending(msgType: string, requestId: string) {
  const connection = { instanceId: 'inst-1' }
  let sentBody: any = null
  const broker = new AddonRequestBroker<typeof connection>({
    resolve: () => ({ instance: { instanceId: 'inst-1' }, connection }),
    write: (_connection, body) => {
      sentBody = JSON.parse(body)
    },
    clock: () => 1000,
  })
  const promise = broker.send(msgType, {}, 5000, {}, { requestId })
  const wire = sentBody.requestId as string
  return { broker, connection, promise, wire }
}

describe('add-on Failure envelope', () => {
  it('rejects ok=false even when the legacy status field is absent', async () => {
    const { broker, connection, promise, wire } = brokerWithPending('bpy', 'req-ctx-1')
    expect(
      broker.handleResponse(connection, {
        requestId: wire,
        ok: false,
        code: 'invalid_params',
        stage: 'bpy',
        message: 'name must be str',
        fix: 'pass a string',
        retryable: false,
        evidence: { field: 'name' },
      }),
    ).toBe(true)
    const err = (await promise.catch((e) => e)) as any
    expect(err).toBeInstanceOf(GatewayChannelError)
    expect(err).toMatchObject({
      code: 'invalid_params',
      stage: 'bpy',
      message: 'name must be str',
      requestId: 'req-ctx-1',
      addonRequestId: wire,
      instanceId: 'inst-1',
      retryable: false,
      fix: 'pass a string',
      evidence: { field: 'name' },
    })
    expect(broker.pendingCount).toBe(0)
  })

  it('keeps status=error as the transitional compatibility alias', async () => {
    const { broker, connection, promise, wire } = brokerWithPending('bpy', 'req-ctx-2')
    expect(
      broker.handleResponse(connection, {
        requestId: wire,
        status: 'error',
        code: 'internal_error',
        stage: 'bpy',
        message: 'boom',
      }),
    ).toBe(true)
    const err = (await promise.catch((e) => e)) as any
    expect(err).toBeInstanceOf(GatewayChannelError)
    expect(err.code).toBe('internal_error')
    expect(err.requestId).toBe('req-ctx-2')
    expect(err.addonRequestId).toBe(wire)
  })
})

describe('pause detection', () => {
  it('marks a pause from the Failure code even without the localized text', async () => {
    const addon: AddonClient = {
      async ensure() {},
      async send() {
        throw new GatewayChannelError('session', 'human_paused', 'operations are paused')
      },
      close() {},
    }
    const metrics = createEngineMetrics()
    installAddonSend(addon, metrics, () => ({
      present: false,
      stale: true,
      ageMs: null,
      info: null,
    }))
    await expect(addon.send('get_scene_info')).rejects.toThrow('operations are paused')
    expect(metrics.aiPausedAt).not.toBeNull()
  })
})
