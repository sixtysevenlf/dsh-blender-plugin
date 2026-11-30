import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveHttpPort } from '../../../src/host/backend/index'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bom-'))
const file = path.join(dir, 'dsh-blender.config.json')
fs.writeFileSync(file, '\uFEFF{"blenderExe":"/opt/blender/blender","gatewayPort":41234}', 'utf8')

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('config file with a UTF-8 BOM', () => {
  it('is read by the runtime config', async () => {
    vi.stubEnv('DSH_BLENDER_CONFIG', file)
    vi.stubEnv('DSH_BLENDER_EXE', '')
    vi.resetModules()
    const { CFG } = await import('../../../runtime/config.js')
    expect(CFG.source.configFile).toBe(file)
    expect(CFG.blenderExe).toBe('/opt/blender/blender')
  })

  it('is read when the host resolves the port', () => {
    vi.stubEnv('DSH_BLENDER_CONFIG', file)
    vi.stubEnv('DSH_BLENDER_GATEWAY_PORT', '')
    vi.stubEnv('DSH_BLENDER_HTTP_PORT', '')
    expect(resolveHttpPort()).toBe(41234)
  })
})
