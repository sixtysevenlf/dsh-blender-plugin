/**
 * 1.11 脚本栅栏与视图证据选择器注入六工具注册链测试。
 *
 * 本文件是本地集成夹具：使用真实 plugin.apply 与真实六工具注册链，经假本地
 * Gateway 驱动 blender_py / blender_see；不启动 Blender、不联网、不调用外部服务。
 * 仅对 rollout 工厂做透明观测包装，真实判定仍由 workflowSelectors 完成。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as plugin from '../../../../src/index.js'
import type { HostContext } from '../../../../src/host/context.js'
import { resetDnnHomeCache } from '../../../../src/features/dnn/home.js'
import { createFakeContext } from '../../../helpers/fake-context'
import { startFakeBackend } from '../../../helpers/fake-backend.mjs'
import { pkgPath } from '../../../helpers/pkg.js'

const observed = vi.hoisted(() => ({
  factoryProfiles: [] as string[],
  invoked: [] as string[],
  choices: [] as string[],
}))

vi.mock('../../../../src/modeling/rollout.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/modeling/rollout.js')>()
  return {
    ...actual,
    workflowSelectors(
      profile: string | null | undefined,
      env?: NodeJS.ProcessEnv,
    ): ReturnType<typeof actual.workflowSelectors> {
      observed.factoryProfiles.push(String(profile ?? ''))
      const real = actual.workflowSelectors(profile, env)
      const wrap = (
        key: 'externalFence' | 'viewEvidence',
        select: (
          legacy: () => unknown,
          candidate: () => unknown,
        ) => unknown,
      ) => (legacy: () => unknown, candidate: () => unknown): unknown => {
        observed.invoked.push(key)
        return select(
          () => {
            observed.choices.push(key + ':legacy')
            return legacy()
          },
          () => {
            observed.choices.push(key + ':candidate')
            return candidate()
          },
        )
      }
      return {
        ...real,
        externalFence: wrap('externalFence', real.externalFence as never) as never,
        viewEvidence: wrap('viewEvidence', real.viewEvidence as never) as never,
      }
    },
  }
})

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const SIX_TOOLS = [
  'blender_session',
  'blender_op',
  'blender_py',
  'blender_see',
  'blender_run',
  'blender_inspect',
] as const
const FENCE = ['4.1', '4.2', '4.9'] as const
const VIEW = ['4.1', '4.2', '6.7'] as const
const BOTH = ['4.1', '4.2', '4.9', '6.7'] as const
const ENV_KEYS = [
  'DSH_HOME',
  'DSH_BLENDER_HOME',
  'DSH_BLENDER_PROFILE_HOME',
  'DSH_BLENDER_PROFILE',
  'DSH_BLENDER_SHARED_HOME',
  'DSH_BLENDER_WORKDIR',
  KEY,
] as const
const BASELINE = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]))
const ARTIFACT_ROOT = pkgPath('temp', 'test-artifacts', 'workflow-tool-bindings')
const roots: string[] = []
const disposers: Array<() => void> = []
let backend: Awaited<ReturnType<typeof startFakeBackend>>

const attachments = {
  imageLimits: { mediaTypes: ['image/png'] },
  async saveImage({ data, name }: { data: Uint8Array; name: string }) {
    return {
      attachmentId: 'att-' + name,
      mediaType: 'image/png',
      bytes: data.length,
      width: 1,
      height: 1,
      name,
    }
  },
}

function isolatedHome(): string {
  mkdirSync(ARTIFACT_ROOT, { recursive: true })
  const home = mkdtempSync(path.join(ARTIFACT_ROOT, 'h-'))
  roots.push(home)
  return home
}

function plan(profile: 'web' | 'desktop', enable: readonly string[], version = ALPHA2): string {
  return JSON.stringify({ [profile]: { version, enable: [...enable] } })
}

function configureEnv(home: string, envProfile: string, rollout: string | undefined): void {
  delete process.env.DSH_BLENDER_HOME
  delete process.env.DSH_HOME
  process.env.DSH_BLENDER_PROFILE_HOME = home
  process.env.DSH_BLENDER_PROFILE = envProfile
  process.env.DSH_BLENDER_SHARED_HOME = path.join(home, 's')
  process.env.DSH_BLENDER_WORKDIR = path.join(home, 'w')
  if (rollout === undefined) delete process.env[KEY]
  else process.env[KEY] = rollout
  resetDnnHomeCache()
}

interface Surface {
  ctxProfile: string
  names: string[]
  run(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>
  dispose(): void
}

function createSurface(options: {
  envProfile?: string
  ctxProfile?: string
  rollout?: string
  blockedHome?: boolean
}): Surface {
  const envProfile = options.envProfile ?? options.ctxProfile ?? 'web'
  const ctxProfile = options.ctxProfile ?? envProfile
  const home = isolatedHome()
  if (options.blockedHome) writeFileSync(path.join(home, 'logs'), 'not a directory')
  configureEnv(home, envProfile, options.rollout)
  const fake = createFakeContext()
  ;(fake.ctx as HostContext).profileContext = { name: ctxProfile }
  ;(fake.ctx as unknown as { get: (name: string) => unknown }).get = (name: string) =>
    name === 'attachments' ? attachments : undefined
  plugin.apply(fake.ctx, { autoStart: false, tui: false, port: backend.port })
  disposers.push(() => fake.dispose())
  const names = fake.tools.map((tool) => tool.name)
  return {
    ctxProfile,
    names,
    async run(name, args) {
      const tool = fake.tools.find((item) => item.name === name)
      if (!tool || typeof tool.execute !== 'function') throw new Error('missing tool ' + name)
      return (await (tool.execute as (...a: unknown[]) => Promise<unknown>)(args, {})) as Record<
        string,
        unknown
      >
    },
    dispose() {
      fake.dispose()
    },
  }
}

function resetObserved(): void {
  observed.factoryProfiles.length = 0
  observed.invoked.length = 0
  observed.choices.length = 0
}

async function callPy(surface: Surface): Promise<void> {
  await surface.run('blender_py', { code: '1+1', see: false })
}

async function callSee(surface: Surface): Promise<void> {
  await surface.run('blender_see', { viewpoint: 'viewport', aspect: '16:9', max_size: 1024 })
}

beforeAll(async () => {
  backend = await startFakeBackend()
})

afterAll(async () => {
  await backend.close()
})

beforeEach(() => {
  resetObserved()
})

afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) {
    try {
      dispose()
    } catch {
      /* cleanup must not mask assertions */
    }
  }
  for (const key of ENV_KEYS) {
    const value = BASELINE.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  resetDnnHomeCache()
  for (const dir of roots.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      /* best-effort temp cleanup */
    }
  }
})

