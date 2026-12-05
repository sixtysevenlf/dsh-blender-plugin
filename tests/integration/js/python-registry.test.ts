/**
 * 1.3 contract: the target address table is derived from one normative source,
 * and the generated projection carries the module/domain/package metadata the
 * runtime reads.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ADDRESSES,
  ADDRESSES_TS,
  SOURCE,
  renderAddresses,
  renderAddressesTs,
  targetAddresses,
} from '../../../scripts/gen/python-registry.mjs'
import { sourceSha256 } from '../../../scripts/gen/source-hash.mjs'
import { PY_ADDRESSES } from '../../../shared/protocol/addresses.generated'

const ROOT = path.resolve(__dirname, '../../..')
const source = JSON.parse(fs.readFileSync(path.join(ROOT, SOURCE), 'utf8'))
const addressDoc = JSON.parse(fs.readFileSync(path.join(ROOT, ADDRESSES), 'utf8'))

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
    const packages = new Set(source.target.packages)
    expect(addressDoc).toEqual({
      version: 1,
      source: SOURCE,
      domains: source.target.domains,
      nonAddresses: source.target.nonAddresses,
      packages: source.target.packages,
      modules: Object.fromEntries(
        Object.keys(source.modules)
          .sort()
          .map((name) => [
            name,
            { domain: source.modules[name].targetDomain, package: packages.has(name) },
          ]),
      ),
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
})
