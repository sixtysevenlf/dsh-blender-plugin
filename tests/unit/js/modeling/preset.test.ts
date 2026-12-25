import { expect, it, vi } from 'vitest'
import type { HostContext } from '../../../../src/host/context.js'
import { modelingSelectors } from '../../../../src/modeling/rollout.js'
import { modelingPreset, registerModelingPreset } from '../../../../src/modeling/guidance/preset.js'

function selection(target: string, enabled = true) {
  return modelingSelectors(target, {
    DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({
      [target]: { version: '0.4.0-alpha.1', enable: enabled ? ['2.1'] : [] },
    }),
  })
}

it.each(['web', 'desktop'])(
  'registers one native preset only on opt-in for %s and releases it',
  async (target) => {
    const remove = vi.fn()
    const register = vi.fn(async () => remove)
    const teardown: Array<() => Promise<void>> = []
    const host = {
      agentPresets: { register },
      effect(install: () => () => Promise<void>) {
        teardown.push(install())
      },
      inject: vi.fn(async (keys: string[], mount: (scope: unknown) => unknown) => {
        expect(keys).toEqual(['agentPresets'])
        await mount(host)
      }),
    }
    const ctx = host as unknown as HostContext
    registerModelingPreset(ctx, selection(target, false))
    expect(host.inject).not.toHaveBeenCalled()
    registerModelingPreset(ctx, selection(target))
    await Promise.all(host.inject.mock.results.map((r) => r.value))
    expect(register).toHaveBeenCalledExactlyOnceWith(modelingPreset(selection(target)))
    expect(teardown).toHaveLength(1)
    await teardown[0]()
    expect(remove).toHaveBeenCalledOnce()
  },
)

it('degrades missing or failing preset services without publishing a replacement', async () => {
  const warn = vi.fn()
  const host = {
    logger: { warn },
    inject: vi.fn((_: string[], mount: (s: unknown) => unknown) =>
      mount({
        agentPresets: {
          register: async () => {
            throw Error('duplicate preset')
          },
        },
        effect: (run: () => unknown) => run(),
      }),
    ),
  }
  registerModelingPreset(host as unknown as HostContext, selection('web'))
  await Promise.all(host.inject.mock.results.map((r) => r.value))
  expect(warn).toHaveBeenCalled()
  expect(() => registerModelingPreset({} as HostContext, selection('desktop'))).not.toThrow()
})

it.each(['win32', 'linux'] as const)(
  'keeps platform shell, PTC and native tools on %s',
  (platform) => {
    const row = modelingPreset(selection('web'), platform)
    expect(row.id).toBe('blender-modeling')
    const ids = row.plugins.map((p) => p.id)
    expect(ids).toEqual([
      'persona',
      'tool-registry-ptc',
      'tool-skill',
      platform === 'win32' ? 'tool-pwsh' : 'tool-bash',
      'tool-jobs',
      'tool-fs',
      'tool-fs-search',
      'tool-web',
      'compaction',
    ])
    expect(JSON.stringify(row)).not.toMatch(
      /"(?:allow|deny|filter|whitelist|blacklist|restrict)"\s*:/i,
    )
    expect(row.plugins.find((p) => p.id === 'tool-skill')?.name).toBe('@deepseek-ai/dsh-tool-skill')
  },
)

it('does not prescribe the long compatibility handbook when only the preset is enabled', () => {
  const row = modelingPreset(selection('web'))
  const prompt = row.plugins.find((p) => p.id === 'persona')?.config as { suffix: string }
  expect(prompt.suffix).not.toContain('load blender-modeling first')
  expect(prompt.suffix).toContain('legacy handbook')
  expect(prompt.suffix).toContain('short router')
})

it.each([false, true])(
  'leaves no active preset if effect registration fails (ran installer: %s)',
  async (run) => {
    let active = 0
    const warn = vi.fn()
    const mount = vi.fn(async (_keys: string[], fn: (scope: unknown) => unknown) => {
      await fn({
        agentPresets: {
          register: async () => {
            active++
            return async () => {
              active--
            }
          },
        },
        effect: (installer: () => unknown) => {
          if (run) installer()
          throw Error('INACTIVE_EFFECT')
        },
      })
    })
    registerModelingPreset(
      { inject: mount, logger: { warn } } as unknown as HostContext,
      selection('web'),
    )
    await Promise.all(mount.mock.results.map((r) => r.value))
    expect(active).toBe(0)
    expect(warn).toHaveBeenCalled()
  },
)
