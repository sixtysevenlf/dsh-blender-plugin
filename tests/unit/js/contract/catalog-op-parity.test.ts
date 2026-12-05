import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PLAN_CATALOG } from '../../../../runtime/catalog/data.generated.js'
import { pkgPath } from '../../../helpers/pkg'

const CATALOG = JSON.parse(fs.readFileSync(pkgPath('contracts', 'source', 'catalog.json'), 'utf8'))
const OPS = JSON.parse(fs.readFileSync(pkgPath('contracts', 'derived', 'ops.json'), 'utf8'))

type Row = { family: string; op: string; catalog?: boolean }
type Family = { f: string; opOrder?: string[]; hostOps?: Record<string, string> }

function parity(families: Family[], rows: Row[]): string[] {
  const errors: string[] = []
  const byFamily = new Map<string, Set<string>>()
  for (const row of rows) {
    if (!row.catalog) continue
    if (!byFamily.has(row.family)) byFamily.set(row.family, new Set())
    byFamily.get(row.family)!.add(row.op)
  }
  for (const family of families) {
    const order = family.opOrder ?? []
    if (new Set(order).size !== order.length) errors.push(family.f + ': duplicate op')
    for (const op of order) {
      const host = Object.hasOwn(family.hostOps ?? {}, op)
      const python = byFamily.get(family.f)?.has(op)
      if (!host && !python) errors.push(family.f + ': no python or host source for ' + op)
    }
  }
  for (const [family, ops] of byFamily) {
    const row = families.find((f) => f.f === family)
    if (!row) continue
    for (const op of ops) {
      if (!(row.opOrder ?? []).includes(op)) errors.push(family + ': ops.json op missing from catalog: ' + op)
    }
  }
  return errors
}

describe('catalog and generated op source', () => {
  it('keeps 36 families and 239 unique ops', () => {
    expect(PLAN_CATALOG).toHaveLength(36)
    const names = PLAN_CATALOG.flatMap((family) => family.ops)
    expect(names).toHaveLength(239)
    for (const family of PLAN_CATALOG) expect(new Set(family.ops).size, family.f).toBe(family.ops.length)
  })

  it('keeps animation metadata aligned with the source catalog', () => {
    const source = CATALOG.families.find((family: Family) => family.f === 'animation')
    const generated = PLAN_CATALOG.find((family) => family.f === 'animation')!
    for (const key of ['when', 'not', 'sk', 'key'] as const) expect(generated[key]).toBe(source[key])
    expect(generated.requires_session).toBe(source.requires_session)
  })

  it('fails when a python op disappears from the catalog source', () => {
    const families = [
      { f: 'animation', opOrder: ['report', 'selftest', 'help'] },
    ] as Family[]
    const rows = [
      { family: 'animation', op: 'report', catalog: true },
      { family: 'animation', op: 'selftest', catalog: true },
    ] as Row[]
    expect(parity(families, rows)).toContain('animation: no python or host source for help')
  })

  it('fails when an ops.json row has no catalog entry', () => {
    const families = [{ f: 'animation', opOrder: ['report'] }] as Family[]
    const rows = [
      { family: 'animation', op: 'report', catalog: true },
      { family: 'animation', op: 'new_op', catalog: true },
    ] as Row[]
    expect(parity(families, rows)).toContain('animation: ops.json op missing from catalog: new_op')
  })

  it('every host op has a reason and is present in the order', () => {
    for (const family of CATALOG.families as Family[]) {
      for (const [op, reason] of Object.entries(family.hostOps ?? {})) {
        expect(family.opOrder, family.f).toContain(op)
        expect(reason.trim(), family.f + '.' + op).not.toBe('')
      }
    }
  })
})
