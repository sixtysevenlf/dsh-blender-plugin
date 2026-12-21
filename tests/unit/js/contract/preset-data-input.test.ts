import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as plugin from '../../../../src/index'
import { buildPresetArgs } from '../../../../src/tools/op/preset.js'
import { createFakeContext, type CapturedTool } from '../../../helpers/fake-context'
import { startFakeBackend } from '../../../helpers/fake-backend.mjs'

describe('preset data input', () => {
  it('preserves objects and parses JSON object strings to the same nested record', () => {
    const obj = { 'inputs.Roughness': 0.4, nested: { a: [1, 2] } }
    const a = buildPresetArgs({ op: 'save', name: 'mat', data: obj }) as {
      args: Record<string, unknown>
    }
    const b = buildPresetArgs({ op: 'save', name: 'mat', data: JSON.stringify(obj) }) as {
      args: Record<string, unknown>
    }
    expect(a.args).toEqual(b.args)
    expect(a.args.data).toEqual(obj)
    expect(a.args.data).not.toBe(obj)
    expect(a.args).toMatchObject({ name: 'mat' })
    expect(a.args.overwrite).toBeUndefined()
    expect(buildPresetArgs({ op: 'save', overwrite: false, data: { a: 1 } })).toMatchObject({
      args: { overwrite: false },
    })
  })
  it('returns structured invalid_params for arrays, scalars and truncated JSON', () => {
    for (const bad of [[], [1], 7, true, 'true', '{bad', '[]']) {
      const got = buildPresetArgs({ op: 'save', data: bad as never }) as {
        error?: { envelope?: { code?: string } }
      }
      expect(got.error?.envelope?.code, JSON.stringify(bad)).toBe('invalid_params')
    }
  })
})

describe('preset data reaches the Gateway through blender_op', () => {
  let backend: Awaited<ReturnType<typeof startFakeBackend>>
  let fake: ReturnType<typeof createFakeContext>
  let tools: CapturedTool[]

  async function run(args: unknown): Promise<Record<string, any>> {
    const t = tools.find((x) => x.name === 'blender_op')
    if (!t) throw new Error('missing blender_op')
    return (await (t.execute as any)(args, {})) as Record<string, any>
  }
  function presetRequests(mark: number): any[] {
    return backend.requests.slice(mark).filter((r: any) => r.path === '/preset')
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

  it('sends the same nested data for an object and an equivalent JSON string', async () => {
    const mark1 = backend.requests.length
    const objOut = await run({
      action: 'preset',
      op: 'save',
      name: 'mat',
      data: { 'inputs.Roughness': 0.4 },
    })
    expect(objOut.text).toContain('PRESET save ok')
    const req1 = presetRequests(mark1)
    expect(req1).toHaveLength(1)
    expect(req1[0].body.args.data).toEqual({ 'inputs.Roughness': 0.4 })

    const mark2 = backend.requests.length
    const strOut = await run({
      action: 'preset',
      op: 'save',
      name: 'mat',
      data: '{ "inputs.Roughness": 0.4 }',
    })
    expect(strOut.text).toContain('PRESET save ok')
    const req2 = presetRequests(mark2)
    expect(req2).toHaveLength(1)
    expect(req2[0].body.args.data).toEqual({ 'inputs.Roughness': 0.4 })
    expect(req2[0].body).toEqual(req1[0].body)
  })

  it('returns invalid_params and sends no /preset request for invalid data', async () => {
    for (const bad of ['{bad', '[]', [], 7, true]) {
      const mark = backend.requests.length
      const out = await run({ action: 'preset', op: 'save', name: 'mat', data: bad })
      expect(out.envelope?.code, JSON.stringify(bad)).toBe('invalid_params')
      expect(presetRequests(mark), JSON.stringify(bad)).toHaveLength(0)
    }
  })
})
