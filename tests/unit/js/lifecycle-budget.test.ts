import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostContext } from '../../../src/host/context.js'

const mocks = vi.hoisted(() => ({ ensure: vi.fn() }))
vi.mock('../../../src/host/supervisor-wiring.js', () => ({
  gatewayBindingFor: () => ({
    client: {},
    supervisor: {
      ensureReady: mocks.ensure,
      stop: async () => {},
      endpoint: () => ({ port: 45993, baseUrl: 'http://127.0.0.1:45993' }),
      lastFailure: () => null,
    },
    ensureReady: mocks.ensure,
    endpoint: () => ({ port: 45993, baseUrl: 'http://127.0.0.1:45993' }),
  }),
}))

import { registerLifecycle } from '../../../src/plugin-lifecycle.js'
import type { GatewayBinding } from '../../../src/host/gateway-binding.js'
import {
  gatewayRestartState,
  noteGatewayRestartFailure,
  resetGatewayRestartBudget,
} from '../../../src/host/backend/restart.js'

function context() {
  return { effect: () => {} } as unknown as HostContext
}

function gatewayBindingForTest(): GatewayBinding {
  return {
    client: {} as never,
    supervisor: {
      ensureReady: mocks.ensure,
      stop: async () => {},
      endpoint: () => ({ port: 45993, baseUrl: 'http://127.0.0.1:45993' }),
      lastFailure: () => null,
    },
    ensureReady: mocks.ensure,
    endpoint: () => ({ port: 45993, baseUrl: 'http://127.0.0.1:45993' }),
  } as GatewayBinding
}

describe('initial autoStart restart budget accounting', () => {
  afterEach(() => {
    resetGatewayRestartBudget()
    mocks.ensure.mockReset()
  })

  it('records one failure when the initial autoStart ensure fails', async () => {
    resetGatewayRestartBudget()
    mocks.ensure.mockResolvedValue({ ok: false })
    registerLifecycle(context(), gatewayBindingForTest(), true)
    await new Promise((resolve) => setImmediate(resolve))
    expect(gatewayRestartState().failures).toBe(1)
  })

  it('clears an existing budget when the initial autoStart ensure succeeds', async () => {
    resetGatewayRestartBudget()
    noteGatewayRestartFailure(1000)
    expect(gatewayRestartState().failures).toBe(1)
    mocks.ensure.mockResolvedValue({ ok: true, adopted: false })
    registerLifecycle(context(), gatewayBindingForTest(), true)
    await new Promise((resolve) => setImmediate(resolve))
    expect(gatewayRestartState()).toEqual({ failures: 0, nextAt: 0 })
  })

  it('keeps the budget when autoStart is false and tool ensure does not reset it', async () => {
    resetGatewayRestartBudget()
    noteGatewayRestartFailure(1000)
    mocks.ensure.mockResolvedValue({ ok: true, adopted: false })
    registerLifecycle(context(), gatewayBindingForTest(), false)
    await new Promise((resolve) => setImmediate(resolve))
    expect(mocks.ensure).not.toHaveBeenCalled()
    expect(gatewayRestartState().failures).toBe(1)
    const toolBinding = gatewayBindingForTest()
    const ready = await toolBinding.ensureReady()
    expect(ready.ok).toBe(true)
    expect(gatewayRestartState().failures).toBe(1)
  })

  it('does not record a failure when autoStart is false or the initial ensure succeeds', async () => {
    resetGatewayRestartBudget()
    mocks.ensure.mockResolvedValue({ ok: true, adopted: false })
    registerLifecycle(context(), gatewayBindingForTest(), false)
    await new Promise((resolve) => setImmediate(resolve))
    expect(gatewayRestartState().failures).toBe(0)
    registerLifecycle(context(), gatewayBindingForTest(), true)
    await new Promise((resolve) => setImmediate(resolve))
    expect(gatewayRestartState().failures).toBe(0)
  })
})
