/**
 * 1.3 contract: the target address table is derived from one normative source,
 * and the generated projection carries the module/domain/package metadata the
 * runtime reads.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ADDRESSES,
  ADDRESSES_TS,
  OPS,
  SOURCE,
  addressDrift,
  renderAddresses,
  renderAddressesTs,
  targetAddresses,
  DISPATCH_SPECS,
  validateDispatchSpec,
  validateDispatchSpecs,
} from '../../../scripts/gen/python-registry.mjs'
import { sourceSha256 } from '../../../scripts/gen/source-hash.mjs'
import { PY_ADDRESSES } from '../../../shared/protocol/addresses.generated'

const ROOT = path.resolve(__dirname, '../../..')
const source = JSON.parse(fs.readFileSync(path.join(ROOT, SOURCE), 'utf8'))
const addressDoc = JSON.parse(fs.readFileSync(path.join(ROOT, ADDRESSES), 'utf8'))

const expectedRetired: Record<string, string> = {}
for (const name of Object.keys(source.modules).sort()) {
  const old = source.compat.moduleMap[name] as string | undefined
  const target = source.modules[name].targetDomain + '.' + name
  if (old === undefined) continue
  if (old !== target) expectedRetired[old] = target
}

describe('python registry projection', () => {
  it('records seven target domains and the 44-module target/legacy map', () => {
    expect(source.target.domains).toEqual([
      'kernel',
      'workflow',
      'geometry',
      'assembly',
      'render',
      'export',
      'animation',
    ])
    expect(Object.keys(source.modules)).toHaveLength(44)
    for (const [name, module] of Object.entries(source.modules) as [
      string,
      Record<string, string>,
    ][]) {
      expect(module.targetDomain, name + '.targetDomain').toBeTruthy()
      expect(source.target.domains).toContain(module.targetDomain)
      if (name === 'asset') {
        expect(module, 'asset').toEqual({ targetDomain: 'workflow' })
        expect(source.compat.moduleMap[name]).toBeUndefined()
        expect(source.compat.packages).not.toContain(name)
      } else {
        expect(module.legacyDomain, name + '.legacyDomain').toBeTruthy()
        expect(module.legacyModule, name + '.legacyModule').toBeTruthy()
        expect(source.compat.domains).toContain(module.legacyDomain)
      }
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

  it('renders 39 addresses, each mapped to the module in its target domain', () => {
    const addresses = targetAddresses(source)
    expect(Object.keys(addresses)).toHaveLength(39)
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
      retired: expectedRetired,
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

  it('derives the retired table from the compat map without changing addresses', () => {
    expect(Object.keys(expectedRetired)).toHaveLength(16)
    expect(Object.keys(expectedRetired).every((old) => old.startsWith('core.'))).toBe(true)
    expect(addressDoc.retired).toEqual(expectedRetired)
    expect(addressDoc.addresses).toEqual(targetAddresses(source))
    expect(Object.keys(addressDoc.retired)).not.toContain('core.open3d_check')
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

  it('rejects a module without a literal API instead of guessing an address', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-addresses-'))
    const dir = path.join(root, 'blender', 'python', 'dsh_blender_runtime', 'geometry')
    fs.mkdirSync(dir, { recursive: true })
    const config = {
      target: {
        domains: source.target.domains,
        nonAddresses: [],
        packages: [],
        packageRoot: source.target.packageRoot,
      },
      modules: {
        with_api: { targetDomain: 'geometry', legacyDomain: 'geometry', legacyModule: 'with_api' },
        no_api: { targetDomain: 'geometry', legacyDomain: 'geometry', legacyModule: 'no_api' },
      },
    }
    const write = (name: string, body: string) =>
      fs.writeFileSync(path.join(dir, name + '.py'), body, 'utf8')
    try {
      write(
        'with_api',
        'def run():\n    return 1\n\nAPI = api({"version": 1, "ops": {"run": run}})\n',
      )
      write('no_api', 'def run():\n    return 1\n')
      expect(() => targetAddresses(config, root)).toThrow(/no_api/)

      // Removing the literal API removes the address, and the generator names it.
      write(
        'no_api',
        'def run():\n    return 1\n\nAPI = api({"version": 1, "ops": {"run": run}})\n',
      )
      expect(Object.keys(targetAddresses(config, root))).toEqual([
        'geometry.no_api',
        'geometry.with_api',
      ])
      // Both generated projections come from this one document, so the JSON
      // table and the TypeScript projection drop the address together.
      const rendered = renderAddresses(config, root)
      expect(rendered.addresses['geometry.no_api']).toBe('no_api')
      expect(renderAddressesTs(rendered, 'hash')).toContain("'geometry.no_api': 'no_api'")
      write('no_api', 'def run():\n    return 1\n')
      expect(() => targetAddresses(config, root)).toThrow(/geometry\.no_api|no_api/)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('names a removed address when the generated table is stale', () => {
    const drift = addressDrift(
      { addresses: { 'geometry.geo': 'geo', 'render.qc': 'qc' } },
      { addresses: { 'geometry.geo': 'geo' } },
    )
    expect(drift.removed).toEqual(['render.qc'])
    expect(drift.added).toEqual([])
    expect(addressDrift(addressDoc, addressDoc)).toEqual({ removed: [], added: [] })
  })

  it('validates every dispatch location without accepting op-name fields', () => {
    expect(() => validateDispatchSpecs(ROOT, source)).not.toThrow()
    for (const [name, spec] of Object.entries(DISPATCH_SPECS) as [
      string,
      Record<string, unknown>,
    ][]) {
      expect(source.modules[name], name).toBeTruthy()
      expect(spec).not.toHaveProperty('ops')
      for (const key of Object.keys(spec)) {
        expect(['file', 'function', 'kind', 'var', 'family', 'prefix']).toContain(key)
      }
    }

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-dispatch-spec-'))
    const dir = path.join(root, 'blender', 'python', 'dsh_blender_runtime', 'geometry')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'probe.py'),
      'def probe_fn():\n    return {"alpha": probe_fn}\n',
      'utf8',
    )
    const config = {
      target: { packages: [] },
      modules: {
        probe: { targetDomain: 'geometry', legacyDomain: 'geometry', legacyModule: 'probe' },
      },
    }
    try {
      expect(() =>
        validateDispatchSpec(root, config, 'probe', {
          file: 'missing.py',
          function: 'probe_fn',
          kind: 'return',
          family: 'probe',
        }),
      ).toThrow(/probe.*missing\.py/)
      expect(() =>
        validateDispatchSpec(root, config, 'probe', {
          file: 'probe.py',
          function: 'missing',
          kind: 'return',
          family: 'probe',
        }),
      ).toThrow(/probe.*missing/)
      expect(() =>
        validateDispatchSpec(root, config, 'probe', {
          file: 'probe.py',
          function: 'probe_fn',
          kind: 'dict',
          var: 'nope',
          family: 'probe',
        }),
      ).toThrow(/probe.*nope/)
      expect(() =>
        validateDispatchSpec(root, config, 'probe', {
          file: 'probe.py',
          function: 'probe_fn',
          kind: 'return',
          family: 'probe',
          ops: ['alpha'],
        }),
      ).toThrow(/unexpected field ops/)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('projects seventeen dispatch-only rows and the API-backed qc_render help', () => {
    const doc = JSON.parse(fs.readFileSync(path.join(ROOT, OPS), 'utf8'))
    const dispatchRows = doc.ops.filter((row: { kind?: string }) => row.kind === 'dispatch')
    expect(dispatchRows).toHaveLength(17)
    expect(
      dispatchRows.map((row: { family: string; op: string }) => row.family + '.' + row.op).sort(),
    ).toEqual([
      'gui.frame',
      'gui.open',
      'gui.shading',
      'img.rectify',
      'plan.validate',
      'qc.align_iou',
      'qc.compare_auto',
      'qc.robustness_check',
      'qc_render.catalog',
      'qc_render.views',
      'shape.panels',
      'shape.regions',
      'vehicle.fit',
      'vehicle.loft',
      'vehicle.panels',
      'vehicle.regions',
      'vehicle.sections',
    ])
    for (const row of dispatchRows) {
      expect(row.target, row.family + '.' + row.op).toBeTruthy()
      expect(row.signature, row.family + '.' + row.op).toBeTruthy()
      expect(row.catalog, row.family + '.' + row.op).toBe(true)
    }
    const qcr = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'contracts/source/catalog.json'), 'utf8'),
    ).families.find((family: { f: string }) => family.f === 'qc_render')
    expect(qcr.aliases.help).toBe('render_help')
    expect(
      doc.ops.some(
        (row: { family: string; op: string }) => row.family === 'qc_render' && row.op === 'help',
      ),
    ).toBe(false)
    const help = doc.ops.filter(
      (row: { family: string; op: string; kind: string }) =>
        row.family === 'render' && row.op === 'help',
    )
    expect(help).toHaveLength(1)
    expect(help[0].kind).toBe('api')
    expect(help[0].target).toBe('qc_render_help')
    expect(help[0].catalog).toBe(true)
    const hostOnly = [
      'ext.gltf_validate',
      'ext.ext_mesh_check',
      'render_guard.render_state',
      'render_guard.render_wait',
      'render_guard.render_reset',
      'render_guard.render_guard_install',
      'render_guard.render_guard_selftest',
      'vision.status',
      'vision.analyze',
      'vision.compare',
      'vision.detect',
      'vision.track',
      'vision.pass',
      'vision.selftest',
      'vision.help',
    ]
    const keys = new Set(
      doc.ops.map((row: { family: string; op: string }) => row.family + '.' + row.op),
    )
    for (const key of hostOnly) expect(keys.has(key), key).toBe(false)
  })

  it('keeps the full generator in step with the checked-in projections', () => {
    const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts/gen.mjs'), '--check'], {
      cwd: ROOT,
      encoding: 'utf8',
    })
    expect(result.status, result.stderr).toBe(0)
  })
})
