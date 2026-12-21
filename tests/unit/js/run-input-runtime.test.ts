import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as plugin from '../../../src/index'
import { submitPayload, tuneArgs } from '../../../src/tools/run/execute.js'
import { createFakeContext, type CapturedTool } from '../../helpers/fake-context'
import { startFakeBackend } from '../../helpers/fake-backend.mjs'

describe('blender_run normalized inputs', () => {
  it('normalizes tune objects and object strings identically and rejects other shapes', () => {
    const expected = { ok: true, value: { engine: 'cycles', samples: 4 } }
    expect(tuneArgs({ engine: 'cycles', samples: 4 })).toEqual(expected)
    expect(tuneArgs('{"engine":"cycles","samples":4}')).toEqual(expected)
    expect(tuneArgs('{}')).toEqual({ ok: true })
    for (const bad of [[], '[]', 3, 'true', '{bad', null])
      expect(tuneArgs(bad).ok).toBe(bad === null)
  })
  it('forwards documented headless values by value and rejects non-string args for submit', () => {
    const p = submitPayload({
      kind: 'headless',
      script: 'print(1)',
      env: { P: 'v1' },
      shots: [{ name: 'a' }],
      expect: { minNewObjects: 1 },
      hard_exit: false,
      gpu: false,
      run_id: 'r-1',
      include_noise: true,
      timeout_ms: 9000,
      workdir: 'D:/w',
      args: '--probe "two words"',
    })
    expect(typeof p).toBe('object')
    expect(p as object).toMatchObject({
      op: 'start',
      kind: 'headless',
      script: 'print(1)',
      env: { P: 'v1' },
      shots: [{ name: 'a' }],
      expect: { minNewObjects: 1 },
      hard_exit: false,
      gpu: false,
      run_id: 'r-1',
      include_noise: true,
      timeout_ms: 9000,
      workdir: 'D:/w',
      args: '--probe "two words"',
    })
    expect(typeof submitPayload({ kind: 'headless', script: 'print(1)', args: {} })).toBe('string')
    expect(typeof submitPayload({ kind: 'headless', script: 'print(1)', args: [] })).toBe('string')
  })
  it('keeps camera booleans distinct from camera names', () => {
    expect(submitPayload({ kind: 'render', file: 'x.blend', camera: true })).toMatchObject({
      camera: true,
    })
    expect(submitPayload({ kind: 'render', file: 'x.blend', camera: 'Camera' })).toMatchObject({
      camera: 'Camera',
    })
    expect(submitPayload({ kind: 'render', file: 'x.blend', camera: 'true' })).toMatchObject({
      camera: 'true',
    })
  })
})

