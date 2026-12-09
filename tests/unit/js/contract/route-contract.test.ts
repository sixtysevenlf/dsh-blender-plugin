import { describe, expect, it } from 'vitest'
import { PLAN_CATALOG } from '../../../../runtime/catalog/index.js'
import { createRoutes } from '../../../../runtime/http/route-handlers.js'
import { CONTRACT_PATHS } from '../../../../runtime/http/routes.generated.js'
import counts from '../../../../contracts/derived/counts.json'
import dispatch from '../../../../contracts/source/dispatch.json'

// 3.1：路由表只带地址（addr），前缀来自 contracts/source/dispatch.json。家族前缀可能比路由前缀
// 多一个下划线（qc_render_ / 路由 prefix "qc_render" + strip），所以按路由前缀结构判断。
async function routePrefixes(): Promise<string[]> {
  const mod = await import('../../../../runtime/core/dispatcher/routes.generated.js')
  return [...mod.MAIN_ROUTES, ...mod.MODULE_ROUTES, ...mod.EXT_ROUTES].map(
    (row: { prefix: string }) => row.prefix,
  )
}

const REQUIRED_PATHS = [
  '/health',
  '/status',
  '/doctor',
  '/commands',
  '/plan',
  '/headless',
  '/job',
  '/txn',
  '/preset',
  '/worker',
  '/loop',
  '/perf',
  '/opt',
  '/cmd',
  '/act',
  '/host/scene-items',
  '/host/selection/latest',
  '/host/selection/consume',
  '/host/state',
  '/host/jobs',
  '/host/jobs/log',
]

describe('backend route contract', () => {
  it('keeps the stable HTTP route set', () => {
    expect(CONTRACT_PATHS).toHaveLength(counts.contractPaths)
    expect(new Set(CONTRACT_PATHS).size).toBe(counts.contractPaths)
    for (const required of REQUIRED_PATHS) expect(CONTRACT_PATHS, required).toContain(required)
    expect(CONTRACT_PATHS).toContain('/frame')
    expect(CONTRACT_PATHS).toContain('/frame.png')
    expect(CONTRACT_PATHS).toContain('/launch')
    expect(CONTRACT_PATHS).toContain('/who')
    expect(CONTRACT_PATHS).toContain('/lease')
    expect(CONTRACT_PATHS).toContain('/release')
    expect(CONTRACT_PATHS).toContain('/view')
  })

  it('registers a handler for every contract route', () => {
    const routes = createRoutes({} as any)
    const paths = new Set<string>()
    let hostPrefix = false
    for (const r of routes) {
      expect(typeof r.fn, 'handler').toBe('function')
      for (const p of r.paths || []) paths.add(p)
      if (r.prefix === '/host/') hostPrefix = true
    }
    expect(hostPrefix).toBe(true)
    for (const p of CONTRACT_PATHS) {
      if (p.startsWith('/host/')) continue // 前缀路由，由同一个 handler 覆盖
      expect(paths.has(p), p).toBe(true)
    }
    // The generated table covers every contract path; the router no longer
    // matches health by hand.
    expect(CONTRACT_PATHS).toContain('/health')
  })

  it('routes every catalog family prefix through engine dispatch', async () => {
    const prefixes = await routePrefixes()
    for (const family of PLAN_CATALOG) {
      if (!family.prefix) continue
      // 宿主本地家族（ext / render_guard / vision）不进 GUI 路由表，没有会话侧前缀。
      if ((family as { requires_session?: boolean }).requires_session === false) continue
      const hit = prefixes.some(
        (p) =>
          p !== '' &&
          (family.prefix === p || family.prefix === p + '_' || family.prefix.startsWith(p)),
      )
      expect(hit, family.f + ' -> ' + family.prefix).toBe(true)
    }
  })

  it('keeps the 42 GUI routes in the 7/11/24 distribution', async () => {
    const mod = await import('../../../../runtime/core/dispatcher/routes.generated.js')
    expect(mod.MAIN_ROUTES).toHaveLength(7)
    expect(mod.MODULE_ROUTES).toHaveLength(11)
    expect(mod.EXT_ROUTES).toHaveLength(24)
    const all = [...mod.MAIN_ROUTES, ...mod.MODULE_ROUTES, ...mod.EXT_ROUTES]
    expect(all).toHaveLength(42)
    expect(new Set(all.map((row: { id: string }) => row.id)).size).toBe(42)
    for (const row of all) {
      expect(row.addr).not.toMatch(/^core\./)
      expect(row.addr).not.toMatch(/_impl$/)
    }
  })

  it('matches contracts/source/dispatch.json field by field', async () => {
    const mod = await import('../../../../runtime/core/dispatcher/routes.generated.js')
    const all = [...mod.MAIN_ROUTES, ...mod.MODULE_ROUTES, ...mod.EXT_ROUTES]
    const byId = new Map(all.map((row: { id: string }) => [row.id, row]))
    const rows = (dispatch as { routes: Array<Record<string, unknown>> }).routes
    expect(rows).toHaveLength(42)
    for (const source of rows) {
      const row = byId.get(String(source.id)) as Record<string, unknown> | undefined
      expect(row, String(source.id)).toBeDefined()
      if (!row) continue
      for (const key of [
        'id',
        'kind',
        'match',
        'prefix',
        'strip',
        'addr',
        'timeoutMs',
        'op',
        'sub',
        'preload',
      ]) {
        if (key in source) expect(row[key], String(source.id) + '.' + key).toEqual(source[key])
      }
      expect(row.subAliases, String(source.id) + '.subAliases').toEqual(source.subAliases ?? {})
    }
  })

  it('keeps every family op name unique within its family', () => {
    for (const family of PLAN_CATALOG) {
      expect(new Set(family.ops).size, family.f).toBe(family.ops.length)
    }
    expect(PLAN_CATALOG).toHaveLength(counts.families)
    expect(PLAN_CATALOG.reduce((n: any, f: any) => n + f.ops.length, 0)).toBe(239)
  })
})
