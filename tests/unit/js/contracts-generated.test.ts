import { describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_ROOT, generate } from '../../../scripts/gen.mjs'
import { render as renderRoutes } from '../../../scripts/gen/http-routes.mjs'
import { CONTRACT_PATHS, ROUTE_SPECS } from '../../../runtime/http/routes.generated.js'
import { pkgPath } from '../../helpers/pkg'

const HEADERLESS = [
  'contracts/derived/addresses.json',
  'contracts/derived/counts.json',
  'contracts/derived/ops.json',
  'blender/python/dsh_blender_runtime/generated/registry.py',
  'tests/fixtures/public-contract.json',
]

function routesRoot(mutate: (config: any) => void): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-routes-'))
  const sourceDir = path.join(root, 'contracts', 'source')
  fs.mkdirSync(sourceDir, { recursive: true })
  for (const name of ['routes.json', 'op-policy.json']) {
    fs.copyFileSync(pkgPath('contracts', 'source', name), path.join(sourceDir, name))
  }
  const file = path.join(sourceDir, 'routes.json')
  const config = JSON.parse(fs.readFileSync(file, 'utf8'))
  mutate(config)
  fs.writeFileSync(file, JSON.stringify(config, null, 2))
  return root
}

describe('generated contract projections', () => {
  it('keeps every artifact fresh and its source sha256 in the header', async () => {
    const result = await generate(DEFAULT_ROOT, { check: true })
    expect(result.stale).toEqual([])
    expect(result.files).toHaveLength(22)
    let headered = 0
    for (const artifact of result.files) {
      const source = /(?:^|\n)(?:\/\/ |# | )?Source: (\S+)/.exec(artifact.content)
      if (!source) {
        expect(HEADERLESS, artifact.file).toContain(artifact.file)
        continue
      }
      headered += 1
      const sha = /source-sha256: ([0-9a-f]{64})/.exec(artifact.content)
      expect(sha, artifact.file).not.toBeNull()
      const raw = fs.readFileSync(path.join(DEFAULT_ROOT, source[1]))
      expect(sha![1], artifact.file).toBe(crypto.createHash('sha256').update(raw).digest('hex'))
    }
    expect(headered).toBe(18)
  })

  it('fails the generator check when a command declaration changes without regeneration', async () => {
    const source = pkgPath('blender', 'addon', 'dsh_blender_bridge', 'protocol', 'commands.py')
    const original = fs.readFileSync(source)
    try {
      fs.appendFileSync(source, '\n# stale declaration probe\n')
      const result = await generate(DEFAULT_ROOT, { check: true })
      expect(result.ok).toBe(false)
      expect(result.stale.map((entry: { file: string }) => entry.file)).toEqual(
        expect.arrayContaining([
          'blender/addon/dsh_blender_bridge/generated/commands.py',
          'runtime/catalog/commands.generated.ts',
        ]),
      )
    } finally {
      fs.writeFileSync(source, original)
    }
  })

  it('covers every contract path with a declared route', () => {
    expect(CONTRACT_PATHS).toHaveLength(29)
    expect(ROUTE_SPECS).toHaveLength(23)
    const covered = new Set<string>()
    for (const route of ROUTE_SPECS) {
      if (route.paths) for (const entry of route.paths) covered.add(entry)
      if (route.exact) covered.add(route.exact)
      if (route.prefix) {
        for (const entry of CONTRACT_PATHS) {
          if (entry.startsWith(route.prefix)) covered.add(entry)
        }
      }
    }
    for (const entry of CONTRACT_PATHS) expect(covered.has(entry), entry).toBe(true)
  })

  it('rejects a policy route whose policy name is unknown', async () => {
    const root = routesRoot((config) => {
      const route = config.routes.find((entry: any) => entry.gate === 'policy')
      route.opPolicy = 'not-a-policy'
    })
    try {
      await expect(renderRoutes(root)).rejects.toThrow(/opPolicy not-a-policy is not declared/)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
