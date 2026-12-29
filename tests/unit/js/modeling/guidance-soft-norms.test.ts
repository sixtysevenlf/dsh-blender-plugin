import { expect, it, vi } from 'vitest'
import type { HostContext } from '../../../../src/host/context.js'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import { executeRun } from '../../../../src/tools/run/execute.js'
import { guidanceFor } from '../../../../src/modeling/guidance/host-adapter.js'
import { modelingSelectors } from '../../../../src/modeling/rollout.js'
import { modelingPreset, registerModelingPreset } from '../../../../src/modeling/guidance/preset.js'
import { registerModelingKnowledge } from '../../../../src/modeling/guidance/native-catalog.js'

async function capture(target: string, soft: boolean, version = '0.4.0-alpha.1') {
  const policy = modelingSelectors(target, {
    DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({
      [target]: {
        version,
        enable: ['2.1', '2.2', '2.3', ...(soft ? ['2.9'] : [])],
      },
    }),
  })
  const definitions: ReturnType<typeof modelingPreset>[] = []
  const providers: any[] = []
  const guard = vi.fn()
  const ctx = {
    tools: { guard },
    inject(keys: string[], attach: (scope: unknown) => unknown) {
      if (keys.includes('skills'))
        attach({ skills: { registerProvider: (f: () => unknown) => providers.push(f()) } })
      if (keys.includes('agentPresets'))
        attach({
          agentPresets: {
            register: async (row: ReturnType<typeof modelingPreset>) => {
              definitions.push(row)
              return async () => {}
            },
          },
          effect: (fn: () => unknown) => fn(),
        })
    },
  } as unknown as HostContext
  registerModelingKnowledge(ctx, policy)
  registerModelingPreset(ctx, policy)
  const skill = await providers[0].get((await providers[0].list())[0], {})
  expect(guard).not.toHaveBeenCalled()
  expect(guidanceFor(ctx)).toBeUndefined()
  expect(definitions).toHaveLength(1)
  const persona = definitions[0].plugins.find((p) => p.id === 'persona')?.config as {
    suffix: string
  }
  const requestJson = vi.fn(async () => ({
    ok: true,
    value: { ok: true, job: { id: 'bounds-check', kind: 'headless', state: 'queued' } },
  }))
  const binding = { ensureReady: async () => ({ ok: true }), client: { requestJson } }
  const script = 'import bpy\nprint(tuple(bpy.context.object.dimensions))'
  const response = await executeRun(binding as unknown as GatewayBinding, {
    action: 'submit',
    kind: 'headless',
    script,
  })
  expect(response).toMatchObject({ text: expect.stringContaining('RUN bounds-check') })
  expect(requestJson).toHaveBeenCalledOnce()
  expect(requestJson).toHaveBeenCalledWith(
    expect.objectContaining({
      method: 'POST',
      path: '/job',
      body: { op: 'start', kind: 'headless', script },
    }),
  )
  expect(guard).not.toHaveBeenCalled()
  return {
    prompt: persona.suffix,
    entry: skill.content as string,
    plugins: definitions[0].plugins.filter((p) => p.id !== 'persona'),
  }
}

it.each(['web', 'desktop'])(
  'adds 2.9 soft instructions only on the selected %s entry and persona',
  async (target) => {
    const before = await capture(target, false)
    const after = await capture(target, true)
    for (const text of [before.prompt, before.entry]) {
      expect(text).not.toContain('自建建模任务树')
      expect(text).not.toContain('同一个 `run_code`')
      expect(text).not.toContain('<!-- guidance:')
    }
    for (const text of [after.prompt, after.entry]) {
      expect(text).toContain('自建建模任务树')
      expect(text).toContain('原生 Skill')
      expect(text).toContain('主动读取')
      expect(text).toContain('同一个 `run_code`')
      expect(text).toContain('`blender_see`')
      expect(text).toContain('数值')
      expect(text).not.toContain('<!-- guidance:')
      expect(text).not.toMatch(/必须截图|逐次审批|等待用户批准任务树/)
    }
    expect(after.plugins).toEqual(before.plugins)
    expect(await capture(target, false)).toEqual(before)
  },
)

it('keeps both targets on the same model-visible guidance', async () => {
  expect(await capture('web', true)).toEqual(await capture('desktop', true))
})

it.each(['web', 'desktop'])(
  'protects a requested editable master and baked copy on %s',
  async (target) => {
    for (const version of ['0.4.0-alpha.1', '0.4.0-alpha.2']) {
      const on = await capture(target, true, version)
      const off = await capture(target, false, version)
      expect(on.entry).toContain('保留可编辑母版')
      expect(on.entry).toContain('只在副本上固化')
      expect(on.entry).toContain('分别复核')
      expect(off.entry).not.toContain('只在副本上固化')
      expect(on.prompt).toContain('同一个 `run_code`')
      expect(off.prompt).not.toContain('同一个 `run_code`')
      expect(on.plugins).toEqual(off.plugins)
    }
  },
)
