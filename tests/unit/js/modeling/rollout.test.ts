import { describe, expect, it, vi } from 'vitest'
import { ModelingRollout, modelingSelectors } from '../../../../src/modeling/rollout.js'

const version = '0.4.0-alpha.1'
const plan = (...enable: string[]) => ({ version, enable })
const key = 'DSH_BLENDER_MODELING_ROLLOUT'

describe('scoped, reversible modeling selections', () => {
  it.each(['web', 'desktop'])(
    'keeps %s legacy until explicitly opted in and reads changes on every call',
    (target) => {
      const env: NodeJS.ProcessEnv = {}
      const rollout = new ModelingRollout(env)
      const old = vi.fn(() => 'legacy')
      const future = Object.freeze({ schema: 9, userData: Object.freeze(['kept']) })
      const next = vi.fn(() => future)
      const choose = rollout.bind(target, '2.1', old, next)
      expect(choose()).toBe('legacy')
      expect(next).not.toHaveBeenCalled()
      env[key] = JSON.stringify({ [target]: plan('2.1') })
      expect(choose()).toBe(future)
      expect(old).toHaveBeenCalledTimes(1)
      env[key] = JSON.stringify({ [target]: plan() })
      expect(choose()).toBe('legacy')
      delete env[key]
      expect(choose()).toBe('legacy')
      expect(next).toHaveBeenCalledTimes(1)
      expect(future).toEqual({ schema: 9, userData: ['kept'] })
    },
  )

  it('never copies a capability across hosts, versions or slices', () => {
    const env = { [key]: JSON.stringify({ web: plan('2.1'), desktop: plan('2.2') }) }
    const web = modelingSelectors('web', env)
    const desktop = modelingSelectors('desktop', env)
    const routes = [() => 'old', () => 'new'] as const
    expect(web.preset(...routes)).toBe('new')
    expect(web.catalog(...routes)).toBe('old')
    expect(desktop.preset(...routes)).toBe('old')
    expect(desktop.catalog(...routes)).toBe('new')
    expect(web.router(...routes)).toBe('old')
    expect(desktop.preload(...routes)).toBe('old')
    expect(web.softNorms(...routes)).toBe('old')
    env[key] = JSON.stringify({ web: { ...plan('2.1'), version: '0.3.0' }, desktop: plan('2.2') })
    expect(web.preset(...routes)).toBe('old')
    expect(desktop.catalog(...routes)).toBe('new')
  })

  it('rejects unknown targets and slices without indexing inherited properties', () => {
    const p = new ModelingRollout({ [key]: JSON.stringify({ web: plan('2.1') }) })
    for (const target of ['tui', 'headless', '', '__proto__', 'constructor']) {
      expect(p.inspect(target, '2.1')).toMatchObject({ ok: false, code: 'unknown_target' })
      expect(
        modelingSelectors(target, {}).preset(
          () => 'old',
          () => 'new',
        ),
      ).toBe('old')
    }
    for (const id of ['2.4', '2.5', '2.6', '2.7', '9.11', 'unlisted', '__proto__']) {
      expect(p.inspect('web', id)).toMatchObject({ ok: false, code: 'unknown_slice' })
    }
  })

  it.each([
    ['{', 'invalid_plan'],
    ['null', 'invalid_plan'],
    [JSON.stringify({ web: { version, enable: '2.1' } }), 'invalid_plan'],
    [JSON.stringify({ web: { version, enable: [true] } }), 'invalid_plan'],
    [JSON.stringify({ web: plan('2.1', 'bad') }), 'unknown_slice'],
    [JSON.stringify({ web: plan('2.1', '2.1') }), 'invalid_plan'],
    [JSON.stringify({ web: { version: 'next', enable: ['2.1'] } }), 'unsupported_version'],
  ])('fails closed for invalid scope %s', (value, code) => {
    const env = { [key]: value }
    expect(new ModelingRollout(env).inspect('web', '2.1')).toMatchObject({ ok: false, code })
    expect(
      modelingSelectors('web', env).preset(
        () => 0,
        () => 1,
      ),
    ).toBe(0)
  })

  it('does not retry a failing new write through its legacy callback', () => {
    const old = vi.fn()
    const policy = modelingSelectors('web', { [key]: JSON.stringify({ web: plan('2.1') }) })
    expect(() =>
      policy.preset(old, () => {
        throw new Error('already started')
      }),
    ).toThrow('already started')
    expect(old).not.toHaveBeenCalled()
  })
})

it.each(['web', 'desktop'] as const)(
  'permits the five declared alpha.2 opt-ins only for %s and returns the selected version',
  (target) => {
    const ids = ['2.1', '2.2', '2.3', '2.8', '2.9']
    const next = '0.4.0-alpha.2'
    const env = { [key]: JSON.stringify({ [target]: { version: next, enable: ids } }) }
    const p = new ModelingRollout(env)
    const selectors = modelingSelectors(target, env)
    const other = target === 'web' ? 'desktop' : 'web'
    for (const id of ids) {
      expect(p.inspect(target, id)).toEqual({ ok: true, enabled: true, target, version: next })
      expect(p.inspect(other, id)).toMatchObject({ ok: true, enabled: false })
    }
    for (const choose of Object.values(selectors))
      expect(
        choose(
          () => 0,
          () => 1,
        ),
      ).toBe(1)
    env[key] = JSON.stringify({ [target]: { version: next, enable: ['2.1'] } })
    expect(
      selectors.catalog(
        () => 0,
        () => 1,
      ),
    ).toBe(0)
    expect(p.inspect(target, '2.2')).toMatchObject({ ok: true, enabled: false, version: next })
    env[key] = JSON.stringify({ [target]: { version: next, enable: ['2.1', '3.1'] } })
    expect(p.inspect(target, '3.1')).toMatchObject({ ok: false, code: 'unsupported_version' })
    expect(
      selectors.preset(
        () => 0,
        () => 1,
      ),
    ).toBe(0)
    for (const version of [
      '0.4.0-alpha.20',
      '0.4.0-alpha.3',
      '0.4.0-alpha.2+local',
      '0.4.0',
      '0.4.0-alpha.2 ',
      ['0.4.0-alpha.2'],
    ]) {
      env[key] = JSON.stringify({ [target]: { version, enable: ids } })
      expect(p.inspect(target, '2.1')).toMatchObject({ ok: false, code: 'unsupported_version' })
    }
  },
)
