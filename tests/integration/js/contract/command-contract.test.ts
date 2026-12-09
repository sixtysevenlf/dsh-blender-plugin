import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { COMMAND_CATALOG, COMMAND_CATALOG_OMISSIONS } from '../../../../runtime/catalog/index.js'
import { AddonClient } from '../../../helpers/legacy-flat-addon-client.js'
import { startFakeAddon } from '../../../helpers/fake-addon.mjs'
import { pkgPath } from '../../../helpers/pkg'

// the addon now has one protocol/commands.py declaration; server/protocol derive from it.
// This contract test reads the tree rather than a fixed file list so the split
// into commands/<domain>/ does not make the source scan silently empty.

const addonDir = pkgPath('blender', 'addon', 'dsh_blender_bridge')
const readAddon = (...parts: string[]) => fs.readFileSync(path.join(addonDir, ...parts), 'utf8')
function readTree(dir: string): string {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .map((entry) => {
      const full = path.join(dir, entry.name)
      return entry.isDirectory()
        ? readTree(full)
        : entry.name.endsWith('.py')
          ? fs.readFileSync(full, 'utf8')
          : ''
    })
    .join('\n')
}
const addonSource = readTree(addonDir)
const registrySource = readAddon('generated', 'commands.py')
const protocolSource = readAddon('protocol', '__init__.py')
const dispatchSource = readAddon('dispatch', '__init__.py')
const schemaSource = readAddon('gateway_schema.py')
const coreInfo = readAddon('commands', 'core', '__init__.py')

