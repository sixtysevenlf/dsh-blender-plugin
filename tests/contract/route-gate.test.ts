import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ROUTE_SPECS } from '../../runtime/http/routes.generated.js'
import { render as renderRoutes } from '../../scripts/gen/http-routes.mjs'
import { pkgPath } from '../helpers/pkg'

const GATES = ['none', 'read', 'write', 'policy']

function routesRoot(mutate: (config: any) => void): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gate-'))
  const sourceDir = path.join(root, 'contracts', 'source')
  fs.mkdirSync(sourceDir, { recursive: true })
  for (const name of ['routes.json', 'op-policy.json']) {
    fs.copyFileSync(pkgPath('contracts', 'source', name), path.join(sourceDir, name))
  }
  const file = path.join(sourceDir, 'routes.json')
  const config = JSON.parse(fs.readFileSync(path.join(sourceDir, 'routes.json'), 'utf8'))
  mutate(config)
  fs.writeFileSync(file, JSON.stringify(config, null, 2))
  return root
}

describe('route gate declarations', () => {
  it('declares a known gate on every route', () => {
    for (const route of ROUTE_SPECS) {
      expect(GATES, route.id).toContain(route.gate)
    }
  })

  it('fails generation when a route has no gate declaration', async () => {
    const root = routesRoot((config) => {
      delete config.routes[0].gate
    })
    try {
      await expect(renderRoutes(root)).rejects.toThrow(/gate must be none\|read\|write\|policy/)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
