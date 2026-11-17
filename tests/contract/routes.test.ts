/**
 * Route surface contract.
 *
 * CONTRACT_ROUTES is the stable 29-path surface; createRoutes returns the 23
 * RouteDef objects that implement it. Counts come from the public fixture, not
 * from literals in this file. Handler and gate metadata stay with the runtime
 * owner; this test checks path coverage and RouteDef shape only.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { CONTRACT_ROUTES, createRoutes } from '../../runtime/http/routes/index'
import type { HttpRouteDeps } from '../../runtime/http/routes/deps'
import type { RouteDef } from '../../runtime/http/router'
import { PKG_ROOT } from '../helpers/pkg'

interface PublicContract {
  routes: number
  routeDefs: number
}

const contractPath = path.join(PKG_ROOT, 'tests', 'fixtures', 'public-contract.json')
const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as PublicContract

const defs: RouteDef[] = createRoutes({} as unknown as HttpRouteDeps)

function coveredPaths(def: RouteDef): string[] {
  const covered = [...(def.paths ?? [])]
  if (def.exact) covered.push(def.exact)
  if (def.prefix) {
    for (const route of CONTRACT_ROUTES) {
      if (route.startsWith(def.prefix)) covered.push(route)
    }
  }
  return covered
}

describe('route surface', () => {
  it('keeps CONTRACT_ROUTES a unique path set matching the fixture', () => {
    expect(CONTRACT_ROUTES, 'CONTRACT_ROUTES').toHaveLength(contract.routes)
    expect(new Set(CONTRACT_ROUTES).size, 'CONTRACT_ROUTES must be unique').toBe(
      CONTRACT_ROUTES.length,
    )
    for (const route of CONTRACT_ROUTES) {
      expect(route.startsWith('/'), 'route must start with /: ' + route).toBe(true)
    }
  })

  it('returns the fixture route-def count with a valid shape', () => {
    expect(defs, 'createRoutes()').toHaveLength(contract.routeDefs)
    for (const def of defs) {
      expect(typeof def.fn, 'RouteDef.fn').toBe('function')
      expect('method' in def, 'RouteDef.method must be present').toBe(true)
      const hasPath = Array.isArray(def.paths) && def.paths.length > 0
      const hasExact = typeof def.exact === 'string' && def.exact.length > 0
      const hasPrefix = typeof def.prefix === 'string' && def.prefix.length > 0
      expect(hasPath || hasExact || hasPrefix, 'RouteDef needs paths, exact, or prefix').toBe(true)
    }
  })

  it('covers every contract path with a paths array, exact, or prefix', () => {
    const covered = new Set<string>()
    for (const def of defs) {
      for (const route of coveredPaths(def)) covered.add(route)
    }
    const missing = CONTRACT_ROUTES.filter((route) => !covered.has(route))
    expect(missing, 'uncovered CONTRACT_ROUTES paths: ' + missing.join(', ')).toEqual([])
  })
})
