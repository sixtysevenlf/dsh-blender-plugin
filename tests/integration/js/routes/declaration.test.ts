import { describe, expect, it } from 'vitest'
import { CONTRACT_PATHS, ROUTE_SPECS } from '../../../../runtime/http/routes.generated.js'
import { DECLARATIONS, MATRIX_FIXTURE, rowsFor } from './helpers.js'

describe('route declaration', () => {
  it('declares exactly the 29 advertised paths once, with method/handler/gate', () => {
    expect(CONTRACT_PATHS).toHaveLength(29)
    expect(new Set(CONTRACT_PATHS).size).toBe(29)
    expect(DECLARATIONS).toHaveLength(29)
    for (const declaration of DECLARATIONS) {
      expect(declaration.handler, declaration.path).toBeTruthy()
      expect(['none', 'read', 'write', 'policy'], declaration.path).toContain(declaration.gate)
      expect(declaration.method === null || ['GET', 'POST'].includes(declaration.method)).toBe(true)
    }
    const covered = new Set(
      ROUTE_SPECS.flatMap((spec) => [
        ...(spec.exact ? [spec.exact] : []),
        ...(spec.paths ?? []),
        ...(spec.prefix ? CONTRACT_PATHS.filter((p) => p.startsWith(spec.prefix!)) : []),
      ]),
    )
    const declared: string[] = [...CONTRACT_PATHS]
    const contractCovered = [...covered].filter((p) => declared.includes(p))
    expect(contractCovered.sort()).toEqual([...CONTRACT_PATHS].sort())
  })

  it('keeps the 145-row fixture aligned with the declared paths and aspects', () => {
    expect(MATRIX_FIXTURE.routes).toBe(29)
    expect(MATRIX_FIXTURE.contractRoutes).toEqual(CONTRACT_PATHS)
    expect(MATRIX_FIXTURE.rows).toHaveLength(145)
    for (const pathname of CONTRACT_PATHS) {
      for (const aspect of MATRIX_FIXTURE.aspects) {
        expect(rowsFor(pathname, aspect.id), pathname + '/' + aspect.id).toBe(1)
      }
    }
  })
})
