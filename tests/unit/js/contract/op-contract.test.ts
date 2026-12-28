import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import {
  PLAN_CATALOG,
  catalogFingerprint,
  planOpCrossChannelHint,
  planOpNames,
  planOpSuggestion,
} from '../../../../runtime/catalog/index.js'
import {
  PLAN_READ_ONLY,
  PLAN_READ_ONLY_OPS,
} from '../../../../shared/protocol/op-policy.generated.js'
import {
  EXT_ROUTES,
  MAIN_ROUTES,
  MODULE_ROUTES,
} from '../../../../runtime/core/dispatcher/routes.generated.js'
import { catalogPayload } from '../../../../runtime/engine.js'

const baseline = JSON.parse(fs.readFileSync('tests/fixtures/plan_readonly.baseline.json', 'utf8'))
const counts = JSON.parse(fs.readFileSync('tests/fixtures/public-contract.json', 'utf8'))
const GUI_ROUTES = [...MAIN_ROUTES, ...MODULE_ROUTES, ...EXT_ROUTES]
const HOST_SIDE_FAMILIES = new Set(['ext', 'render_guard', 'vision'])
const PREFIXLESS_ADDR: Record<string, string> = {
  contract: 'workflow.contract',
  montage: 'render.montage',
}

function opsLine(family: string): string[] {
  const text = String(catalogPayload({ family }).text || '')
  const line = text.split('\n').find((x) => x.startsWith('ops: '))
  if (!line) throw new Error('no ops line for ' + family)
  return line
    .slice(5)
    .split(' / ')
    .map((x) => x.trim())
}

describe('plan op catalog contract', () => {
  it('keeps the declared family and op counts with one documented duplicate', () => {
    expect(counts.families).toBe(37)
    expect(counts.ops).toBe(246)
    expect(PLAN_CATALOG).toHaveLength(counts.families)
    expect(PLAN_CATALOG.some((family: any) => family.f === 'asset')).toBe(true)
    const names = planOpNames()
    expect(names).toHaveLength(counts.ops)
    expect(new Set(names).size).toBe(counts.ops - 1)
    const dup = names.filter((n: any) => n === 'help')
    expect(dup).toHaveLength(2)
    expect(
      PLAN_CATALOG.filter((f: any) => f.prefix === '' && f.ops.includes('help')).map(
        (f: any) => f.f,
      ),
    ).toEqual(['contract', 'montage'])
  })

  it('maps every op to exactly one family and one canonical full name', () => {
    const expected = []
    for (const family of PLAN_CATALOG) {
      expect(family.ops.length, family.f).toBeGreaterThan(0)
      expect(new Set(family.ops).size, family.f).toBe(family.ops.length)
      for (const op of family.ops) expected.push(family.prefix ? family.prefix + op : op)
    }
    expect(expected.sort()).toEqual(planOpNames().sort())
  })

  it('marks every family as a G (session) or L (host-local) target with a write scope', () => {
    const local = PLAN_CATALOG.filter((f: any) => !f.requires_session)
    expect(local.map((f: any) => f.f).sort()).toEqual(['ext', 'render_guard', 'vision'])
    expect(local.every((f: any) => f.write_scope === 'none')).toBe(true)
    const gui = PLAN_CATALOG.filter((f: any) => f.requires_session)
    expect(gui).toHaveLength(PLAN_CATALOG.length - local.length)
    expect(gui.every((f: any) => f.write_scope === 'exclusive')).toBe(true)
    expect(PLAN_CATALOG.every((f: any) => f.requires_session === (f.write_scope !== 'none'))).toBe(
      true,
    )
  })

  it('exposes every family op in its catalog detail text', () => {
    for (const family of PLAN_CATALOG) {
      expect(opsLine(family.f), family.f).toEqual(family.ops)
    }
  })

  it('routes every non-host-side family through the generated dispatch tables', () => {
    for (const family of PLAN_CATALOG) {
      if (HOST_SIDE_FAMILIES.has(family.f)) {
        expect(
          GUI_ROUTES.some((route) => route.addr.startsWith(family.f + '.')),
          family.f,
        ).toBe(false)
        continue
      }
      if (family.prefix) {
        expect(
          GUI_ROUTES.some(
            (route) =>
              route.prefix.startsWith(family.prefix!) || family.prefix!.startsWith(route.prefix),
          ),
          family.f,
        ).toBe(true)
      } else {
        expect(
          GUI_ROUTES.some((route) => route.addr === PREFIXLESS_ADDR[family.f]),
          family.f,
        ).toBe(true)
      }
    }
  })

  it('keeps the read-only whitelist equal to the frozen baseline', () => {
    expect([...PLAN_READ_ONLY_OPS].sort()).toEqual([...baseline].sort())
    const names = planOpNames()
    const catalogReadOnly = [
      ...new Set(names.filter((name: any) => PLAN_READ_ONLY.has(name))),
    ].sort()
    const declared = [...new Set(baseline.filter((name: string) => names.includes(name)))].sort()
    expect(catalogReadOnly).toEqual(declared)
    const readOnlyEntries = names.filter((name: any) => PLAN_READ_ONLY.has(name))
    const writes = names.filter((name: any) => !PLAN_READ_ONLY.has(name))
    expect(writes).toHaveLength(names.length - readOnlyEntries.length)
    expect(PLAN_READ_ONLY.has('catalog')).toBe(true)
    expect(PLAN_READ_ONLY.has('execute_code')).toBe(false)
    expect(PLAN_READ_ONLY_OPS).toHaveLength(101)
    for (const op of ['asset_list', 'asset_get', 'asset_help']) {
      expect(PLAN_READ_ONLY_OPS as readonly string[], op).toContain(op)
      expect(PLAN_READ_ONLY.has(op), op).toBe(true)
    }
  })

  it('suggests every valid op at distance zero', () => {
    for (const name of planOpNames()) {
      const s = planOpSuggestion(name)
      expect(s?.op, name).toBe(name)
      expect(s?.distance, name).toBe(0)
    }
  })

  it('routes bare op names to the plan channel and keeps command names in the command channel', () => {
    expect(planOpCrossChannelHint('get_scene_info')).toBeNull()
    expect(planOpCrossChannelHint('sculpt_scan')).toContain('blender_op')
    expect(planOpCrossChannelHint('nonexistent_xyz')).toBeNull()
  })

  it('reports one coherent fingerprint for the same catalog', () => {
    const fp = catalogFingerprint()
    expect(fp.families).toBe(counts.families)
    expect(fp.opsCount).toBe(counts.ops)
    expect(fp.commandCatalogKeys).toBe(counts.commands)
    expect(fp.catalogHash).toMatch(/^[0-9a-f]{12}$/)
  })
})
