import { describe, expect, it, vi } from 'vitest'
import type { HostContext } from '../../../../src/host/context.js'
import { registerModelingPreset } from '../../../../src/modeling/guidance/preset.js'
import { modelingSelectors } from '../../../../src/modeling/rollout.js'

const env = {
  DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({
    web: { version: '0.4.0-alpha.2', enable: ['2.1'] },
  }),
}

describe('modeling preset status follows the actual registration', () => {
  it('distinguishes an explicit registration from an inactive profile and a disposed preset', async () => {
    const unregister = vi.fn(async () => {})
    let mounted: Promise<unknown> | undefined
    let release: () => Promise<void> = async () => {}
    const scope = {
      inject(_keys: string[], mount: (context: unknown) => Promise<void>) {
        mounted = mount(scope)
      },
      effect(start: () => () => Promise<void>) {
        release = start()
      },
      agentPresets: { register: async () => unregister },
    } as unknown as HostContext
    const off = registerModelingPreset(scope, modelingSelectors('desktop', env))
    expect(off).toMatchObject({ status: 'disabled' })
    const live = registerModelingPreset(scope, modelingSelectors('web', env))
    expect(live.status).toBe('pending')
    await mounted
    expect(live.status).toBe('registered')
    await release()
    expect(live.status).toBe('unavailable')
    expect(unregister).toHaveBeenCalledOnce()
  })
  it('does not treat a missing injection service as registration', () => {
    const result = registerModelingPreset({} as HostContext, modelingSelectors('web', env))
    expect(result).toMatchObject({ status: 'unavailable' })
  })
})
