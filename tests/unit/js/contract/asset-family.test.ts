import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PLAN_CATALOG, planOpNames } from '../../../../runtime/catalog/index.js'
import { catalogPayload } from '../../../../runtime/engine.js'
import {
  EXT_ROUTES,
  MAIN_ROUTES,
  MODULE_ROUTES,
} from '../../../../runtime/core/dispatcher/routes.generated.js'

const readJson = (rel: string): any => JSON.parse(fs.readFileSync(rel, 'utf8'))
const ASSET_OPS = ['save', 'list', 'get', 'import', 'selftest', 'help']
const ASSET_ROUTE = {
  id: 'asset',
  side: 'gui',
  family: 'asset',
  group: 'module',
  kind: 'dispatch',
  match: 'prefix',
  prefix: 'asset_',
  strip: 6,
  addr: 'workflow.asset',
  timeoutMs: 600000,
  preload: 'workflow.asset',
}

describe('asset family contract', () => {
  it('declares the asset family source with hostOps.help and six ordered ops', () => {
    const catalog = readJson('contracts/source/catalog.json')
    const family = catalog.families.find((entry: { f?: string }) => entry.f === 'asset')
    expect(family).toBeTruthy()
    expect(family).toMatchObject({
      f: 'asset',
      requires_session: true,
      write_scope: 'exclusive',
      prefix: 'asset_',
      addr: 'workflow.asset',
      opOrder: ASSET_OPS,
      pythonExtras: [],
      when: '本地/用户/内置/当前文件资产：保存、查询、导入',
      not: '不是 Asset Browser 完整替代；不做远端库、覆盖、删除、重命名',
    })
    expect(typeof family.sk).toBe('string')
    expect(family.sk.length).toBeGreaterThan(0)
    expect(typeof family.key).toBe('string')
    expect(family.key).toContain('asset_help')
    expect(family.key).toContain('current_file')
    expect(typeof family.hostOps?.help).toBe('string')
    expect(family.hostOps.help.length).toBeGreaterThan(0)
    expect(catalog.families).toHaveLength(37)
  })

  it('adds exactly one asset GUI dispatch route and keeps host-side families unchanged', () => {
    const dispatch = readJson('contracts/source/dispatch.json')
    expect(dispatch.routes).toHaveLength(43)
    expect(dispatch.routes.filter((route: { id?: string }) => route.id === 'asset')).toEqual([
      ASSET_ROUTE,
    ])
    expect(dispatch.hostSideFamilies).toEqual(['ext', 'render_guard', 'vision'])
    const assetRoute = MODULE_ROUTES.find((route: { id?: string }) => route.id === 'asset')
    expect(assetRoute).toMatchObject({
      id: 'asset',
      kind: 'dispatch',
      match: 'prefix',
      prefix: 'asset_',
      strip: 6,
      addr: 'workflow.asset',
      timeoutMs: 600000,
      preload: 'workflow.asset',
    })
    expect([...MAIN_ROUTES, ...MODULE_ROUTES, ...EXT_ROUTES]).toHaveLength(43)
  })

  it('projects the 6/37/246/29/23/25/26/13 counts into both fixtures', () => {
    const counts = readJson('contracts/derived/counts.json')
    expect(counts).toMatchObject({
      tools: 6,
      families: 37,
      ops: 246,
      contractPaths: 29,
      routeDefs: 23,
      commands: 25,
      wireCommands: 26,
      protocol: 13,
      addonVersion: '2.2.0',
    })
    const fixture = readJson('tests/fixtures/public-contract.json')
    expect(fixture).toMatchObject({
      tools: 6,
      families: 37,
      ops: 246,
      routes: 29,
      routeDefs: 23,
      commands: 25,
      wireCommands: 26,
      protocol: 13,
      addon: '2.2.0',
    })
    const lock = readJson('tests/fixtures/capability.lock.json')
    expect(lock.families_count).toBe(37)
    expect(lock.ops_count).toBe(246)
    expect(lock.families).toContainEqual({ f: 'asset', ops: 6 })
  })

  it('exposes the asset family and import alias in PLAN_CATALOG and derived ops', () => {
    const family = PLAN_CATALOG.find((entry: any) => entry.f === 'asset') as any
    expect(family).toBeTruthy()
    expect(family).toMatchObject({
      f: 'asset',
      prefix: 'asset_',
      ops: ASSET_OPS,
      requires_session: true,
      write_scope: 'exclusive',
    })
    expect(planOpNames().filter((name: string) => name.startsWith('asset_'))).toEqual([
      'asset_save',
      'asset_list',
      'asset_get',
      'asset_import',
      'asset_selftest',
      'asset_help',
    ])
    expect(planOpNames()).toHaveLength(246)
    const payload = catalogPayload({ family: 'asset' }) as any
    expect(payload.ok).toBe(true)
    expect(String(payload.text)).toContain('asset_import')

    const opsDoc = readJson('contracts/derived/ops.json')
    const rows = opsDoc.ops.filter((row: any) => row.family === 'asset')
    const byOp = Object.fromEntries(rows.map((row: any) => [row.op, row]))
    expect(rows.map((row: any) => row.op).sort()).toEqual([
      'get',
      'import',
      'list',
      'save',
      'selftest',
    ])
    const targets: Record<string, string> = {
      save: 'save',
      list: 'list',
      get: 'get',
      import: 'import_asset',
      selftest: 'selftest',
    }
    for (const [op, target] of Object.entries(targets)) {
      expect(byOp[op], op).toMatchObject({
        family: 'asset',
        op,
        full_name: 'asset_' + op,
        address: 'workflow.asset',
        target,
        kind: 'api',
        catalog: true,
      })
    }
    expect(opsDoc.ops.some((row: any) => row.full_name === 'asset_import_asset')).toBe(false)
    expect(
      opsDoc.ops.some(
        (row: any) =>
          row.family === 'asset' && (row.full_name === 'asset_help' || row.target === 'help'),
      ),
    ).toBe(false)
  })
})
