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
const draftMethods = [
  {
    id: 'budget-calibration',
    kind: 'method',
    path: 'references/rules/budget-calibration.md',
    stability: 'draft',
    sha256: '1bdb5197d68880ae1f2b3ae4a78381bc578879b42c8acde1938d93e62fc66177',
  },
  {
    id: 'live-dependencies-and-recovery',
    kind: 'method',
    path: 'references/methods/live-dependencies-and-recovery.md',
    stability: 'draft',
    sha256: 'c576bc98b5c63a0c0021189d62f519a847fd44cd6a4a1cc533af16bda4a9323e',
  },
]
type NativeCandidate = { name: string; locator: string; path?: string }
type NativeFactory = (context: { signal: AbortSignal; invalidate: () => void }) => {
  list(options?: { signal?: AbortSignal }): Promise<NativeCandidate[]>
  get(
    candidate?: NativeCandidate,
    options?: { signal?: AbortSignal },
  ): Promise<{ content: string; resourceBase: { path: string }; path?: string } | undefined>
}

function nativeHost(target: string, enable: string[], owner = target) {
  let attach!: (host: unknown) => void
  const ctx = {
    profileContext: { name: target },
    logger: { warn: vi.fn() },
    inject(keys: string[], cb: typeof attach) {
      expect(keys).toEqual(['skills'])
      attach = cb
    },
  } as unknown as HostContext
  const selectors = modelingSelectors(target, {
    DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({ [owner]: { version, enable } }),
  })
  const surface = registerModelingKnowledge(ctx, selectors)
  function connect(registration?: Promise<void>) {
    const controller = new AbortController()
    let dispose!: () => void
    let create!: NativeFactory
    let provider!: ReturnType<NativeFactory>
    const registerProvider = vi.fn((factory: NativeFactory) => {
      create = factory
      provider = create({ signal: controller.signal, invalidate: vi.fn() })
      return registration
    })
    attach({
      skills: { registerProvider },
      effect(start: () => () => void) {
        dispose = start()
      },
    })
    expect(registerProvider).toHaveBeenCalledTimes(1)
    return { provider, create, controller, dispose }
  }
  return { surface, connect }
}

function mount(target: string, enable: string[], owner = target) {
  const { surface, connect } = nativeHost(target, enable, owner)
  return { provider: connect().provider, surface }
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
      if (!item?.path) throw Error('missing published Skill path')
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
      for (const article of draftMethods) {
        expect(existsSync(path.join(item.resourceBase.path, article.path))).toBe(false)
      }
    }
    const { provider, surface } = mount(target, ['2.2', '2.3'])
    expect(surface.catalog?.modules).toHaveLength(19)
    const list = await provider.list({ signal: new AbortController().signal })
    expect(list).toHaveLength(1)
    const item = await provider.get(list[0], {})
    if (!item) throw Error('missing routed Skill')
    expect(item.content).toContain('眼前要解决什么')
    expect(item.content).not.toContain('## 附录 A.')
    expect(path.resolve(item.resourceBase.path)).toBe(path.resolve(dir))
    for (const article of draftMethods) {
      const bytes = readFileSync(path.join(item.resourceBase.path, article.path))
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(article.sha256)
    }
    expect(
      readFileSync(
        path.join(item.resourceBase.path, 'references/foundation/projection-and-scale.md'),
        'utf8',
      ),
    ).toContain('一把尺能量到哪里')
    expect(mount(target, []).surface.catalog).toBeUndefined()
    expect(mount(target, ['2.2']).surface.catalog?.modules).toHaveLength(19)
  },
)

it.each(['web', 'desktop'])('checks native candidates and direct get on %s', async (target) => {
  for (const ids of [[], ['2.2', '2.3']]) {
    const { provider } = mount(target, ids)
    const options = { signal: new AbortController().signal }
    const [candidate] = await provider.list(options)
    expect(candidate.locator).toBeTruthy()
    const item = await provider.get({ ...candidate }, options)
    expect(item).toMatchObject({ name: 'blender-modeling', content: expect.any(String) })
    await expect(provider.get()).resolves.toEqual(item)
    for (const mismatch of [{ name: 'another-skill' }, { locator: 'another-entry' }]) {
      await expect(provider.get({ ...candidate, ...mismatch }, options)).resolves.toBeUndefined()
    }
  }
})

it.each(['web', 'desktop'])('hides the raw Skill on the base route on %s', async (target) => {
  const { provider } = mount(target, ['2.2', '2.3'])
  const [candidate] = await provider.list()
  const item = await provider.get(candidate, {})
  expect(item?.content).toContain('眼前要解决什么')
  expect(item?.content).not.toContain('自建建模任务树')
  expect(candidate.locator).not.toMatch(/SKILL\.md/i)
  for (const file of [candidate.path, item?.path]) {
    if (file !== undefined) expect(readFileSync(file, 'utf8')).not.toContain('自建建模任务树')
  }
})

