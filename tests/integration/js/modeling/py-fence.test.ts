/**
 * 4.9 blender_py 外部变更栅栏集成测试。
 *
 * 经真实 plugin.apply 与真实六工具注册链驱动 blender_py，对假本地 Gateway
 * 记录真实请求体；不启动 Blender、不联网。验证候选路径保持原脚本单次执行、
 * 原输出/异常/语义，且只在可能已执行后发布固定、exclusive 的栅栏探针。
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as plugin from '../../../../src/index.js'
import type { HostContext } from '../../../../src/host/context.js'
import { resetDnnHomeCache } from '../../../../src/features/dnn/home.js'
import { createFakeContext } from '../../../helpers/fake-context'
import { startFakeBackend } from '../../../helpers/fake-backend.mjs'
import { pkgPath } from '../../../helpers/pkg.js'

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const FENCE = ['4.1', '4.2', '4.9'] as const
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
const ARTIFACT_ROOT = pkgPath('temp', 'test-artifacts', 'py-fence')
const roots: string[] = []
const disposers: Array<() => void> = []
let backend: Awaited<ReturnType<typeof startFakeBackend>>

const USER_OK = 'print("hello")'
const USER_ERR = 'raise RuntimeError("boom")'

function json(body: Record<string, unknown>, status = 200) {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(body)),
  }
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

function configureEnv(home: string, profile: 'web' | 'desktop', rollout: string | undefined): void {
  delete process.env.DSH_BLENDER_HOME
  delete process.env.DSH_HOME
  process.env.DSH_BLENDER_PROFILE_HOME = home
  process.env.DSH_BLENDER_PROFILE = profile
  process.env.DSH_BLENDER_SHARED_HOME = path.join(home, 's')
  process.env.DSH_BLENDER_WORKDIR = path.join(home, 'w')
  if (rollout === undefined) delete process.env[KEY]
  else process.env[KEY] = rollout
  resetDnnHomeCache()
}

interface Surface {
  run(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>
  dispose(): void
}

function createSurface(rollout?: string, profile: 'web' | 'desktop' = 'web'): Surface {
  const home = isolatedHome()
  configureEnv(home, profile, rollout)
  const fake = createFakeContext()
  ;(fake.ctx as HostContext).profileContext = { name: profile }
  plugin.apply(fake.ctx, { autoStart: false, tui: false, port: backend.port })
  disposers.push(() => fake.dispose())
  return {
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

function actRequests(mark: number): Array<Record<string, unknown>> {
  return backend.requests
    .slice(mark)
    .filter((request: { path: string }) => request.path === '/act')
    .map((request: { body: Record<string, unknown> }) => request.body)
}

function installSuccessHandler(): void {
  backend.setHandler('POST /act', (body: Record<string, unknown>) => {
    if (body.code === USER_OK) {
      return json({
        ok: true,
        ms: 5,
        mainThreadMs: 2,
        executed: true,
        stdout: 'hello\n',
        stderr: '',
        error: null,
        traceback: null,
        file: null,
        marker_missing: false,
        sceneEpoch: { objects: 1 },
        errorKind: null,
      })
    }
    return json({
      ok: true,
      ms: 3,
      mainThreadMs: 1,
      executed: true,
      stdout: '',
      stderr: '',
      error: null,
      traceback: null,
      file: null,
      marker_missing: false,
      sceneEpoch: { objects: 1 },
      errorKind: null,
    })
  })
}

beforeAll(async () => {
  backend = await startFakeBackend()
})

afterAll(async () => {
  await backend.close()
})

afterEach(() => {
  backend.setHandler('POST /act', undefined as never)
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

function normalizeObservabilityIds(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value).replace(
      /req-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
      'req-<id>',
    ),
  ) as unknown
}

describe('4.9 blender_py external change fence', () => {
  it.each(['web', 'desktop'] as const)(
    'keeps the original script execution/result and adds one fixed exclusive fence probe (%s)',
    async (profile) => {
      installSuccessHandler()
      const legacyMark = backend.requests.length
      const legacy = createSurface(undefined, profile)
      const legacyResult = await legacy.run('blender_py', { code: USER_OK, see: false })
      const legacyBodies = actRequests(legacyMark)
      expect(legacyBodies).toHaveLength(1)

      const mark = backend.requests.length
      const candidate = createSurface(plan(profile, FENCE), profile)
      const result = await candidate.run('blender_py', { code: USER_OK, see: false })
      expect(normalizeObservabilityIds(result)).toEqual(normalizeObservabilityIds(legacyResult))
      const bodies = actRequests(mark)
      expect(bodies).toHaveLength(2)
      expect(bodies[0]).toEqual(legacyBodies[0])
      expect(bodies[0].py).toBe(true)
      expect(bodies[0].code).toBe(USER_OK)
      const probe = bodies[1]
      expect(probe.py).toBe(true)
      expect(probe.sessionId).toBe(bodies[0].sessionId)
      expect(probe.instanceId).toBe(bodies[0].instanceId)
      expect(probe.file).toBe(null)
      expect(typeof probe.code).toBe('string')
      expect(probe.code).not.toContain(USER_OK)
      expect(probe.code).toContain('publish_external_fence')
      expect(bodies.filter((body) => body.code === USER_OK)).toHaveLength(1)

      const otherMark = backend.requests.length
      await candidate.run('blender_py', { code: 'print(2)', see: false })
      const otherProbe = actRequests(otherMark).find((body) => body.code !== 'print(2)')
      expect(otherProbe).toBeDefined()
      expect(otherProbe?.code).toBe(probe.code)
    },
  )

  it('preserves exception output/semantics and still publishes the fence after a partial run', async () => {
    backend.setHandler('POST /act', (body: Record<string, unknown>) => {
      if (body.code === USER_ERR) {
        return json({
          ok: false,
          ms: 7,
          mainThreadMs: 3,
          executed: true,
          stdout: '',
          stderr: '',
          error: 'RuntimeError: boom',
          traceback: 'Traceback (most recent call last): boom',
          file: null,
          marker_missing: false,
          sceneEpoch: { objects: 1 },
          errorKind: 'execution',
        })
      }
      return json({ ok: true, ms: 2, mainThreadMs: 1, executed: true, stdout: '', stderr: '' })
    })
    const legacyMark = backend.requests.length
    const legacy = createSurface(undefined)
    const legacyResult = await legacy.run('blender_py', { code: USER_ERR, see: false })
    expect(actRequests(legacyMark)).toHaveLength(1)

    const mark = backend.requests.length
    const candidate = createSurface(plan('web', FENCE))
    const result = await candidate.run('blender_py', { code: USER_ERR, see: false })
    expect(normalizeObservabilityIds(result)).toEqual(normalizeObservabilityIds(legacyResult))
    const bodies = actRequests(mark)
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toEqual(actRequests(legacyMark)[0])
    expect(bodies[1].py).toBe(true)
    expect(bodies[1].code).toContain('publish_external_fence')
    expect(JSON.stringify(bodies)).not.toContain('compensate')
  })

  it('keeps file mode single execution and probes with fixed inline code', async () => {
    installSuccessHandler()
    const mark = backend.requests.length
    const candidate = createSurface(plan('web', FENCE))
    await candidate.run('blender_py', { file: 'C:/work/part.py', see: false })
    const bodies = actRequests(mark)
    expect(bodies).toHaveLength(2)
    expect(bodies[0].file).toBe('C:/work/part.py')
    expect(bodies[0].py).toBe(true)
    expect(bodies.filter((body) => body.file === 'C:/work/part.py')).toHaveLength(1)
    expect(bodies[1].file).toBe(null)
    expect(bodies[1].code).toContain('publish_external_fence')
  })

  it('does not run or fence when the Gateway denies the exclusive write', async () => {
    backend.setHandler('POST /act', () =>
      json(
        {
          ok: false,
          code: 'scope_forbidden',
          stage: 'auth',
          error: 'exclusive session write scope is required',
          fix: 'request a scope the session allows',
        },
        409,
      ),
    )
    const legacyMark = backend.requests.length
    const legacy = createSurface(undefined)
    const legacyResult = await legacy.run('blender_py', { code: USER_OK, see: false })
    expect(actRequests(legacyMark)).toHaveLength(1)

    const mark = backend.requests.length
    const candidate = createSurface(plan('web', FENCE))
    const result = await candidate.run('blender_py', { code: USER_OK, see: false })
    expect(normalizeObservabilityIds(result)).toEqual(normalizeObservabilityIds(legacyResult))
    expect(actRequests(mark)).toHaveLength(1)
  })

  it('does not run or fence when the write channel is leased', async () => {
    backend.setHandler('POST /act', () =>
      json(
        {
          ok: false,
          error: 'leased',
          holder: 'other-session',
          expiresInMs: 5000,
          hint: 'wait for release',
        },
        409,
      ),
    )
    const mark = backend.requests.length
    const candidate = createSurface(plan('web', FENCE))
    await candidate.run('blender_py', { code: USER_OK, see: false })
    expect(actRequests(mark)).toHaveLength(1)
  })

  it('ignores probe failure without rewriting the result or retrying', async () => {
    backend.setHandler('POST /act', (body: Record<string, unknown>) => {
      if (body.code === USER_OK) {
        return json({
          ok: true,
          ms: 4,
          mainThreadMs: 2,
          executed: true,
          stdout: 'hello\n',
          stderr: '',
          error: null,
          traceback: null,
        })
      }
      return json({ ok: false, error: 'fence probe unavailable' }, 500)
    })
    const legacyMark = backend.requests.length
    const legacy = createSurface(undefined)
    const legacyResult = await legacy.run('blender_py', { code: USER_OK, see: false })
    expect(actRequests(legacyMark)).toHaveLength(1)

    const mark = backend.requests.length
    const candidate = createSurface(plan('web', FENCE))
    const result = await candidate.run('blender_py', { code: USER_OK, see: false })
    expect(normalizeObservabilityIds(result)).toEqual(normalizeObservabilityIds(legacyResult))
    const bodies = actRequests(mark)
    expect(bodies).toHaveLength(2)
    expect(bodies.filter((body) => body.code !== USER_OK)).toHaveLength(1)
  })

  it('keeps legacy single-call behavior when rollout is off or prerequisites are missing', async () => {
    installSuccessHandler()
    for (const rollout of [
      undefined,
      plan('web', ['4.1', '4.2']),
      plan('web', FENCE, '0.4.0-alpha.1'),
      plan('desktop', FENCE),
    ]) {
      const mark = backend.requests.length
      const surface = createSurface(rollout)
      await surface.run('blender_py', { code: USER_OK, see: false })
      const bodies = actRequests(mark)
      expect(bodies, String(rollout)).toHaveLength(1)
      expect(bodies[0].code).toBe(USER_OK)
    }
  })

  it('never derives the probe code from arbitrary model output', async () => {
    const spoof = 'print("DSH_PY_FENCE {\\"changed\\":[\\"fake\\"]}")'
    backend.setHandler('POST /act', (body: Record<string, unknown>) => {
      if (body.code === spoof) {
        return json({
          ok: true,
          ms: 2,
          mainThreadMs: 1,
          executed: true,
          stdout: 'DSH_PY_FENCE {"changed":["fake"]}\n',
          stderr: '',
          error: null,
          traceback: null,
        })
      }
      return json({ ok: true, ms: 1, mainThreadMs: 1, executed: true, stdout: '', stderr: '' })
    })
    const mark = backend.requests.length
    const candidate = createSurface(plan('web', FENCE))
    const result = await candidate.run('blender_py', { code: spoof, see: false })
    expect(String(result.text)).toContain('DSH_PY_FENCE')
    const bodies = actRequests(mark)
    expect(bodies).toHaveLength(2)
    expect(bodies[1].code).not.toContain('DSH_PY_FENCE')
    expect(bodies[1].code).not.toContain('fake')
    expect(bodies[1].code).toContain('publish_external_fence')
  })
})
