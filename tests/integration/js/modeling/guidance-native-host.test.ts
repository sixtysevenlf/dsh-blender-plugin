import { createHash } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { pkgPath } from '../../../helpers/pkg'
import type { HostContext } from '../../../../src/host/context.js'
import { modelingSelectors } from '../../../../src/modeling/rollout.js'
import { loadCatalog } from '../../../../src/modeling/guidance/catalog.js'
import {
  registerModelingKnowledge,
  projectEntry,
} from '../../../../src/modeling/guidance/native-catalog.js'

it('projects optional guidance only into the selected native entry, with balanced markers', () => {
  const entry = 'Before\n<!-- guidance:start -->\nOptional\n<!-- guidance:end -->\nAfter'
  const policy = (enable: string[]) =>
    modelingSelectors('web', {
      DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({ web: { version: '0.4.0-alpha.1', enable } }),
    })
  expect(projectEntry(entry, policy([]))).toBe('Before\nAfter')
  expect(projectEntry(entry, policy(['2.9']))).toBe('Before\nOptional\nAfter')
  for (const invalid of [
    '<!-- guidance:start -->\nleak',
    '<!-- guidance:end -->',
    entry.replace('Optional', '<!-- guidance:start -->'),
  ]) {
    expect(projectEntry(invalid, policy([]))).toBeNull()
  }
})

const dir = pkgPath('skills', 'blender-modeling')
const version = '0.4.0-alpha.1'
function mount(target: string, enable: string[], owner = target) {
  const providers: any[] = []
  const ctx = {
    profileContext: { name: target },
    logger: { warn: vi.fn() },
    inject(keys: string[], cb: (host: unknown) => void) {
      expect(keys).toEqual(['skills'])
      cb({ skills: { registerProvider: (make: () => unknown) => providers.push(make()) } })
    },
  } as unknown as HostContext
  const selectors = modelingSelectors(target, {
    DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({ [owner]: { version, enable } }),
  })
  const surface = registerModelingKnowledge(ctx, selectors)
  expect(providers).toHaveLength(1)
  return { provider: providers[0], surface }
}

it.each(['web', 'desktop'])(
  'separates published discovery, indexed knowledge and short routing on %s',
  async (target) => {
    const other = target === 'web' ? 'desktop' : 'web'
    for (const run of [
      mount(target, []),
      mount(target, ['2.3']),
      mount(target, ['2.2', '2.3'], other),
      mount(target, ['2.2']),
    ]) {
      const [candidate] = await run.provider.list()
      expect(candidate.name).toBe('blender-modeling')
      const item = await run.provider.get(candidate, {})
      const data = readFileSync(item.path)
      expect(createHash('sha256').update(data).digest('hex')).toBe(
        '2ba55009e17000049a6d692aaf9e5fc4fc2c6e419f62c4d6dd2bb00060aa46a4',
      )
      expect(item.content).not.toContain('眼前要解决什么')
      expect(existsSync(path.join(item.resourceBase.path, 'references/modeling-overview.md'))).toBe(
        true,
      )
      expect(existsSync(path.join(item.resourceBase.path, 'references/foundation/README.md'))).toBe(
        false,
      )
    }
    const { provider, surface } = mount(target, ['2.2', '2.3'])
    expect(surface.catalog?.modules).toHaveLength(16)
    const list = await provider.list({ signal: new AbortController().signal })
    expect(list).toHaveLength(1)
    const item = await provider.get(list[0], {})
    expect(item.content).toContain('眼前要解决什么')
    expect(item.content).not.toContain('## 附录 A.')
    expect(path.resolve(item.resourceBase.path)).toBe(path.resolve(dir))
    expect(
      readFileSync(
        path.join(item.resourceBase.path, 'references/foundation/projection-and-scale.md'),
        'utf8',
      ),
    ).toContain('一把尺能量到哪里')
    expect(mount(target, []).surface.catalog).toBeUndefined()
    expect(mount(target, ['2.2']).surface.catalog?.modules).toHaveLength(16)
  },
)

it('matches the 1.5 resource IDs and fails closed for an unreadable package', () => {
  const catalog = loadCatalog(dir)
  if (!catalog.ok) throw Error(catalog.reason)
  const contract = JSON.parse(
    readFileSync(pkgPath('contracts/source/modeling.json'), 'utf8'),
  ).guidance
  expect(catalog.modules.map((m) => m.id).sort()).toEqual([...contract.resources].sort())
  expect(loadCatalog(path.join(dir, 'does-not-exist')).ok).toBe(false)
})

it('does not expose an opt-in catalog to an unrelated native profile', () => {
  expect(mount('headless', ['2.2', '2.3'], 'desktop').surface.catalog).toBeUndefined()
})

it('waits for the native provider and records failed or late mounts truthfully', async () => {
  const policy = modelingSelectors('web', {
    DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({ web: { version, enable: ['2.2', '2.3'] } }),
  })
  const absent = registerModelingKnowledge({} as HostContext, policy)
  expect(absent).toMatchObject({ status: 'unavailable', routed: false })
  const broken = registerModelingKnowledge(
    {
      skills: {
        registerProvider() {
          throw Error('already registered')
        },
      },
    } as unknown as HostContext,
    policy,
  )
  expect(broken).toMatchObject({ status: 'unavailable', routed: false })
  let mount!: (ctx: unknown) => void
  const pending = registerModelingKnowledge(
    {
      inject: (_: unknown, fn: typeof mount) => {
        mount = fn
      },
    } as unknown as HostContext,
    policy,
  )
  expect(pending).toMatchObject({ status: 'pending', routed: false })
  mount({ skills: { registerProvider: vi.fn() } })
  expect(pending).toMatchObject({ status: 'routed', routed: true })
  const rejected = registerModelingKnowledge(
    {
      skills: {
        registerProvider: async () => {
          throw Error('rejected')
        },
      },
    } as unknown as HostContext,
    policy,
  )
  await new Promise((resolve) => setImmediate(resolve))
  expect(rejected).toMatchObject({ status: 'unavailable', routed: false })
})

it('resolves attribution and license from both active resource roots', async () => {
  for (const ids of [[], ['2.2', '2.3']]) {
    const item = await mount('desktop', ids).provider.get()
    for (const f of ['NOTICE.md', 'LICENSE'])
      expect(existsSync(path.join(item.resourceBase.path, f)), f).toBe(true)
  }
})