async function expectRevoked(
  old: { create: NativeFactory; provider: ReturnType<NativeFactory> },
  candidate?: NativeCandidate,
) {
  const late = old.create({ signal: new AbortController().signal, invalidate: vi.fn() })
  for (const provider of [old.provider, late]) {
    await expect(provider.list()).resolves.toEqual([])
    await expect(provider.get()).resolves.toBeUndefined()
    if (candidate) await expect(provider.get(candidate, {})).resolves.toBeUndefined()
  }
}

it('revokes a pending native mount even when registration completes after disposal', async () => {
  const { surface, connect } = nativeHost('web', ['2.2', '2.3'])
  let complete!: () => void
  const registration = new Promise<void>((resolve) => {
    complete = resolve
  })
  const old = connect(registration)
  expect(surface.status).toBe('pending')
  old.dispose()
  await expectRevoked(old)
  complete()
  await registration
  expect(surface).toMatchObject({ status: 'unavailable', routed: false })
  expect(surface.catalog).toBeUndefined()
  await expectRevoked(old)
})

it('retires only the previous native factory and provider when the service remounts', async () => {
  const { surface, connect } = nativeHost('desktop', ['2.2', '2.3'])
  const old = connect()
  const [candidate] = await old.provider.list()
  expect(candidate.name).toBe('blender-modeling')
  const current = connect()
  await expectRevoked(old, candidate)
  old.dispose()
  old.controller.abort()
  expect(surface).toMatchObject({ status: 'routed', routed: true })
  const [active] = await current.provider.list()
  expect((await current.provider.get(active, {}))?.content).toContain('眼前要解决什么')
})

it.each(['web', 'desktop'])('revokes the mount on factory abort on %s', async (target) => {
  const { surface, connect } = nativeHost(target, ['2.2', '2.3'])
  const old = connect()
  const [candidate] = await old.provider.list()
  expect(candidate.name).toBe('blender-modeling')
  old.controller.abort()
  await expectRevoked(old, candidate)
  expect(surface).toMatchObject({ status: 'unavailable', routed: false })
  expect(surface.catalog).toBeUndefined()
})

const frozenResources: Record<string, string> = {
  'hard-surface-and-shading': 'foundation',
  'organic-soft-procedural': 'foundation',
  'projection-and-scale': 'foundation',
  'contact-and-support': 'method',
  'hard-surface-judgement': 'method',
  'modeling-task-hygiene': 'method',
  'procedural-geometry-nodes': 'method',
  registration: 'method',
  'surface-sections': 'method',
  'topology-intent-and-exceptions': 'method',
  'hard-surface-live-iteration': 'recipe',
  'independent-review': 'recipe',
  'mixed-assembly': 'recipe',
  'procedural-gn-iteration': 'recipe',
  'reference-reconstruction': 'recipe',
  'task-init-and-review': 'recipe',
}

it('keeps the 16 frozen 1.5 resources, reviewed high-risk rule and exact draft methods', () => {
  const catalog = loadCatalog(dir)
  if (!catalog.ok) throw Error(catalog.reason)
  const contract = JSON.parse(
    readFileSync(pkgPath('contracts/source/modeling.json'), 'utf8'),
  ).guidance
  expect([...contract.resources].sort()).toEqual(Object.keys(frozenResources).sort())
  const original = catalog.modules.filter((m) => m.id in frozenResources)
  expect(original.map((m) => [m.id, m.kind]).sort()).toEqual(Object.entries(frozenResources).sort())
  const added = catalog.modules
    .filter((m) => !(m.id in frozenResources))
    .map(({ id, kind, path, stability }) => ({ id, kind, path, stability }))
  expect(added.filter((m) => m.id === 'high-risk-v1')).toEqual([
    {
      id: 'high-risk-v1',
      kind: 'method',
      path: 'references/rules/high-risk-v1.md',
      stability: 'reviewed',
    },
  ])
  expect(added.filter((m) => m.id !== 'high-risk-v1')).toEqual(
    draftMethods.map(({ id, kind, path, stability }) => ({ id, kind, path, stability })),
  )
  expect(catalog.modules).toHaveLength(19)
  expect(catalog.modules.filter((m) => m.kind === 'foundation')).toHaveLength(3)
  expect(catalog.modules.filter((m) => m.kind === 'method')).toHaveLength(10)
  expect(catalog.modules.filter((m) => m.kind === 'recipe')).toHaveLength(6)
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
    if (!item) throw Error('missing Skill on direct lookup')
    for (const f of ['NOTICE.md', 'LICENSE'])
      expect(existsSync(path.join(item.resourceBase.path, f)), f).toBe(true)
  }
})