function registryCommands(): string[] {
  return [...registrySource.matchAll(/CommandSpec\(name="([^"]+)"/g)].map((m) => m[1]!)
}

describe('addon command surface', () => {
  const registered = registryCommands()

  it('publishes 25 catalog commands and 26 wire commands', () => {
    expect(Object.keys(COMMAND_CATALOG)).toHaveLength(25)
    expect(registrySource).toContain('REGISTERED_COMMAND_COUNT = 25')
    expect(registrySource).toContain('WIRE_COMMAND_COUNT = 26')
    expect(registered).toHaveLength(26)
    expect(new Set(registered).size).toBe(26)
    expect(registered).toContain('ping')
    expect(registered.filter((n) => n !== 'ping')).toHaveLength(25)
  })

  it('keeps the host catalog and the addon registry aligned in both directions', () => {
    const host = new Set(Object.keys(COMMAND_CATALOG))
    const registryNames = registered.filter((name) => name !== 'ping')
    const registrySet = new Set(registryNames)
    // Every model-facing catalog entry must exist on the addon wire registry.
    expect([...host].filter((name) => name !== 'ping' && !registrySet.has(name))).toEqual([])
    // Every registered command must be model-facing or explicitly declared omitted.
    const omitted = new Set(COMMAND_CATALOG_OMISSIONS)
    expect(registryNames.filter((name) => !host.has(name))).toEqual([...omitted])
  })

  it('keeps every catalog command in the registry with a real handler', () => {
    const registeredSet = new Set(registered)
    for (const name of Object.keys(COMMAND_CATALOG)) {
      expect(registeredSet.has(name), name).toBe(true)
      if (name === 'ping') continue
      expect(addonSource, name).toContain('def ' + name + '(')
    }
    // ping is the transport probe: its handler is ping_response, not ping().
    expect(registrySource).toContain('handler="ping_response"')
    expect(addonSource).toContain('def ping_response(')
  })

  it('derives the gated commands from the registry and keeps ping off-catalog', () => {
    expect(registrySource).toContain('GATE_PROPERTIES')
    expect(registrySource).toContain('"polyhaven"')
    expect(registrySource).toContain('"hyper3d"')
    expect(registrySource).toContain('"sketchfab"')
    expect(registrySource).toContain('"polypizza"')
    expect(registrySource).toContain('"hunyuan"')
    expect(COMMAND_CATALOG.ping).toBeUndefined()
    expect(COMMAND_CATALOG.get_polyhaven_asset_preview).toBeUndefined()
    expect(addonSource).toContain('WIRE_SPECS')
    expect(addonSource).toContain('gate_property')
  })

  it('consumers read the generated projection, not a hand-written shell', () => {
    const consumers = [
      ['blender', 'addon', 'dsh_blender_bridge', 'server.py'],
      ['blender', 'addon', 'dsh_blender_bridge', 'protocol', '__init__.py'],
      ['blender', 'addon', 'dsh_blender_bridge', 'dispatch', '__init__.py'],
      ['runtime', 'http', 'middleware.ts'],
      ['runtime', 'http', 'routes', 'commands.ts'],
    ]
    for (const parts of consumers) {
      const file = pkgPath(...parts)
      const source = fs.readFileSync(file, 'utf8')
      expect(source, file).not.toMatch(/command_registry|runtime\/catalog\/commands\.ts/)
      expect(source, file).not.toMatch(/COMMAND_CATALOG\s*=\s*\{/)
    }
    const server = fs.readFileSync(
      pkgPath('blender', 'addon', 'dsh_blender_bridge', 'server.py'),
      'utf8',
    )
    expect(server).not.toMatch(/command_registry/)
  })

  it('gates every network command through the registry gate metadata', () => {
    const gated = [
      'get_polyhaven_categories',
      'search_polyhaven_assets',
      'poll_rodin_job_status',
      'search_sketchfab_models',
      'get_sketchfab_model_preview',
      'search_polypizza_models',
      'poll_hunyuan_job_status',
    ]
    expect(gated).toHaveLength(7)
    for (const name of gated) expect(registrySource, name).toContain('"' + name + '"')
    for (const name of gated) expect(COMMAND_CATALOG[name]?.gate, name).toBeTruthy()
    // All seven gated commands are read-only network queries; the count is
    // pinned so a lost or renamed gate cannot pass silently.
    const allGated = Object.keys(COMMAND_CATALOG).filter((n) => COMMAND_CATALOG[n]?.gate)
    expect(allGated).toHaveLength(7)
    for (const name of gated) expect(allGated, name).toContain(name)
  })

  it('pauses every non-read command and keeps read-only ones safe', () => {
    expect(schemaSource).toContain('ADDON_PROTOCOL_VERSION = 13')
    expect(protocolSource).toContain('is_pause_safe_command')
    expect(registrySource).toContain('PAUSE_SAFE_EXTRA')
    expect(registrySource).toContain('"ping"')
    expect(protocolSource).toContain('if cmd.startswith("get_"):')
    // 6.5: the pause gate lives on the single dispatch path, not in server.py.
    expect(dispatchSource).toContain('is_pause_safe_command')
  })

  it('advertises protocol 13 with capabilities derived from the command registry', () => {
    expect(schemaSource).toMatch(/ADDON_PROTOCOL_VERSION\s*=\s*13/)
    expect(coreInfo).toContain('"protocol_version": ADDON_PROTOCOL_VERSION')
    // the handshake must not drift back to a hardcoded capability list.
    expect(coreInfo).toMatch(/"capabilities":\s*sorted\(COMMAND_NAMES\)/)
    expect(coreInfo).not.toMatch(/"capabilities":\s*sorted\(\[/)
    expect(coreInfo).toMatch(/from \.\.\.generated\.commands import COMMAND_NAMES/)
  })
})

describe('addon client command round-trip', () => {
  let addon: Awaited<ReturnType<typeof startFakeAddon>>
  let client: any

  afterAll(async () => {
    client?.close()
    await addon?.close()
  })

  it('performs the flat handshake over a real TCP socket', async () => {
    addon = await startFakeAddon()
    client = new AddonClient({ host: '127.0.0.1', port: addon.port })
    const info = await client.send('get_addon_info', {}, 3000)
    expect(info.protocol).toBe(13)
    const pong = await client.send('ping', {}, 3000)
    expect(pong).toMatchObject({ pong: true, server: 'fake-addon' })
  })

  it('propagates addon error envelopes without rewriting them', async () => {
    await expect(client.send('fail', {}, 3000)).rejects.toThrow('fake addon failure')
  })
})
