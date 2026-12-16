import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { pkgPath } from '../../helpers/pkg'
import { registerLifecycle } from '../../../src/plugin-lifecycle.js'
import { bindingControlFor, createGatewayBinding } from '../../../src/host/gateway-binding.js'
import type { HostSupervisor } from '../../../src/supervisor.js'
import type { GatewayClient } from '../../../src/gateway-client/index.js'
import { resetSupervisorsForTest } from '../../../src/host/supervisor-wiring.js'
import type { HostContext } from '../../../src/host/context.js'
import { testGatewayBinding } from '../../helpers/gateway-binding'

function readTree(dir: string, ext: string): string {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .map((entry) => {
      const full = path.join(dir, entry.name)
      return entry.isDirectory()
        ? readTree(full, ext)
        : entry.name.endsWith(ext)
          ? fs.readFileSync(full, 'utf8')
          : ''
    })
    .join(String.fromCharCode(10))
}
const indexSource = readTree(pkgPath('src'), '.ts')
const engineSource = [
  readTree(pkgPath('runtime', 'execution', 'workers'), '.ts'),
  readTree(pkgPath('runtime', 'core', 'engine'), '.ts'),
].join(String.fromCharCode(10))
const addonSource = readTree(pkgPath('blender', 'addon', 'dsh_blender_bridge'), '.py')
const gatewayLifecycleSource = readTree(pkgPath('runtime', 'gateway'), '.ts')
const linuxPreviewSource = fs.readFileSync(pkgPath('tests', 'e2e', 'linux_preview_see.mjs'), 'utf8')

describe('lifecycle source contract', () => {
  it('hands Gateway readiness and stop to the host supervisor', () => {
    // The watchdog cadence, two-miss threshold and SIGKILL escalation moved to
    // supervisor.test.ts; plugin lifecycle only delegates readiness and stop.
    expect(indexSource).toContain('supervisorFor')
    expect(indexSource).toContain('ensureReady')
    expect(indexSource).toContain('stop()')
    expect(indexSource).not.toContain('renewOnly')
  })

  it('returns the current binding supervisor stop promise from the lifecycle disposer', async () => {
    resetSupervisorsForTest()
    const disposers: Array<() => unknown> = []
    const ctx = {
      effect(fn: () => unknown) {
        const dispose = fn()
        if (typeof dispose === 'function') disposers.push(dispose as () => unknown)
        return dispose
      },
    } as unknown as HostContext
    registerLifecycle(ctx, testGatewayBinding(45991), false)
    expect(disposers).toHaveLength(1)
    const result = disposers[0]()
    expect(result).toBeInstanceOf(Promise)
    await result
    resetSupervisorsForTest()
  })

  it('disposer stops the current target after the binding holder is swapped', async () => {
    const makeSupervisor = (port: number) => {
      let stops = 0
      const supervisor: HostSupervisor = {
        ensureReady: async () => ({ ok: true, adopted: false }),
        endpoint: () => ({ port, baseUrl: 'http://127.0.0.1:' + String(port) }),
        lastFailure: () => null,
        stop: async () => {
          stops += 1
        },
      }
      return { supervisor, stops: () => stops }
    }
    const oldTarget = makeSupervisor(45993)
    const newTarget = makeSupervisor(45994)
    const client = {
      health: async () => null,
      requestJson: async () => ({ ok: true as const, value: {} }),
      requestNdjson: async () => ({ ok: true as const, value: undefined }),
      requestBytes: async () => ({
        ok: true as const,
        value: { status: 200, headers: {}, bytes: new Uint8Array() },
      }),
    } as unknown as GatewayClient
    const binding = createGatewayBinding(oldTarget.supervisor, client)
    const disposers: Array<() => unknown> = []
    const ctx = {
      effect(fn: () => unknown) {
        const dispose = fn()
        if (typeof dispose === 'function') disposers.push(dispose as () => unknown)
        return dispose
      },
    } as unknown as HostContext
    registerLifecycle(ctx, binding, false)
    bindingControlFor(binding)!.setTarget({ supervisor: newTarget.supervisor, client })
    await disposers[0]()
    expect(oldTarget.stops()).toBe(0)
    expect(newTarget.stops()).toBe(1)
  })

  it('keeps the port-switch internals off the public binding and uses the holder in plugin wiring', () => {
    const lifecycle = fs.readFileSync(pkgPath('src', 'plugin-lifecycle.ts'), 'utf8')
    expect(lifecycle).toContain('binding.supervisor.stop()')
    expect(lifecycle).not.toContain('const supervisor = binding.supervisor')
    const plugin = fs.readFileSync(pkgPath('src', 'plugin.ts'), 'utf8')
    expect(plugin).toContain('registerPortSwitchContext(binding')
    const portSwitch = fs.readFileSync(pkgPath('src', 'host', 'port-switch.ts'), 'utf8')
    expect(portSwitch).toContain('rawClient()')
    expect(portSwitch).toContain('switch_in_progress')
  })

  it('keeps the old supervisor registered until its stop settles', async () => {
    resetSupervisorsForTest()
    const { supervisorFor } = await import('../../../src/host/supervisor-wiring.js')
    const first = supervisorFor(45992)
    const stopping = first.stop()
    expect(supervisorFor(45992)).toBe(first)
    await stopping
    const next = supervisorFor(45992)
    expect(next).not.toBe(first)
    await next.stop()
    resetSupervisorsForTest()
  })

  it('reaps idle workers after the 15 minute default', () => {
    expect(engineSource).toContain('DSH_WORKER_TTL_MS')
    expect(engineSource).toContain('900000')
    expect(engineSource).toContain('workerReaper')
  })

  it('stops the addon server and removes handlers on unregister', () => {
    expect(addonSource).toContain('def unregister():')
    expect(addonSource).toContain('bpy.types.dshbb_server.stop()')
    expect(addonSource).toContain('unregister_activity_handlers()')
  })

  it('fails closed on an occupied Gateway port and cleans up on SIGTERM', () => {
    expect(gatewayLifecycleSource).toContain('GATEWAY_IN_USE')
    expect(gatewayLifecycleSource).toContain('port_conflict')
  })

  it('keeps the Linux preview diagnostics on /health and bounds app.close()', () => {
    expect(linuxPreviewSource).not.toContain('getLastBackendFailure')
    expect(linuxPreviewSource).toContain('/health')
    expect(linuxPreviewSource).toContain('app.close()')
    expect(linuxPreviewSource).toContain('CLOSE_TIMEOUT_MS')
    expect(linuxPreviewSource).toContain('modules(refresh=True)')
    expect(linuxPreviewSource).toContain('gatewayBindingFor(port)')
    expect(linuxPreviewSource).not.toContain('executeSee(seeContext(pngs), port')
  })

  it('never exits 0 on missing assets or failures and records leftovers before the summary', () => {
    expect(linuxPreviewSource).not.toMatch(/process\.exit\(0\)/)
    expect(linuxPreviewSource).toContain('boundedResult')
    expect(linuxPreviewSource).toContain('session stop completed')
    expect(linuxPreviewSource).toContain('if (!ok) process.exitCode = 1')
    // The final summary/JSON must be written after the leftover checks.
    const summaryAt = linuxPreviewSource.lastIndexOf('Linux preview see E2E:')
    const leftoverAt = linuxPreviewSource.indexOf('no Blender process is left after shutdown')
    expect(leftoverAt).toBeGreaterThan(-1)
    expect(summaryAt).toBeGreaterThan(leftoverAt)
  })
})
