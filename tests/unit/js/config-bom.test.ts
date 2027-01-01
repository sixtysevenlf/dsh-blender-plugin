import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadConfigLayers } from '../../../runtime/config/load.js'
import type { ConfigWarning } from '../../../runtime/config/types.js'
import { resolveEffectivePort } from '../../../src/host/backend/index.js'
import { migrateLegacyConfig } from '../../../src/host/config-migration.js'
import { buildUpdatedProfileConfig } from '../../../src/host/port-switch.js'

const BOM = '\uFEFF'
const CONFIG = path.resolve('/cfg/dsh-blender.config.json')

function readOnly(text: string): (file: string) => string {
  return (file) => {
    if (file === CONFIG) return text
    throw new Error('ENOENT')
  }
}

function load(text: string) {
  const warnings: ConfigWarning[] = []
  const layers = loadConfigLayers({
    env: { DSH_BLENDER_CONFIG: CONFIG },
    home: '/home-layer',
    pkgRoot: '/package-layer',
    readFile: readOnly(text),
    warnings,
  })
  return { layers, warnings }
}

describe('dsh-blender.config.json with a UTF-8 BOM', () => {
  const tmpDirs: string[] = []
  afterEach(() => {
    while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true })
  })

  it('is loaded as a config layer without a warning', () => {
    const { layers, warnings } = load(BOM + '{"blenderExe":"D:/Blender/blender.exe"}')
    expect(layers).toMatchObject([
      { id: 'file', path: CONFIG, cfg: { blenderExe: 'D:/Blender/blender.exe' } },
    ])
    expect(warnings).toEqual([])
  })

  it('contributes its Gateway port', () => {
    const resolved = resolveEffectivePort({
      env: { DSH_BLENDER_CONFIG: CONFIG },
      readFile: readOnly(BOM + '{"gatewayPort":41234}'),
    })
    expect(resolved).toMatchObject({ port: 41234, source: 'config_file' })
  })

  it('is migrated from the legacy user location', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-config-bom-'))
    tmpDirs.push(root)
    const homedir = path.join(root, 'user')
    const home = path.join(root, 'profile')
    fs.mkdirSync(path.join(homedir, '.dsh'), { recursive: true })
    fs.mkdirSync(home)
    fs.writeFileSync(
      path.join(homedir, '.dsh', 'dsh-blender.config.json'),
      BOM + '{"blenderExe":"/b/blender"}',
    )
    const env = { DSH_HOME: path.join(root, 'dsh') }
    expect(migrateLegacyConfig({ home, env, homedir })).toMatchObject({ status: 'migrated' })
    const migrated = fs.readFileSync(path.join(home, 'dsh-blender.config.json'), 'utf8')
    expect(JSON.parse(migrated)).toEqual({ blenderExe: '/b/blender' })
  })

  it('keeps its other keys when the port is saved', () => {
    const saved = buildUpdatedProfileConfig(Buffer.from(BOM + '{"blenderExe":"/b/blender"}'), 41234)
    expect(JSON.parse(saved.toString('utf8'))).toEqual({
      blenderExe: '/b/blender',
      gatewayPort: 41234,
    })
  })
})

describe('unusable dsh-blender.config.json', () => {
  it.each(['{"blenderExe":', '[]'])('is reported with its path: %s', (text) => {
    const { layers, warnings } = load(text)
    expect(layers).toEqual([])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(CONFIG)
  })

  it('stays silent when the file does not exist', () => {
    const warnings: ConfigWarning[] = []
    loadConfigLayers({
      env: {},
      home: '/home-layer',
      pkgRoot: '/package-layer',
      readFile: readOnly('{}'),
      warnings,
    })
    expect(warnings).toEqual([])
  })
})