describe('blender_run runtime requests against a fake Gateway', () => {
  let backend: Awaited<ReturnType<typeof startFakeBackend>>
  let fake: ReturnType<typeof createFakeContext>
  let tools: CapturedTool[]

  function tool(name: string): CapturedTool {
    const t = tools.find((x) => x.name === name)
    if (!t) throw new Error('missing tool ' + name)
    return t
  }
  async function run(args: unknown): Promise<Record<string, any>> {
    return (await (tool('blender_run').execute as any)(args, {})) as Record<string, any>
  }
  function since(mark: number, path: string): any[] {
    return backend.requests.slice(mark).filter((r: any) => r.path === path)
  }

  beforeAll(async () => {
    backend = await startFakeBackend()
    fake = createFakeContext()
    plugin.apply(fake.ctx, { autoStart: false, tui: false, port: backend.port })
    tools = fake.tools
  })
  afterAll(async () => {
    fake.dispose()
    await backend.close()
  })

  it('treats empty object, "{}" and omitted tune args as the same default /perf request', async () => {
    const bodies: unknown[] = []
    for (const args of [{}, '{}', undefined]) {
      const mark = backend.requests.length
      const out = await run({
        action: 'tune',
        op: 'status',
        ...(args === undefined ? {} : { args }),
      })
      expect(out.text, JSON.stringify(args)).toContain('RUN tune status')
      const reqs = since(mark, '/perf')
      expect(reqs, JSON.stringify(args)).toHaveLength(1)
      expect(reqs[0].body.args, JSON.stringify(args)).toBeUndefined()
      bodies.push(reqs[0].body)
    }
    expect(bodies[0]).toEqual(bodies[1])
    expect(bodies[0]).toEqual(bodies[2])
  })

  it('sends the same /perf args record for non-empty objects and equivalent JSON strings', async () => {
    const mark1 = backend.requests.length
    const a = await run({ action: 'tune', op: 'status', args: { engine: 'cycles', samples: 4 } })
    expect(a.text).toContain('RUN tune status')
    const mark2 = backend.requests.length
    const b = await run({
      action: 'tune',
      op: 'status',
      args: '{"engine":"cycles","samples":4}',
    })
    expect(b.text).toContain('RUN tune status')
    const body1 = since(mark1, '/perf')[0].body
    const body2 = since(mark2, '/perf')[0].body
    expect(body1.args).toEqual({ engine: 'cycles', samples: 4 })
    expect(body2.args).toEqual({ engine: 'cycles', samples: 4 })
    expect(body1).toEqual(body2)
  })

  it('rejects invalid tune args before any /perf or /job request', async () => {
    // Strings pass the DSH schema and must be rejected by the host normalizer.
    for (const bad of ['true', '{bad', '"str"', '[]', '[1]']) {
      const mark = backend.requests.length
      const out = await run({ action: 'tune', op: 'status', args: bad })
      expect(out.envelope?.code, JSON.stringify(bad)).toBe('invalid_params')
      expect(since(mark, '/perf'), JSON.stringify(bad)).toHaveLength(0)
      expect(since(mark, '/job'), JSON.stringify(bad)).toHaveLength(0)
    }
    // Arrays and scalars never pass the compiled DSH parameter schema.
    for (const bad of [[], [1], 3]) {
      const mark = backend.requests.length
      await expect(
        run({ action: 'tune', op: 'status', args: bad }),
        JSON.stringify(bad),
      ).rejects.toThrow(/invalid arguments/)
      expect(since(mark, '/perf'), JSON.stringify(bad)).toHaveLength(0)
      expect(since(mark, '/job'), JSON.stringify(bad)).toHaveLength(0)
    }
  })

  it('forwards headless strings, camera booleans and documented fields by value to /job', async () => {
    let mark = backend.requests.length
    const headless = await run({
      action: 'submit',
      kind: 'headless',
      script: 'print(1)',
      outdir: 'D:/out',
      workdir: 'D:/w',
      args: '--probe "two words"',
      env: { DSH_PROBE_ENV: 'v1' },
      shots: [{ name: 'iso' }],
      expect: { minNewObjects: 1 },
      hard_exit: false,
      gpu: false,
      run_id: 'r-1',
      include_noise: true,
      timeout_ms: 9000,
    })
    expect(headless.text).toContain('RUN')
    const body = since(mark, '/job')[0]?.body
    expect(body).toMatchObject({
      op: 'start',
      kind: 'headless',
      script: 'print(1)',
      outdir: 'D:/out',
      workdir: 'D:/w',
      args: '--probe "two words"',
      env: { DSH_PROBE_ENV: 'v1' },
      shots: [{ name: 'iso' }],
      expect: { minNewObjects: 1 },
      hard_exit: false,
      gpu: false,
      run_id: 'r-1',
      include_noise: true,
      timeout_ms: 9000,
    })
    expect(typeof body.args).toBe('string')

    mark = backend.requests.length
    await run({ action: 'submit', kind: 'render', file: 'x.blend', camera: true })
    expect(since(mark, '/job')[0]?.body.camera).toBe(true)

    mark = backend.requests.length
    await run({ action: 'submit', kind: 'render', file: 'x.blend', camera: 'Camera' })
    expect(since(mark, '/job')[0]?.body.camera).toBe('Camera')

    mark = backend.requests.length
    await run({ action: 'submit', kind: 'render', file: 'x.blend', camera: 'true' })
    expect(since(mark, '/job')[0]?.body.camera).toBe('true')
  })

  it('never posts /job when a headless submit has non-string args', async () => {
    const mark = backend.requests.length
    const out = await run({
      action: 'submit',
      kind: 'headless',
      script: 'print(1)',
      args: {},
    })
    expect(out.envelope?.code).toBe('invalid_params')
    expect(since(mark, '/job')).toHaveLength(0)
  })
})
