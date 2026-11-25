import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { PLAN_CATALOG } from '../../../../runtime/catalog/index.js'
import { CONTRACT_ROUTES, createRoutes } from '../../../../runtime/http/routes/index.js'
import { pkgPath } from '../../../helpers/pkg'

const serverSource = fs.readFileSync(pkgPath('runtime', 'gateway', 'app.ts'), 'utf8')
const healthSource = fs.readFileSync(pkgPath('runtime', 'http', 'routes', 'health.ts'), 'utf8')
function readTree(dir: string, ext: string): string {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .map((entry) => {
      const full = path.join(dir, entry.name)
      return entry.isDirectory()
        ? readTree(full, ext)
        : entry.name.endsWith(ext)
          ? fs.readFileSync(full, 'utf8')
          : ''
    })
    .join('\n')
}
const dispatchSource =
  readTree(pkgPath('runtime', 'core', 'dispatcher'), '.ts') +
  fs.readFileSync(pkgPath('runtime', 'core', 'plan-dispatch.ts'), 'utf8')

// 3.1：路由表只带地址（addr），前缀来自 contracts/source/dispatch.json。家族前缀可能比路由前缀
// 多一个下划线（qc_render_ / 路由 prefix "qc_render" + strip），所以按路由前缀结构判断。
async function routePrefixes(): Promise<string[]> {
  const mod = await import('../../../../runtime/core/dispatcher/routes.generated.js')
  return [...mod.MAIN_ROUTES, ...mod.MODULE_ROUTES, ...mod.EXT_ROUTES].map(
    (row: { prefix: string }) => row.prefix,
  )
}

const REQUIRED = [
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
  it('keeps the stable HTTP route set (29 paths)', () => {
    expect(CONTRACT_ROUTES).toHaveLength(29)
    expect(new Set(CONTRACT_ROUTES).size).toBe(29)
    for (const required of REQUIRED) expect(CONTRACT_ROUTES, required).toContain(required)
    expect(CONTRACT_ROUTES).toContain('/frame')
    expect(CONTRACT_ROUTES).toContain('/frame.png')
    expect(CONTRACT_ROUTES).toContain('/launch')
    expect(CONTRACT_ROUTES).toContain('/who')
    expect(CONTRACT_ROUTES).toContain('/lease')
    expect(CONTRACT_ROUTES).toContain('/release')
    expect(CONTRACT_ROUTES).toContain('/view')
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
    for (const p of CONTRACT_ROUTES) {
      if (p.startsWith('/host/')) continue // 前缀路由，由同一个 handler 覆盖
      expect(paths.has(p), p).toBe(true)
    }
    // 人肉面板的 410 提示仍在（拆分后位于 health 路由模块）
    expect(healthSource).toContain('410')
    expect(serverSource).toContain('createRoutes')
    expect(serverSource).not.toContain("p === '/health'")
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
    expect(dispatchSource).toContain('route.addr')
  })

  it('keeps every family op name unique within its family', () => {
    for (const family of PLAN_CATALOG) {
      expect(new Set(family.ops).size, family.f).toBe(family.ops.length)
    }
    expect(PLAN_CATALOG).toHaveLength(36)
    expect(PLAN_CATALOG.reduce((n: any, f: any) => n + f.ops.length, 0)).toBe(239)
  })
})
