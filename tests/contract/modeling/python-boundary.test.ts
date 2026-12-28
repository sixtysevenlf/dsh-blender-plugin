import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_ROOT } from '../../../scripts/gen.mjs'
import { render } from '../../../scripts/gen/python-registry.mjs'
import { pkgPath } from '../../helpers/pkg'

const counts = JSON.parse(
  fs.readFileSync(pkgPath('tests/fixtures/modeling/contract-generation.json'), 'utf8'),
).python.counts as Record<string, number>

async function generated() {
  const result = await render(DEFAULT_ROOT)
  return new Map<string, string>(
    result.files.map(({ file, content }: { file: string; content: string }) => [file, content]),
  )
}

const PUBLIC_DOMAINS = [
  'kernel',
  'workflow',
  'geometry',
  'assembly',
  'render',
  'export',
  'animation',
]
const P_ACTIONS = [
  'modeling_boolean_add',
  'modeling_bevel_add',
  'modeling_bevel_set',
  'modeling_modifier_bake',
  'modeling_modifier_enable',
  'modeling_modifier_list',
  'modeling_modifier_move',
  'modeling_modifier_remove',
  'modeling_observe',
]
const GRAPH_P_ACTIONS = [
  'modeling_gn_catalog',
  'modeling_gn_inspect',
  'modeling_gn_sample',
  'modeling_gn_create',
  'modeling_gn_add',
  'modeling_gn_property',
  'modeling_gn_default',
  'modeling_gn_connect',
  'modeling_gn_expose',
  'modeling_gn_attach',
  'modeling_gn_value',
]
const ALL_P_ACTIONS = [...P_ACTIONS, ...GRAPH_P_ACTIONS]
const EVALUATE_ACTION = 'modeling_evaluate'
const BOX_CREATE_ACTION = 'modeling_box_create'
const FULL_P_ACTIONS = [...ALL_P_ACTIONS, EVALUATE_ACTION, BOX_CREATE_ACTION]

