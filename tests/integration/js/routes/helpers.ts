// Shared declaration helpers for the split route-matrix contract tests.
import fs from 'node:fs'
import path from 'node:path'
import { CONTRACT_PATHS, ROUTE_SPECS } from '../../../../runtime/http/routes.generated.js'
import type { RouteGate, RouteSpec } from '../../../../runtime/http/routes.generated.js'
import { PKG_ROOT } from '../../../helpers/pkg'

export interface RouteDeclaration {
  path: string
  method: 'GET' | 'POST' | null
  handler: string
  gate: RouteGate
}

export interface MatrixFixture {
  routes: number
  contractRoutes: string[]
  aspects: Array<{ id: string }>
  rows: Array<{ route: string; aspect: string; status: 'PASS' | 'N/A'; reason?: string }>
}

export const MATRIX_FIXTURE = JSON.parse(
  fs.readFileSync(path.join(PKG_ROOT, 'tests/fixtures/route-matrix.rows.json'), 'utf8'),
) as MatrixFixture

function specFor(pathname: string): RouteSpec | undefined {
  return ROUTE_SPECS.find((spec) => {
    if (spec.exact === pathname) return true
    if (spec.paths?.includes(pathname)) return true
    if (spec.prefix && pathname.startsWith(spec.prefix)) return true
    return false
  })
}

export const DECLARATIONS: RouteDeclaration[] = CONTRACT_PATHS.map((pathname) => {
  const spec = specFor(pathname)
  if (!spec) throw new Error('no RouteSpec declares ' + pathname)
  return { path: pathname, method: spec.method, handler: spec.handler, gate: spec.gate }
})

export function rowsFor(pathname: string, aspect: string): number {
  return MATRIX_FIXTURE.rows.filter((row) => row.route === pathname && row.aspect === aspect).length
}
