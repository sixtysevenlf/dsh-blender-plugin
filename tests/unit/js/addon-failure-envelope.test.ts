import { describe, expect, it } from 'vitest'
import { AddonGateway, GatewayChannelError } from '../../../runtime/transport/addon-ws.js'
import { createEngineMetrics, installAddonSend } from '../../../runtime/core/engine/lifecycle.js'
import type { AddonClient } from '../../../runtime/transport/probes.js'

function pendingGateway() {
  const gateway = Object.create(AddonGateway.prototype) as AddonGateway
  const pending = new Map<string, unknown>()
  ;(gateway as unknown as { pending: Map<string, unknown> }).pending = pending
  return { gateway, pending }
}

function addPending(pending: Map<string, unknown>, requestId: string) {
  const rejected: Error[] = []
  pending.set(requestId, {
    resolve: () => {},
    reject: (error: Error) => rejected.push(error),
    timer: setTimeout(() => {}, 60_000),
    instanceId: 'inst-1',
  })
  return rejected
}

describe('add-on Failure envelope', () => {
  it('rejects ok=false even when the legacy status field is absent', () => {
    const { gateway, pending } = pendingGateway()
    const rejected = addPending(pending, 'req-1')
    ;(gateway as unknown as { handleResponse: (msg: unknown) => void }).handleResponse({
      requestId: 'req-1',
      ok: false,
      code: 'invalid_params',
      stage: 'bpy',
      message: 'name must be str',
    })
    expect(rejected).toHaveLength(1)
    expect(rejected[0]).toBeInstanceOf(GatewayChannelError)
    expect((rejected[0] as GatewayChannelError).code).toBe('invalid_params')
    expect((rejected[0] as GatewayChannelError).stage).toBe('bpy')
    expect(pending.size).toBe(0)
  })

  it('keeps status=error as the transitional compatibility alias', () => {
    const { gateway, pending } = pendingGateway()
    const rejected = addPending(pending, 'req-2')
    ;(gateway as unknown as { handleResponse: (msg: unknown) => void }).handleResponse({
      requestId: 'req-2',
      status: 'error',
      code: 'internal_error',
      stage: 'bpy',
      message: 'boom',
    })
    expect(rejected).toHaveLength(1)
    expect((rejected[0] as GatewayChannelError).code).toBe('internal_error')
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
