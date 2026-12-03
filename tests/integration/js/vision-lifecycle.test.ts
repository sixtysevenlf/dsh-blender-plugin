import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../../runtime/app.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'

const apps: Array<() => Promise<void>> = []
afterEach(async () => {
  while (apps.length) await apps.pop()!()
})

describe('App vision lifecycle', () => {
  it('disposes the vision service and supervisor exactly once', async () => {
    const visionDispose = vi.fn(async () => {})
    const supervisorDispose = vi.fn(async () => {})
    const jobClose = vi.fn(async () => {})
    const app = createApp({
      runtimeEnv: createRuntimeEnv(),
      engine: { stop: () => {} } as never,
      jobQueue: { close: jobClose } as never,
      addonGateway: { gatewayId: 'gw-vision', attach: () => {}, close: () => {} } as never,
      addonClient: { instances: [], send: async () => ({}), onEvent: () => {} } as never,
      vision: {
        workerStatus: () => ({}),
        dnnStatus: () => ({}),
        reconcile: async () => ({}),
        statusReport: async () => ({}),
        ensureInstalled: async () => ({}),
        installStatus: () => ({}),
        dispose: visionDispose,
        op: async () => ({}),
        status: () => ({}),
      },
      supervisor: { dispose: supervisorDispose } as never,
      port: 0,
      host: '127.0.0.1',
      homeLayout: { ok: true } as never,
    })
    const started = await app.start()
    expect(started.ok).toBe(true)
    await app.stop()
    await app.stop()
    expect(visionDispose).toHaveBeenCalledTimes(1)
    expect(supervisorDispose).toHaveBeenCalledTimes(1)
    expect(jobClose).toHaveBeenCalledTimes(1)
  })
})
