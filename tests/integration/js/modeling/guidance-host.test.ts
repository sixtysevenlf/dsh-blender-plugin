import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeContext } from '../../../helpers/fake-context'
import { pkgPath } from '../../../helpers/pkg'
import { apply } from '../../../../src/index.js'
import { guidanceFor, registerGuidance } from '../../../../src/modeling/guidance/host-adapter.js'
import { modelingSelectors } from '../../../../src/modeling/rollout.js'

const root = pkgPath('temp', 'test-artifacts', 'modeling-host')
afterEach(() => vi.unstubAllEnvs())

it.each(['web', 'desktop'])(
  'runs the real composition root on %s with preloading opted out and unavailable',
  async (target) => {
    mkdirSync(root, { recursive: true })
    for (const optIn of [false, true]) {
      const home = mkdtempSync(path.join(root, 'profile-'))
      vi.stubEnv('DSH_BLENDER_HOME', home)
      vi.stubEnv('DSH_BLENDER_SHARED_HOME', path.join(home, 'shared'))
      vi.stubEnv('DSH_BLENDER_WORKDIR', path.join(home, 'work'))
      vi.stubEnv(
        'DSH_BLENDER_MODELING_ROLLOUT',
        JSON.stringify({
          [target]: {
            version: '0.4.0-alpha.1',
            enable: optIn ? ['2.1', '2.2', '2.3', '2.8'] : ['2.1', '2.2', '2.3'],
          },
        }),
      )
      const fake = createFakeContext()
      const providers: any[] = []
      const definitions: any[] = []
      const scopes: string[] = []
      let service: ReturnType<typeof guidanceFor>
      Object.assign(fake.ctx, {
        profileContext: { name: target },
        inject(keys: string[], attach: (scope: unknown) => void) {
          scopes.push(...keys)
          if (keys.includes('skills'))
            attach({
              skills: { registerProvider: (factory: () => unknown) => providers.push(factory()) },
            })
          if (keys.includes('agentPresets'))
            attach({
              effect: fake.ctx.effect,
              agentPresets: {
                register: async (p: unknown) => {
                  definitions.push(p)
                  return async () => {}
                },
              },
            })
        },
      })
      try {
        apply(fake.ctx, { autoStart: false, tui: false, port: 19842 })
        expect(fake.tools).toHaveLength(6)
        expect(definitions.map((d) => d.id)).toEqual(['blender-modeling'])
        expect(providers).toHaveLength(1)
        const [candidate] = await providers[0].list()
        const entry = await providers[0].get(candidate, {})
        expect(entry.content).toContain('眼前要解决什么')
        expect(
          readFileSync(
            path.join(entry.resourceBase.path, 'references/foundation/projection-and-scale.md'),
            'utf8',
          ),
        ).toContain('一把尺能量到哪里')
        service = guidanceFor(fake.ctx)
        if (optIn) {
          expect(service?.capability).toBe('unavailable')
          expect(service?.query(['mixed'])).toEqual([
            'hard-surface-and-shading',
            'organic-soft-procedural',
          ])
          expect(await service?.preload({ session: {}, tags: ['mixed'] })).toMatchObject({
            status: 'unavailable',
            loaded: [],
          })
        } else expect(service).toBeUndefined()
        expect(scopes).not.toContain('systemPrompt')
        const status = fake.logs.filter((s) => s.includes('modeling.preload'))
        expect(status).toEqual(
          optIn
            ? [
                `modeling.preload target=${target} capability=unavailable reason=unverified_host_hook`,
              ]
            : [],
        )
      } finally {
        fake.dispose()
      }
      expect(guidanceFor(fake.ctx)).toBeUndefined()
      if (optIn) expect(service?.query(['mixed'])).toEqual([])
    }
  },
)

it('waits for the late Skill registration to finish before returning foundation matches', async () => {
  mkdirSync(root, { recursive: true })
  const home = mkdtempSync(path.join(root, 'late-'))
  vi.stubEnv('DSH_BLENDER_HOME', home)
  vi.stubEnv('DSH_BLENDER_SHARED_HOME', path.join(home, 'shared'))
  vi.stubEnv('DSH_BLENDER_WORKDIR', path.join(home, 'work'))
  vi.stubEnv(
    'DSH_BLENDER_MODELING_ROLLOUT',
    JSON.stringify({ web: { version: '0.4.0-alpha.1', enable: ['2.2', '2.3', '2.8'] } }),
  )
  const fake = createFakeContext()
  let mount!: (ctx: unknown) => void
  let release!: () => void
  Object.assign(fake.ctx, {
    profileContext: { name: 'web' },
    inject(keys: string[], attach: typeof mount) {
      if (keys.includes('skills')) mount = attach
    },
  })
  try {
    apply(fake.ctx, { autoStart: false, tui: false, port: 19842 })
    const service = guidanceFor(fake.ctx)
    expect(service?.query(['mixed'])).toEqual([])
    let finish!: () => void
    const registration = new Promise<void>((resolve) => {
      finish = resolve
    })
    mount({
      skills: { registerProvider: () => registration },
      effect: (start: () => () => void) => {
        release = start()
      },
    })
    expect(service?.query(['mixed'])).toEqual([])
    expect(await service?.preload({ session: {}, tags: ['mixed'] })).toMatchObject({
      status: 'unavailable',
      loaded: [],
    })
    finish()
    await registration
    expect(service?.query(['mixed'])).toEqual([
      'hard-surface-and-shading',
      'organic-soft-procedural',
    ])
    release()
    expect(service?.query(['mixed'])).toEqual([])
  } finally {
    fake.dispose()
  }
})

it('keeps the registered guidance service when logging its unavailable capability throws', () => {
  const fake = createFakeContext()
  const policy = modelingSelectors('web', {
    DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({
      web: { version: '0.4.0-alpha.1', enable: ['2.8'] },
    }),
  })
  const info = vi.fn(() => {
    throw Error('logger unavailable')
  })
  Object.assign(fake.ctx, { profileContext: { name: 'web' }, logger: { info } })
  try {
    registerGuidance(fake.ctx, policy, { routed: false, status: 'pending' })
    expect(info).toHaveBeenCalledOnce()
    expect(guidanceFor(fake.ctx)?.capability).toBe('unavailable')
  } finally {
    fake.dispose()
  }
  expect(guidanceFor(fake.ctx)).toBeUndefined()
})
