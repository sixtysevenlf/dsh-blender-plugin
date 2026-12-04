/**
 * 1.3 contract: the target address table is derived from one normative source,
 * the compat projection still reproduces the pre-refactor modules.json, and no
 * runtime reader consumes either projection yet.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ADDRESSES,
  ADDRESSES_TS,
  LEGACY_MODULES,
  SOURCE,
  compatModules,
  renderAddresses,
  renderAddressesTs,
  targetAddresses,
} from '../../../scripts/gen/python-registry.mjs'
import { sourceSha256 } from '../../../scripts/gen/source-hash.mjs'
import { PY_ADDRESSES } from '../../../shared/protocol/addresses.generated'

const ROOT = path.resolve(__dirname, '../../..')
const SCRIPT = path.join(ROOT, 'scripts/gen/python-registry.mjs')
const source = JSON.parse(fs.readFileSync(path.join(ROOT, SOURCE), 'utf8'))
const legacy = JSON.parse(fs.readFileSync(path.join(ROOT, LEGACY_MODULES), 'utf8'))
const addressDoc = JSON.parse(fs.readFileSync(path.join(ROOT, ADDRESSES), 'utf8'))

function run(args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8' })
}

function filesUnder(directory: string, extensions: string[]): string[] {
  const files: string[] = []
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name === 'node_modules') continue
    const absolute = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...filesUnder(absolute, extensions))
    else if (extensions.includes(path.extname(entry.name))) files.push(absolute)
  }
  return files
}

describe('python registry projection', () => {
  it('records seven target domains and the 43-module target/legacy map', () => {
    expect(source.target.domains).toEqual([
      'kernel',
      'workflow',
      'geometry',
      'assembly',
      'render',
      'export',
      'animation',
    ])
    expect(Object.keys(source.modules)).toHaveLength(43)
    for (const [name, module] of Object.entries(source.modules) as [
      string,
      Record<string, string>,
    ][]) {
      expect(module.targetDomain, name + '.targetDomain').toBeTruthy()
      expect(module.legacyDomain, name + '.legacyDomain').toBeTruthy()
      expect(module.legacyModule, name + '.legacyModule').toBeTruthy()
      expect(source.target.domains).toContain(module.targetDomain)
      expect(source.compat.domains).toContain(module.legacyDomain)
    }
    expect(source.modules.planner).toBeUndefined()
    expect(source.modules.plan).toEqual({
      targetDomain: 'workflow',
      legacyDomain: 'core',
      legacyModule: 'planner',
    })
  })

  it('keeps the complete compat map, including the moved domains and plan rename', () => {
    expect(source.compat.domainMap).toEqual({
      kernel: 'core',
      workflow: 'core',
      geometry: 'geometry',
      assembly: 'assembly',
      render: 'render',
      export: 'export',
      animation: 'animation',
    })
    expect(source.modules.motion.targetDomain).toBe('animation')
    expect(source.modules.motion.legacyDomain).toBe('core')
    expect(source.modules.sweep.targetDomain).toBe('geometry')
    expect(source.modules.sweep.legacyDomain).toBe('core')
    expect(source.modules.perf.targetDomain).toBe('render')
    expect(source.modules.perf.legacyDomain).toBe('core')
    expect(source.compat.moduleMap).toMatchObject({
      plan: 'core.planner',
      motion: 'core.motion',
      sweep: 'core.sweep',
      perf: 'core.perf',
      audit: 'core.audit',
      gate: 'core.gate',
      contract: 'core.contract',
    })
    expect(Object.keys(source.compat.moduleMap)).toHaveLength(43)
  })

  it('renders 38 addresses, each mapped to the module in its target domain', () => {
    const addresses = targetAddresses(source)
    expect(Object.keys(addresses)).toHaveLength(38)
    expect(addressDoc).toEqual({
      version: 1,
      source: SOURCE,
      addresses,
    })
    for (const [address, module] of Object.entries(addresses) as [string, string][]) {
      expect(source.modules[module], address).toBeTruthy()
      expect(address).toBe(source.modules[module].targetDomain + '.' + module)
    }
    for (const name of source.target.nonAddresses) {
      expect(Object.values(addresses)).not.toContain(name)
    }
  })

  it('reproduces the current modules.json from the compat projection only', () => {
    const projected = compatModules(source)
    expect(projected).toEqual(legacy)
    expect(JSON.stringify(projected, null, 2) + '\n').toBe(
      fs.readFileSync(path.join(ROOT, LEGACY_MODULES), 'utf8'),
    )
    const shadow = run(['--shadow'])
    expect(shadow.status, shadow.stderr).toBe(0)
    expect(shadow.stdout).toContain('no diff')
    const compat = run(['--compat', '--check'])
    expect(compat.status, compat.stderr).toBe(0)
    expect(compat.stdout).toContain('no diff')
  })

  it('names the first differing key when the shadow input drifts', () => {
    const scratch = path.join(ROOT, 'local-workspace', 'alpha-2d-tmp')
    fs.mkdirSync(scratch, { recursive: true })
    const temp = fs.mkdtempSync(path.join(scratch, 'shadow-'))
    try {
      fs.mkdirSync(path.join(temp, path.dirname(SOURCE)), { recursive: true })
      fs.mkdirSync(path.join(temp, path.dirname(LEGACY_MODULES)), { recursive: true })
      fs.writeFileSync(path.join(temp, SOURCE), JSON.stringify(source, null, 2) + '\n')
      const drifted = structuredClone(legacy) as {
        modules: Record<string, string>
      }
      drifted.modules.sweep = 'render'
      fs.writeFileSync(path.join(temp, LEGACY_MODULES), JSON.stringify(drifted, null, 2) + '\n')
      const result = run(['--shadow', '--root', temp])
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('modules.sweep')
    } finally {
      fs.rmSync(temp, { recursive: true, force: true })
    }
  })

  it('generates addresses.generated.ts from addresses.json', () => {
    const raw = fs.readFileSync(path.join(ROOT, ADDRESSES), 'utf8')
    const expected = renderAddressesTs(addressDoc, sourceSha256(raw))
    expect(fs.readFileSync(path.join(ROOT, ADDRESSES_TS), 'utf8')).toBe(expected)
    expect(expected).toContain('export const PY_ADDRESSES = {')
    expect(expected).toContain("'workflow.plan': 'plan'")
    expect(expected).toContain('export type PythonAddress = keyof typeof PY_ADDRESSES')
    expect(renderAddresses(source).addresses).toEqual(addressDoc.addresses)
  })

  it('loads the generated address table through the module graph', () => {
    expect(PY_ADDRESSES).toEqual(addressDoc.addresses)
  })

  it('keeps the full generator in step with the checked-in projections', () => {
    const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts/gen.mjs'), '--check'], {
      cwd: ROOT,
      encoding: 'utf8',
    })
    expect(result.status, result.stderr).toBe(0)
  })

  it('has no runtime or addon reader for either projection yet', () => {
    const needles = [
      'addresses.generated',
      'contracts/source/python.json',
      'contracts/derived/addresses.json',
    ]
    const hits: string[] = []
    for (const directory of ['runtime', 'blender']) {
      for (const file of filesUnder(path.join(ROOT, directory), [
        '.ts',
        '.mts',
        '.js',
        '.mjs',
        '.py',
      ])) {
        const text = fs.readFileSync(file, 'utf8')
        if (needles.some((needle) => text.includes(needle))) hits.push(path.relative(ROOT, file))
      }
    }
    expect(hits).toEqual([])
  })
})
