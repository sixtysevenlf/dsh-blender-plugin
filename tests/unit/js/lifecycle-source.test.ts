import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { pkgPath } from '../../helpers/pkg'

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

describe('lifecycle source contract', () => {
  it('keeps the watchdog cadence and two-miss threshold without a global lease renewal', () => {
    expect(indexSource).toContain('setInterval')
    expect(indexSource).toContain('15000')
    expect(indexSource).toContain('probeMisses >= 2')
    expect(indexSource).not.toContain('renewOnly')
    expect(indexSource).toContain('SIGKILL')
    expect(indexSource).toContain('backend')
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
    expect(gatewayLifecycleSource).toContain("code === 'EADDRINUSE'")
    expect(gatewayLifecycleSource).toContain('GATEWAY_IN_USE')
    expect(gatewayLifecycleSource).toContain('port_conflict')
    expect(gatewayLifecycleSource).toContain("process.once('SIGTERM', shutdown)")
    expect(gatewayLifecycleSource).toContain('stopGateway(app)')
  })
})