describe('workflow tool selector bindings through real plugin.apply', () => {
  it.each(['web', 'desktop'] as const)(
    'injects only matching lazy selectors and re-evaluates every call (%s)',
    async (profile) => {
      const surface = createSurface({ ctxProfile: profile, rollout: plan(profile, FENCE) })
      expect(surface.names).toEqual([...SIX_TOOLS])
      expect(observed.invoked).toEqual([])
      expect(observed.choices).toEqual([])

      await callPy(surface)
      expect(observed.invoked).toEqual(['externalFence'])
      expect(observed.choices).toEqual(['externalFence:candidate'])

      await callSee(surface)
      expect(observed.invoked).toEqual(['externalFence', 'viewEvidence'])
      expect(observed.choices).toEqual(['externalFence:candidate', 'viewEvidence:legacy'])

      const mark = backend.requests.length
      process.env[KEY] = plan(profile, [...FENCE, '6.7'])
      await callSee(surface)
      expect(observed.choices).toEqual([
        'externalFence:candidate',
        'viewEvidence:legacy',
        'viewEvidence:candidate',
      ])
      expect(backend.requests.slice(mark).some((r: { path: string }) => r.path === '/view')).toBe(
        true,
      )

      delete process.env[KEY]
      await callPy(surface)
      await callSee(surface)
      expect(observed.choices.slice(-2)).toEqual(['externalFence:legacy', 'viewEvidence:legacy'])

      process.env[KEY] = plan(profile, BOTH)
      await callPy(surface)
      await callSee(surface)
      expect(observed.choices.slice(-2)).toEqual([
        'externalFence:candidate',
        'viewEvidence:candidate',
      ])
      expect(observed.invoked.length).toBe(8)
    },
  )

  it.each(['web', 'desktop'] as const)(
    'keeps legacy channel for missing prerequisites, wrong version and other-target plan (%s)',
    async (profile) => {
      const other = profile === 'web' ? 'desktop' : 'web'
      const cases = [
        plan(profile, ['4.1', '4.2']),
        plan(profile, FENCE, '0.4.0-alpha.1'),
        plan(profile, FENCE, '0.4.0-alpha.3'),
        plan(other, [...FENCE, '6.7']),
      ]
      for (const rollout of cases) {
        resetObserved()
        const surface = createSurface({ ctxProfile: profile, rollout })
        const mark = backend.requests.length
        await callPy(surface)
        await callSee(surface)
        expect(observed.choices, rollout).toEqual(['externalFence:legacy', 'viewEvidence:legacy'])
        const paths = backend.requests
          .slice(mark)
          .map((request: { path: string }) => request.path)
        expect(paths, rollout).toContain('/act')
        expect(paths, rollout).toContain('/view')
      }
    },
  )

  it.each(['web', 'desktop'] as const)(
    'keeps legacy channel for wrong profile context (%s)',
    async (profile) => {
      const other = profile === 'web' ? 'desktop' : 'web'
      const surface = createSurface({
        envProfile: profile,
        ctxProfile: other,
        rollout: plan(profile, [...FENCE, '6.7']),
      })
      const mark = backend.requests.length
      await callPy(surface)
      await callSee(surface)
      expect(observed.invoked).toEqual([])
      const paths = backend.requests.slice(mark).map((request: { path: string }) => request.path)
      expect(paths).toContain('/act')
      expect(paths).toContain('/view')
    },
  )

  it('keeps legacy channel when profile home layout is unavailable', async () => {
    const surface = createSurface({
      ctxProfile: 'web',
      rollout: plan('web', [...FENCE, '6.7']),
      blockedHome: true,
    })
    expect(surface.names).toEqual([...SIX_TOOLS])
    const mark = backend.requests.length
    await callPy(surface)
    await callSee(surface)
    expect(observed.invoked).toEqual([])
    expect(observed.choices).toEqual([])
    const paths = backend.requests.slice(mark).map((request: { path: string }) => request.path)
    expect(paths).toContain('/act')
    expect(paths).toContain('/view')
  })
})
