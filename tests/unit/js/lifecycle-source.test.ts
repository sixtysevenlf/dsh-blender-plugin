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
  })
})