describe('python private modeling boundary', () => {
  it('declares target.internalDomains and keeps seven public domains, 44 modules and 39 addresses', async () => {
    expect(counts).toMatchObject({
      publicDomains: 7,
      modules: 44,
      compatDomains: 6,
      compatDomainMap: 7,
      compatModuleMap: 43,
      addresses: 39,
      modelingActions: 22,
      importlinterContracts: 3,
      internalDomainsFieldLines: 1,
    })
    const source = JSON.parse(fs.readFileSync(pkgPath('contracts/source/python.json'), 'utf8'))
    expect(source.target.domains).toEqual(PUBLIC_DOMAINS)
    expect(source.target.internalDomains).toEqual(['modeling'])
    expect(Object.keys(source.modules)).toHaveLength(counts.modules)
    expect(source.modules.modeling).toBeUndefined()
    expect(source.compat.domains).toEqual([
      'core',
      'geometry',
      'assembly',
      'render',
      'export',
      'animation',
    ])
    expect(Object.keys(source.compat.domainMap)).toHaveLength(counts.compatDomainMap)
    expect(Object.keys(source.compat.moduleMap)).toHaveLength(counts.compatModuleMap)

    const addresses = JSON.parse(
      fs.readFileSync(pkgPath('contracts/derived/addresses.json'), 'utf8'),
    )
    expect(addresses.domains).toEqual(PUBLIC_DOMAINS)
    expect(Object.keys(addresses.addresses)).toHaveLength(counts.addresses)
    expect(Object.keys(addresses.modules)).toHaveLength(counts.modules)
    expect(JSON.stringify(addresses)).not.toContain('modeling')
    const rendered = await generated()
    expect(rendered.get('shared/protocol/addresses.generated.ts')).not.toContain('modeling')

    const registry = rendered.get('blender/python/dsh_blender_runtime/generated/registry.py')!
    expect(registry).toContain('\nDOMAINS = ' + JSON.stringify(PUBLIC_DOMAINS) + '\n')
    expect(registry).toContain('\nINTERNAL_DOMAINS = ["modeling"]\n')
    expect(registry).not.toContain("'domain': 'modeling'")
    expect(registry).not.toContain("'modeling.")
    expect((registry.match(/'module':/g) ?? []).length).toBe(counts.modules)
    for (const op of FULL_P_ACTIONS) expect(registry).toContain('"' + op + '"')
  })

  it('declares the four-layer import contract and keeps the other three-layer restrictions', () => {
    const text = fs.readFileSync(pkgPath('pyproject.toml'), 'utf8')
    expect(text).toContain('root_packages = ["dsh_blender_runtime", "dsh_blender_bridge"]')
    expect(text).toContain('include_external_packages = true')
    expect(text.split('[[tool.importlinter.contracts]]').slice(1)).toHaveLength(
      counts.importlinterContracts,
    )
    expect(text).toContain(
      'layers = ["animation | assembly | export | geometry | render", "modeling", "workflow", "kernel"]',
    )
    expect(text).toContain('exhaustive = true')
    expect(text).toContain('exhaustive_ignores = ["_migration"]')
    expect(text).toContain('source_modules = ["dsh_blender_bridge.assets.io"]')
    expect(text).toContain('forbidden_modules = ["dsh_blender_bridge.commands"]')
    expect(text).toContain('source_modules = ["dsh_blender_bridge.ui.panels"]')
    expect(text).toContain('forbidden_modules = ["dsh_blender_bridge.integrations"]')
    expect(text).toContain('allow_indirect_imports = true')
  })

  it('projects the exact private capabilities without adding public module addresses', async () => {
    const rendered = await generated()
    const registry = rendered.get('blender/python/dsh_blender_runtime/generated/registry.py')!
    const actions = JSON.parse(registry.split('\nMODELING_ACTIONS = ')[1]) as Record<
      string,
      { op: string; owner: string; tier: string }
    >
    expect(counts.modelingActions).toBe(22)
    expect((registry.match(/"op": "modeling_/g) ?? []).length).toBe(22)
    expect(Object.keys(actions).sort()).toEqual([...FULL_P_ACTIONS].sort())
    expect(Object.keys(actions).slice(0, 9).sort()).toEqual([...P_ACTIONS].sort())
    expect(Object.keys(actions).slice(9, 20)).toEqual([...GRAPH_P_ACTIONS])
    expect(Object.keys(actions).slice(20, 21)).toEqual([EVALUATE_ACTION])
    expect(Object.keys(actions).slice(21)).toEqual([BOX_CREATE_ACTION])
    for (const op of FULL_P_ACTIONS) {
      const read = [
        'modeling_observe',
        'modeling_modifier_list',
        'modeling_gn_catalog',
        'modeling_gn_inspect',
        'modeling_gn_sample',
        EVALUATE_ACTION,
      ].includes(op)
      expect(actions[op], op).toMatchObject({
        op,
        owner: 'P',
        tier: 'blender-session',
        effect: read ? 'read' : 'write',
        roles: ['main', 'sub'],
      })
    }
  })

  it('projects all twenty-two P actions with 44 modules and 39 addresses without public graph addresses', async () => {
    expect(counts.publicDomains).toBe(7)
    expect(counts.modules).toBe(44)
    expect(counts.addresses).toBe(39)
    expect(counts.modelingActions).toBe(22)
    const source = JSON.parse(fs.readFileSync(pkgPath('contracts/source/python.json'), 'utf8'))
    expect(Object.keys(source.modules)).toHaveLength(44)
    const addresses = JSON.parse(
      fs.readFileSync(pkgPath('contracts/derived/addresses.json'), 'utf8'),
    )
    expect(Object.keys(addresses.addresses)).toHaveLength(39)
    expect(Object.keys(addresses.modules)).toHaveLength(44)
    const rendered = await generated()
    const registry = rendered.get('blender/python/dsh_blender_runtime/generated/registry.py')!
    const actions = JSON.parse(registry.split('\nMODELING_ACTIONS = ')[1]) as Record<
      string,
      { op: string; owner: string; tier: string; effect: string; roles: string[] }
    >
    expect(Object.keys(actions).sort()).toEqual([...FULL_P_ACTIONS].sort())
    expect(Object.keys(actions).slice(9, 20)).toEqual([...GRAPH_P_ACTIONS])
    expect(Object.keys(actions).slice(20, 21)).toEqual([EVALUATE_ACTION])
    expect(Object.keys(actions).slice(21)).toEqual([BOX_CREATE_ACTION])
    expect(Object.keys(actions).slice(0, 9).sort()).toEqual([...P_ACTIONS].sort())
    expect((registry.match(/"op": "modeling_/g) ?? []).length).toBe(22)
    expect((registry.match(/'module':/g) ?? []).length).toBe(44)
    for (const op of FULL_P_ACTIONS) {
      const read = [
        'modeling_observe',
        'modeling_modifier_list',
        'modeling_gn_catalog',
        'modeling_gn_inspect',
        'modeling_gn_sample',
        EVALUATE_ACTION,
      ].includes(op)
      expect(actions[op], op).toMatchObject({
        op,
        owner: 'P',
        tier: 'blender-session',
        effect: read ? 'read' : 'write',
        roles: ['main', 'sub'],
      })
    }
  })

  it('appends the single read-only evaluation action and base primitive to the 22 P union while keeping 44 modules and 39 addresses', async () => {
    expect(counts.publicDomains).toBe(7)
    expect(counts.modules).toBe(44)
    expect(counts.addresses).toBe(39)
    expect(counts.modelingActions).toBe(22)
    const rendered = await generated()
    const registry = rendered.get('blender/python/dsh_blender_runtime/generated/registry.py')!
    const actions = JSON.parse(registry.split('\nMODELING_ACTIONS = ')[1]) as Record<
      string,
      { op: string; owner: string; tier: string; effect: string; roles: string[] }
    >
    expect(Object.keys(actions).sort()).toEqual([...FULL_P_ACTIONS].sort())
    expect(Object.keys(actions).slice(0, 9).sort()).toEqual([...P_ACTIONS].sort())
    expect(Object.keys(actions).slice(9, 20)).toEqual([...GRAPH_P_ACTIONS])
    expect(Object.keys(actions).slice(20, 21)).toEqual([EVALUATE_ACTION])
    expect(Object.keys(actions).slice(21)).toEqual([BOX_CREATE_ACTION])
    expect((registry.match(/"op": "modeling_/g) ?? []).length).toBe(22)
    expect((registry.match(/'module':/g) ?? []).length).toBe(44)
    expect(actions[EVALUATE_ACTION]).toMatchObject({
      op: EVALUATE_ACTION,
      owner: 'P',
      tier: 'blender-session',
      effect: 'read',
      roles: ['main', 'sub'],
    })
    expect(actions[BOX_CREATE_ACTION]).toMatchObject({
      op: BOX_CREATE_ACTION,
      owner: 'P',
      tier: 'blender-session',
      effect: 'write',
      roles: ['main', 'sub'],
    })
    const source = JSON.parse(fs.readFileSync(pkgPath('contracts/source/python.json'), 'utf8'))
    expect(Object.keys(source.modules)).toHaveLength(44)
    expect(JSON.stringify(source)).not.toContain('evaluate')
    expect(JSON.stringify(source)).not.toContain('box_create')
    const addresses = JSON.parse(
      fs.readFileSync(pkgPath('contracts/derived/addresses.json'), 'utf8'),
    )
    expect(Object.keys(addresses.addresses)).toHaveLength(39)
    expect(Object.keys(addresses.modules)).toHaveLength(44)
    expect(JSON.stringify(addresses)).not.toContain('evaluate')
    expect(JSON.stringify(addresses)).not.toContain('box_create')
  })
})
