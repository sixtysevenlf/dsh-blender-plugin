import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { pkgPath } from '../../helpers/pkg'

const read = (file: string) => fs.readFileSync(pkgPath(...file.split('/')), 'utf8')
const readJson = (file: string) => JSON.parse(read(file)) as Record<string, any>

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

describe('python private modeling boundary', () => {
  it('declares target.internalDomains and keeps seven public domains, 43 modules and 38 addresses', () => {
    const source = readJson('contracts/source/python.json')
    expect(source.target.domains).toEqual(PUBLIC_DOMAINS)
    expect(source.target.internalDomains).toEqual(['modeling'])
    expect(Object.keys(source.modules)).toHaveLength(43)
    expect(source.modules.modeling).toBeUndefined()
    expect(source.compat.domains).toEqual([
      'core',
      'geometry',
      'assembly',
      'render',
      'export',
      'animation',
    ])
    expect(Object.keys(source.compat.domainMap)).toHaveLength(7)
    expect(Object.keys(source.compat.moduleMap)).toHaveLength(43)

    const addresses = readJson('contracts/derived/addresses.json')
    expect(addresses.domains).toEqual(PUBLIC_DOMAINS)
    expect(Object.keys(addresses.addresses)).toHaveLength(38)
    expect(Object.keys(addresses.modules)).toHaveLength(43)
    expect(JSON.stringify(addresses)).not.toContain('modeling')
    expect(read('shared/protocol/addresses.generated.ts')).not.toContain('modeling')

    const registry = read('blender/python/dsh_blender_runtime/generated/registry.py')
    expect(registry).toContain('\nDOMAINS = ' + JSON.stringify(PUBLIC_DOMAINS) + '\n')
    expect(registry).toContain('\nINTERNAL_DOMAINS = ["modeling"]\n')
    expect(registry).not.toContain("'domain': 'modeling'")
    expect(registry).not.toContain("'modeling.")
    expect((registry.match(/'module':/g) ?? []).length).toBe(43)
    for (const op of P_ACTIONS) expect(registry).toContain('"' + op + '"')
  })

  it('declares the four-layer import contract and keeps the other three-layer restrictions', () => {
    const text = read('pyproject.toml')
    expect(text).toContain('root_packages = ["dsh_blender_runtime", "dsh_blender_bridge"]')
    expect(text).toContain('include_external_packages = true')
    expect(
      text.split('[[tool.importlinter.contracts]]').slice(1),
    ).toHaveLength(3)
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

  it('ships a lazy private modeling package with a real generated-capability query', () => {
    const init = read('blender/python/dsh_blender_runtime/modeling/__init__.py')
    expect(init).toMatch(/^# -\*- coding: utf-8 -\*-/)
    expect(init).not.toMatch(/^\s*(?:import|from)\s+(?:bpy|bmesh|numpy)\b/m)
    expect(init).toContain('MODELING_ACTIONS')
    expect(init).toContain('def declared_capabilities')
    expect(init).toContain('def declared_capability_names')
    expect(init).toContain('PRIVATE_DOMAIN = "modeling"')
    expect(init).not.toMatch(/^\s*(?:import|from)\s+dsh_blender_runtime\.(?!generated)/m)
    const registry = read('blender/python/dsh_blender_runtime/generated/registry.py')
    expect((registry.match(/"op": "modeling_/g) ?? []).length).toBe(9)
  })
})
