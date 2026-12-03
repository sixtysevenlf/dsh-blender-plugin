/**
 * Catalog surface contract.
 *
 * PLAN_CATALOG comes from the public runtime/engine re-export, not from
 * catalog/data.generated.ts source text. capability.lock.json stays the catalog-detail
 * fixture; public-contract.json only carries the op total, so the two are
 * compared on the fields they share.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { PLAN_CATALOG } from '../../runtime/engine'
import { PKG_ROOT } from '../helpers/pkg'

interface PublicContract {
  families: number
  ops: number
}

interface CapabilityLock {
  families_count: number
  ops_count: number
  families: Array<{ f: string; ops: number }>
}

const contractPath = path.join(PKG_ROOT, 'tests', 'fixtures', 'public-contract.json')
const lockPath = path.join(PKG_ROOT, 'tests', 'fixtures', 'capability.lock.json')
const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as PublicContract
const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as CapabilityLock

describe('catalog surface', () => {
  it('exposes unique family names and unique op names per family', () => {
    const familyNames = PLAN_CATALOG.map((family) => family.f)
    expect(new Set(familyNames).size, 'PLAN_CATALOG family names').toBe(familyNames.length)
    expect(familyNames.length, 'PLAN_CATALOG families').toBe(contract.families)
    for (const family of PLAN_CATALOG) {
      const names = family.ops.map((op) => String(op))
      expect(new Set(names).size, 'PLAN_CATALOG[' + family.f + '].ops must be unique').toBe(
        names.length,
      )
    }
    const total = PLAN_CATALOG.reduce((sum, family) => sum + family.ops.length, 0)
    expect(total, 'PLAN_CATALOG ops total vs ' + contractPath).toBe(contract.ops)
    expect(total, 'PLAN_CATALOG ops total').toBe(239)
  })

  it('matches the catalog-detail fixture family by family', () => {
    expect(lock.families_count, lockPath + '.families_count vs PLAN_CATALOG').toBe(
      PLAN_CATALOG.length,
    )
    expect(lock.ops_count, lockPath + '.ops_count vs PLAN_CATALOG').toBe(contract.ops)

    const catalog = new Map(PLAN_CATALOG.map((family) => [family.f, family.ops.length]))
    const fixture = new Map(lock.families.map((family) => [family.f, family.ops]))
    expect(new Set(catalog.keys()), lockPath + '.families[].f vs PLAN_CATALOG').toEqual(
      new Set(fixture.keys()),
    )
    for (const [family, ops] of catalog) {
      expect(ops, lockPath + '.families[' + family + '].ops vs PLAN_CATALOG').toBe(
        fixture.get(family),
      )
    }
    const fixtureTotal = lock.families.reduce((sum, family) => sum + family.ops, 0)
    expect(fixtureTotal, lockPath + '.families[].ops total vs PLAN_CATALOG').toBe(contract.ops)
  })
})
