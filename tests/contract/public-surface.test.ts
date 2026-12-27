/**
 * Public surface fixture.
 *
 * tests/fixtures/public-contract.json is the public-surface fixture;
 * tests/fixtures/capability.lock.json remains the catalog-detail fixture.
 * They are not substitutes: this test compares the overlapping fields (tool
 * names, family/op totals) and never treats either file as the only source of
 * truth.
 *
 * The test reads JSON fixtures only. It does not read TypeScript source text
 * and does not import tool execution internals.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { TOOL_ACTION_SETS, TOOL_NAMES } from '../../src/tools/action-sets'
import { PKG_ROOT } from '../helpers/pkg'

interface PublicContract {
  tools: number
  toolNames: string[]
  toolActions: Record<string, string[]>
  routes: number
  routeDefs: number
  families: number
  ops: number
  commands: number
  wireCommands: number
  protocol: number
  addon: string
  legacyAddon: string
  legacyAddonSha256: string
}

interface CapabilityLock {
  families_count: number
  ops_count: number
  tools_count: number
  tools: string[]
  families: Array<{ f: string; ops: number }>
}

const contractPath = path.join(PKG_ROOT, 'tests', 'fixtures', 'public-contract.json')
const lockPath = path.join(PKG_ROOT, 'tests', 'fixtures', 'capability.lock.json')
const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as PublicContract
const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as CapabilityLock

describe('public surface', () => {
  it('fixes the six tool names from the public export', () => {
    expect(contract.tools, contractPath + '.tools').toBe(6)
    expect(contract.tools, contractPath + '.tools vs TOOL_NAMES').toBe(TOOL_NAMES.length)
    expect(contract.toolNames, contractPath + '.toolNames vs TOOL_NAMES').toEqual([...TOOL_NAMES])
    expect([...TOOL_NAMES].sort(), 'TOOL_NAMES must stay sorted').toEqual([...TOOL_NAMES])
  })

  it('fixes every action set from the public export', () => {
    const exported = Object.fromEntries(
      TOOL_NAMES.map((name) => [name, [...TOOL_ACTION_SETS[name]]]),
    ) as Record<string, string[]>
    expect(contract.toolActions, contractPath + '.toolActions vs TOOL_ACTION_SETS').toEqual(
      exported,
    )
    expect(Object.keys(contract.toolActions).sort()).toEqual([...TOOL_NAMES])
    expect(contract.toolActions.blender_inspect).toEqual([])
    expect(contract.toolActions.blender_py).toEqual([])
    expect(contract.toolActions.blender_see).toEqual([])
  })

  it('agrees with the catalog-detail fixture on overlapping fields', () => {
    expect(lock.tools_count, lockPath + '.tools_count vs ' + contractPath + '.tools').toBe(
      contract.tools,
    )
    expect(lock.tools, lockPath + '.tools vs ' + contractPath + '.toolNames').toEqual(
      contract.toolNames,
    )
    expect(lock.families_count, lockPath + '.families_count vs ' + contractPath + '.families').toBe(
      contract.families,
    )
    expect(lock.ops_count, lockPath + '.ops_count vs ' + contractPath + '.ops').toBe(contract.ops)
    expect(lock.families, lockPath + '.families').toHaveLength(contract.families)
    expect(lock.ops_count, lockPath + '.ops_count').toBe(246)
    expect(lock.families_count, lockPath + '.families_count').toBe(37)

    const familyNames = lock.families.map((family) => family.f)
    expect(new Set(familyNames).size, lockPath + '.families[].f must be unique').toBe(
      familyNames.length,
    )
    expect(new Set(familyNames).size, lockPath + '.families[].f set').toBe(lock.families_count)
    for (const family of lock.families) {
      expect(Number.isInteger(family.ops), lockPath + '.families[' + family.f + '].ops').toBe(true)
      expect(family.ops, lockPath + '.families[' + family.f + '].ops').toBeGreaterThan(0)
    }
    const total = lock.families.reduce((sum, family) => sum + family.ops, 0)
    expect(total, lockPath + '.families[].ops sum vs ' + contractPath + '.ops').toBe(contract.ops)
  })
})
