import { describe, expect, it, vi } from 'vitest'
import {
  ModelingRollout,
  modelingSelectors,
  operatorSelectors,
  workflowSelectors,
} from '../../../../src/modeling/rollout.js'
import type { OperatorSelectors, WorkflowSelectors } from '../../../../src/modeling/rollout.js'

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
  'permits the declared alpha.2 opt-ins only for %s and returns the selected version',
  (target) => {
    const ids = ['2.1', '2.2', '2.3', '2.8', '2.9', '4.1', '4.2', '3.6', '3.7']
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

describe('operator selectors', () => {
  const alpha2 = '0.4.0-alpha.2'
  const all = ['4.1', '4.2', '3.6', '3.7'] as const
  const routes = [() => 'legacy', () => 'candidate'] as const
  const envFor = (
    target: 'web' | 'desktop',
    enable: readonly string[],
    version: unknown = alpha2,
  ) => ({
    [key]: JSON.stringify({ [target]: { version, enable } }),
  })

  it('returns a frozen three-selector surface that defaults to legacy on both targets', () => {
    for (const target of ['web', 'desktop'] as const) {
      const selectors: OperatorSelectors = operatorSelectors(target, {})
      expect(Object.isFrozen(selectors)).toBe(true)
      expect(Object.keys(selectors).sort()).toEqual(['operators', 'taskActions', 'taskInvocation'])
      for (const choose of Object.values(selectors)) {
        expect(choose.length).toBe(2)
        const candidate = vi.fn(() => 'candidate')
        expect(choose(() => 'legacy', candidate)).toBe('legacy')
        expect(candidate).not.toHaveBeenCalled()
      }
    }
  })

  it.each(['web', 'desktop'] as const)(
    'enables operator selectors cumulatively on %s only when every prerequisite is opted in',
    (target) => {
      const other = target === 'web' ? 'desktop' : 'web'
      const partial = operatorSelectors(target, envFor(target, ['4.1', '4.2']))
      expect(partial.operators(...routes)).toBe('candidate')
      expect(partial.taskActions(...routes)).toBe('legacy')
      expect(partial.taskInvocation(...routes)).toBe('legacy')
      for (const choose of Object.values(
        operatorSelectors(other, envFor(target, ['4.1', '4.2'])),
      )) {
        expect(choose(...routes)).toBe('legacy')
      }
      const actions = operatorSelectors(target, envFor(target, ['4.1', '4.2', '3.6']))
      expect(actions.operators(...routes)).toBe('candidate')
      expect(actions.taskActions(...routes)).toBe('candidate')
      expect(actions.taskInvocation(...routes)).toBe('legacy')
      const full = envFor(target, all)
      for (const choose of Object.values(operatorSelectors(target, full))) {
        expect(choose(...routes)).toBe('candidate')
      }
      for (const choose of Object.values(operatorSelectors(other, full))) {
        expect(choose(...routes)).toBe('legacy')
      }
    },
  )

  it('closes only selectors whose own prerequisites are missing', () => {
    const cases: Array<[string[], boolean, boolean, boolean]> = [
      [['4.1'], false, false, false],
      [['4.2'], false, false, false],
      [['4.1', '3.6', '3.7'], false, false, false],
      [['4.2', '3.6', '3.7'], false, false, false],
      [['4.1', '4.2'], true, false, false],
      [['4.1', '4.2', '3.7'], true, false, false],
      [['4.1', '4.2', '3.6'], true, true, false],
      [['4.1', '4.2', '3.6', '3.7'], true, true, true],
    ]
    for (const [enable, operators, taskActions, taskInvocation] of cases) {
      const selectors = operatorSelectors('web', envFor('web', enable))
      expect([
        selectors.operators(...routes),
        selectors.taskActions(...routes),
        selectors.taskInvocation(...routes),
      ]).toEqual([
        operators ? 'candidate' : 'legacy',
        taskActions ? 'candidate' : 'legacy',
        taskInvocation ? 'candidate' : 'legacy',
      ])
    }
  })

  it('re-reads the environment on every call and skips the candidate while disabled', () => {
    const env: NodeJS.ProcessEnv = {}
    const selectors = operatorSelectors('web', env)
    const legacy = vi.fn(() => 'legacy')
    const candidate = vi.fn(() => 'candidate')
    expect(selectors.operators(legacy, candidate)).toBe('legacy')
    expect(candidate).not.toHaveBeenCalled()
    env[key] = JSON.stringify({ web: { version: alpha2, enable: ['4.1', '4.2'] } })
    expect(selectors.operators(legacy, candidate)).toBe('candidate')
    env[key] = JSON.stringify({ web: { version: alpha2, enable: ['4.1'] } })
    expect(selectors.operators(legacy, candidate)).toBe('legacy')
    delete env[key]
    expect(selectors.operators(legacy, candidate)).toBe('legacy')
    expect(candidate).toHaveBeenCalledTimes(1)
    expect(legacy).toHaveBeenCalledTimes(3)
  })

  it('evaluates all prerequisites from one environment value per call', () => {
    let reads = 0
    const value = JSON.stringify({
      web: { version: alpha2, enable: ['4.1', '4.2', '3.6', '3.7'] },
    })
    const env = {
      get DSH_BLENDER_MODELING_ROLLOUT() {
        reads += 1
        return value
      },
    } as NodeJS.ProcessEnv
    const selectors = operatorSelectors('web', env)
    expect(
      selectors.taskInvocation(
        () => 'legacy',
        () => 'candidate',
      ),
    ).toBe('candidate')
    expect(reads).toBe(1)
  })

  it.each([
    ['{', 'invalid_plan'],
    ['null', 'invalid_plan'],
    [JSON.stringify({ web: { version: alpha2, enable: '4.1' } }), 'invalid_plan'],
    [JSON.stringify({ web: { version: alpha2, enable: [true] } }), 'invalid_plan'],
    [JSON.stringify({ web: { version: alpha2, enable: ['4.1', '4.2', '4.2'] } }), 'invalid_plan'],
    [
      JSON.stringify({ web: { version: alpha2, enable: ['4.1', '4.2', '3.1'] } }),
      'unsupported_version',
    ],
    [JSON.stringify({ web: { version: alpha2, enable: ['4.1', '4.2', 'bad'] } }), 'unknown_slice'],
    [JSON.stringify({ web: { version: 'next', enable: ['4.1', '4.2'] } }), 'unsupported_version'],
    [
      JSON.stringify({ web: { version: alpha2, enable: ['4.1', '4.2'], extra: true } }),
      'invalid_plan',
    ],
  ])('operator selectors fail closed for invalid scope %s', (value, code) => {
    const env = { [key]: value }
    expect(new ModelingRollout(env).inspect('web', '4.1')).toMatchObject({ ok: false, code })
    for (const choose of Object.values(operatorSelectors('web', env))) {
      expect(
        choose(
          () => 0,
          () => 1,
        ),
      ).toBe(0)
    }
  })

  it('keeps 3.1 and other internal slices rejected at alpha.2 and closes dependent selectors', () => {
    for (const internal of ['3.1', '3.2', '3.3', '3.4', '3.5']) {
      const env = {
        [key]: JSON.stringify({ web: { version: alpha2, enable: [...all, internal] } }),
      }
      expect(new ModelingRollout(env).inspect('web', internal)).toMatchObject({
        ok: false,
        code: 'unsupported_version',
      })
      for (const choose of Object.values(operatorSelectors('web', env))) {
        expect(
          choose(
            () => 0,
            () => 1,
          ),
        ).toBe(0)
      }
    }
  })

  it('fails closed for near-miss alpha.2 versions, unknown profiles and independent slices', () => {
    for (const version of [
      '0.4.0-alpha.20',
      '0.4.0-alpha.3',
      '0.4.0-alpha.2+local',
      '0.4.0',
      '0.4.0-alpha.2 ',
      ['0.4.0-alpha.2'],
    ]) {
      const env = envFor('web', all, version)
      for (const choose of Object.values(operatorSelectors('web', env))) {
        expect(
          choose(
            () => 0,
            () => 1,
          ),
        ).toBe(0)
      }
    }
    const full = envFor('web', all)
    for (const profile of ['tui', 'headless', '', '__proto__', 'constructor', undefined, null]) {
      for (const choose of Object.values(operatorSelectors(profile, full))) {
        expect(
          choose(
            () => 'legacy',
            () => 'candidate',
          ),
        ).toBe('legacy')
      }
    }
    const guidanceOnly = envFor('web', ['2.1', '2.2', '2.3', '2.8', '2.9'])
    for (const choose of Object.values(operatorSelectors('web', guidanceOnly))) {
      expect(
        choose(
          () => 0,
          () => 1,
        ),
      ).toBe(0)
    }
    for (const choose of Object.values(modelingSelectors('web', full))) {
      expect(
        choose(
          () => 0,
          () => 1,
        ),
      ).toBe(0)
    }
  })

  it('does not retry a failing operator candidate through its legacy callback', () => {
    const legacy = vi.fn()
    const selectors = operatorSelectors('web', envFor('web', ['4.1', '4.2']))
    expect(() =>
      selectors.operators(legacy, () => {
        throw new Error('already started')
      }),
    ).toThrow('already started')
    expect(legacy).not.toHaveBeenCalled()
  })
})

describe('workflow selectors', () => {
  const alpha2 = '0.4.0-alpha.2'
  const alpha1 = '0.4.0-alpha.1'
  const keys = [
    'effectActions',
    'evaluationEvidence',
    'externalFence',
    'graphActions',
    'joinActions',
    'kernelActions',
    'meshActions',
    'primitiveActions',
    'pureActions',
    'recipeActions',
    'sculptActions',
    'taskPanel',
    'taskProjection',
    'taskTransport',
    'viewEvidence',
  ]
  const full = [
    '4.1',
    '4.2',
    '3.6',
    '3.7',
    '3.8',
    '3.9',
    '3.10',
    '4.9',
    '4.10',
    '5.10',
    '6.7',
    '6.9',
    '8.2',
    '8.3',
    '8.4',
    '8.5',
    '8.6',
    '8.7',
    '8.8',
  ]
  const routes = [() => 'legacy', () => 'candidate'] as const
  const envFor = (
    target: 'web' | 'desktop',
    enable: readonly string[],
    version: unknown = alpha2,
  ) => ({
    [key]: JSON.stringify({ [target]: { version, enable } }),
  })
  const outcomes = (profile: string | null | undefined, env: NodeJS.ProcessEnv) => [
    workflowSelectors(profile, env).taskProjection(...routes),
    workflowSelectors(profile, env).taskTransport(...routes),
    workflowSelectors(profile, env).taskPanel(...routes),
    workflowSelectors(profile, env).externalFence(...routes),
    workflowSelectors(profile, env).kernelActions(...routes),
    workflowSelectors(profile, env).viewEvidence(...routes),
  ]
  const allLegacy = ['legacy', 'legacy', 'legacy', 'legacy', 'legacy', 'legacy']

  it('returns a frozen workflow selector surface that defaults to legacy on both targets', () => {
    for (const target of ['web', 'desktop'] as const) {
      const selectors: WorkflowSelectors = workflowSelectors(target, {})
      expect(Object.isFrozen(selectors)).toBe(true)
      expect(Object.keys(selectors).sort()).toEqual(keys)
      for (const choose of Object.values(selectors)) {
        expect(choose.length).toBe(2)
        const candidate = vi.fn(() => 'candidate')
        expect(choose(() => 'legacy', candidate)).toBe('legacy')
        expect(candidate).not.toHaveBeenCalled()
      }
    }
  })

  it.each(['web', 'desktop'] as const)(
    'enables workflow selectors cumulatively on %s only when every prerequisite is opted in',
    (target) => {
      const other = target === 'web' ? 'desktop' : 'web'
      const base = ['4.1', '4.2', '3.6', '3.7']
      expect(outcomes(target, envFor(target, base))).toEqual(allLegacy)
      expect(outcomes(target, envFor(target, [...base, '3.8']))).toEqual([
        'candidate',
        'legacy',
        'legacy',
        'legacy',
        'legacy',
        'legacy',
      ])
      expect(outcomes(target, envFor(target, [...base, '3.8', '3.9']))).toEqual([
        'candidate',
        'candidate',
        'legacy',
        'legacy',
        'legacy',
        'legacy',
      ])
      const panel = envFor(target, [...base, '3.8', '3.9', '3.10'])
      expect(outcomes(target, panel)).toEqual([
        'candidate',
        'candidate',
        'candidate',
        'legacy',
        'legacy',
        'legacy',
      ])
      expect(outcomes(other, panel)).toEqual(allLegacy)
      expect(outcomes(target, envFor(target, ['4.1', '4.2']))).toEqual(allLegacy)
      expect(outcomes(target, envFor(target, ['4.1', '4.2', '4.9']))).toEqual([
        'legacy',
        'legacy',
        'legacy',
        'candidate',
        'legacy',
        'legacy',
      ])
      expect(outcomes(target, envFor(target, ['4.1', '4.2', '4.9', '4.10']))).toEqual([
        'legacy',
        'legacy',
        'legacy',
        'candidate',
        'candidate',
        'legacy',
      ])
      expect(outcomes(target, envFor(target, ['4.1', '4.2', '4.10']))).toEqual(allLegacy)
      expect(outcomes(target, envFor(target, ['4.1', '4.2', '6.7']))).toEqual([
        'legacy',
        'legacy',
        'legacy',
        'legacy',
        'legacy',
        'candidate',
      ])
      expect(outcomes(other, envFor(target, ['4.1', '4.2', '4.9', '4.10', '6.7']))).toEqual(
        allLegacy,
      )
    },
  )

  it.each(['web', 'desktop'] as const)(
    'keeps primitive creation independent from 5.10, 6.9 and 4.10 on %s',
    (target) => {
      const other = target === 'web' ? 'desktop' : 'web'
      const kernel = ['4.1', '4.2', '4.9', '4.10']
      const primitive = envFor(target, [...kernel, '8.3'])
      const pick = (profile: string, env: NodeJS.ProcessEnv) => {
        const s = workflowSelectors(profile, env)
        return {
          primitive: s.primitiveActions(...routes),
          graph: s.graphActions(...routes),
          evaluation: s.evaluationEvidence(...routes),
          kernel: s.kernelActions(...routes),
        }
      }
      expect(pick(target, primitive)).toEqual({
        primitive: 'candidate',
        graph: 'legacy',
        evaluation: 'legacy',
        kernel: 'candidate',
      })
      expect(pick(other, primitive)).toEqual({
        primitive: 'legacy',
        graph: 'legacy',
        evaluation: 'legacy',
        kernel: 'legacy',
      })
      expect(pick(target, envFor(target, kernel)).primitive).toBe('legacy')
      expect(pick(target, envFor(target, [...kernel, '5.10']))).toEqual({
        primitive: 'legacy',
        graph: 'candidate',
        evaluation: 'legacy',
        kernel: 'candidate',
      })
      expect(pick(target, envFor(target, [...kernel, '3.6', '3.7', '6.9']))).toEqual({
        primitive: 'legacy',
        graph: 'legacy',
        evaluation: 'candidate',
        kernel: 'candidate',
      })
      expect(pick(target, envFor(target, [...kernel, '3.6', '3.7', '8.3', '5.10', '6.9']))).toEqual(
        {
          primitive: 'candidate',
          graph: 'candidate',
          evaluation: 'candidate',
          kernel: 'candidate',
        },
      )
      for (const omitted of ['4.1', '4.2', '4.9', '4.10', '8.3']) {
        const partial = envFor(
          target,
          [...kernel, '8.3'].filter((id) => id !== omitted),
        )
        expect(pick(target, partial).primitive, omitted).toBe('legacy')
      }
      expect(pick(target, envFor(target, [...kernel, '8.3'], alpha1)).primitive).toBe('legacy')
      expect(pick(target, envFor(target, [...kernel, '8.3', '3.1'])).primitive).toBe('legacy')
      for (const version of [
        '0.4.0-alpha.20',
        '0.4.0-alpha.3',
        '0.4.0-alpha.2+local',
        '0.4.0',
        '0.4.0-alpha.2 ',
      ]) {
        expect(pick(target, envFor(target, [...kernel, '8.3'], version)).primitive, version).toBe(
          'legacy',
        )
      }
      const env: NodeJS.ProcessEnv = {}
      const select = workflowSelectors(target, env).primitiveActions
      expect(select(...routes)).toBe('legacy')
      env[key] = JSON.stringify({ [target]: { version: alpha2, enable: [...kernel, '8.3'] } })
      expect(select(...routes)).toBe('candidate')
      delete env[key]
      expect(select(...routes)).toBe('legacy')
    },
  )

  it.each(['web', 'desktop'] as const)(
    'keeps each migrated scene slice independent on %s',
    (target) => {
      const other = target === 'web' ? 'desktop' : 'web'
      const kernel = ['4.1', '4.2', '4.9', '4.10']
      const slices = [
        ['effectActions', '8.2'],
        ['joinActions', '8.4'],
        ['meshActions', '8.5'],
        ['sculptActions', '8.6'],
      ] as const
      const allSlices = slices.map(([, slice]) => slice)
      const pick = (profile: string, env: NodeJS.ProcessEnv) => {
        const s = workflowSelectors(profile, env)
        return [
          s.effectActions(...routes),
          s.joinActions(...routes),
          s.meshActions(...routes),
          s.sculptActions(...routes),
          s.primitiveActions(...routes),
        ]
      }
      for (const [index, [name, slice]] of slices.entries()) {
        const env = envFor(target, [...kernel, slice])
        expect(pick(target, env)[index], name).toBe('candidate')
        for (const [otherIndex, [otherName]] of slices.entries()) {
          if (otherIndex !== index)
            expect(pick(target, env)[otherIndex], name + '/' + otherName).toBe('legacy')
        }
        expect(pick(target, env)[4], name + '/primitive').toBe('legacy')
        expect(pick(other, env)[index], name + '/other').toBe('legacy')
        expect(pick(target, envFor(target, kernel))[index], name + '/kernel').toBe('legacy')
        for (const omitted of [...kernel, slice]) {
          const partial = envFor(
            target,
            [...kernel, slice].filter((id) => id !== omitted),
          )
          expect(pick(target, partial)[index], name + '/' + omitted).toBe('legacy')
        }
        for (const extra of allSlices.filter((entry) => entry !== slice)) {
          expect(pick(target, envFor(target, [...kernel, extra]))[index], name + '/' + extra).toBe(
            'legacy',
          )
        }
        expect(
          pick(target, envFor(target, [...kernel, slice], alpha1))[index],
          name + '/alpha1',
        ).toBe('legacy')
        for (const version of [
          '0.4.0-alpha.20',
          '0.4.0-alpha.3',
          '0.4.0-alpha.2+local',
          '0.4.0',
          '0.4.0-alpha.2 ',
        ]) {
          expect(
            pick(target, envFor(target, [...kernel, slice], version))[index],
            name + '/' + version,
          ).toBe('legacy')
        }
        expect(
          pick(target, envFor(target, [...kernel, slice, '3.1']))[index],
          name + '/internal',
        ).toBe('legacy')
      }
      for (const extra of [['5.10'], ['3.6', '3.7', '6.9']]) {
        expect(pick(target, envFor(target, [...kernel, ...extra]))).toEqual([
          'legacy',
          'legacy',
          'legacy',
          'legacy',
          'legacy',
        ])
      }
    },
  )

  it.each(['web', 'desktop'] as const)(
    'gates pureActions only on 8.7 plus 4.1 and 4.2 on %s',
    (target) => {
      const other = target === 'web' ? 'desktop' : 'web'
      const required = ['4.1', '4.2', '8.7']
      const select = (profile: string, env: NodeJS.ProcessEnv) =>
        workflowSelectors(profile, env).pureActions(...routes)
      expect(select(target, envFor(target, required))).toBe('candidate')
      expect(select(other, envFor(target, required))).toBe('legacy')
      for (const omitted of required) {
        expect(
          select(
            target,
            envFor(
              target,
              required.filter((id) => id !== omitted),
            ),
          ),
          omitted,
        ).toBe('legacy')
      }
      for (const extra of [
        ['4.9'],
        ['4.10'],
        ['4.9', '4.10'],
        ['3.6', '3.7'],
        ['5.10'],
        ['6.7'],
        ['8.3'],
      ]) {
        expect(select(target, envFor(target, [...required, ...extra])), extra.join(',')).toBe(
          'candidate',
        )
      }
      for (const only of [
        ['4.1', '4.2', '4.9', '4.10'],
        ['8.7'],
        ['4.1', '8.7'],
        ['4.2', '8.7'],
        ['4.1', '4.2'],
      ]) {
        expect(select(target, envFor(target, only)), only.join(',')).toBe('legacy')
      }
      for (const version of [
        alpha1,
        '0.4.0-alpha.20',
        '0.4.0-alpha.3',
        '0.4.0-alpha.2+local',
        '0.4.0',
        '0.4.0-alpha.2 ',
      ]) {
        expect(select(target, envFor(target, required, version)), version).toBe('legacy')
      }
      expect(select(target, envFor(target, [...required, '3.1']))).toBe('legacy')
      expect(select(target, envFor(target, [...required, '3.14']))).toBe('legacy')
      const env: NodeJS.ProcessEnv = {}
      const dynamic = workflowSelectors(target, env).pureActions
      expect(dynamic(...routes)).toBe('legacy')
      env[key] = JSON.stringify({ [target]: { version: alpha2, enable: required } })
      expect(dynamic(...routes)).toBe('candidate')
      env[key] = JSON.stringify({ [target]: { version: alpha2, enable: ['4.1', '4.2'] } })
      expect(dynamic(...routes)).toBe('legacy')
      delete env[key]
      expect(dynamic(...routes)).toBe('legacy')
    },
  )

  it('does not retry a failing pureActions candidate through its legacy callback', () => {
    const legacy = vi.fn()
    const selectors = workflowSelectors('web', envFor('web', ['4.1', '4.2', '8.7']))
    expect(() =>
      selectors.pureActions(legacy, () => {
        throw new Error('already started')
      }),
    ).toThrow('already started')
    expect(legacy).not.toHaveBeenCalled()
  })

  it('closes only selectors whose own prerequisites are missing', () => {
    const base = ['4.1', '4.2', '3.6', '3.7']
    const cases: Array<[string[], boolean, boolean, boolean, boolean, boolean, boolean]> = [
      [['4.1', '4.2', '3.6', '3.8'], false, false, false, false, false, false],
      [['4.1', '4.2', '3.6', '3.7', '3.9'], false, false, false, false, false, false],
      [['4.1', '4.2', '3.6', '3.7', '3.8', '3.10'], true, false, false, false, false, false],
      [['4.1', '4.2', '3.6', '3.7', '3.8', '3.9'], true, true, false, false, false, false],
      [[...base, '3.8', '3.9', '3.10'], true, true, true, false, false, false],
      [['4.1', '4.9'], false, false, false, false, false, false],
      [['4.2', '4.9'], false, false, false, false, false, false],
      [['4.1', '4.2', '4.9'], false, false, false, true, false, false],
      [['4.1', '4.2', '4.10'], false, false, false, false, false, false],
      [['4.1', '4.2', '4.9', '4.10'], false, false, false, true, true, false],
      [['4.1', '4.2', '6.7'], false, false, false, false, false, true],
      [['4.1', '6.7'], false, false, false, false, false, false],
    ]
    for (const [
      enable,
      taskProjection,
      taskTransport,
      taskPanel,
      externalFence,
      kernelActions,
      viewEvidence,
    ] of cases) {
      const selectors = workflowSelectors('web', envFor('web', enable))
      expect([
        selectors.taskProjection(...routes),
        selectors.taskTransport(...routes),
        selectors.taskPanel(...routes),
        selectors.externalFence(...routes),
        selectors.kernelActions(...routes),
        selectors.viewEvidence(...routes),
      ]).toEqual([
        taskProjection ? 'candidate' : 'legacy',
        taskTransport ? 'candidate' : 'legacy',
        taskPanel ? 'candidate' : 'legacy',
        externalFence ? 'candidate' : 'legacy',
        kernelActions ? 'candidate' : 'legacy',
        viewEvidence ? 'candidate' : 'legacy',
      ])
    }
  })

  it('re-reads the environment on every call and skips the candidate while disabled', () => {
    const env: NodeJS.ProcessEnv = {}
    const selectors = workflowSelectors('web', env)
    const legacy = vi.fn(() => 'legacy')
    const candidate = vi.fn(() => 'candidate')
    expect(selectors.taskProjection(legacy, candidate)).toBe('legacy')
    expect(candidate).not.toHaveBeenCalled()
    env[key] = JSON.stringify({
      web: { version: alpha2, enable: ['4.1', '4.2', '3.6', '3.7', '3.8'] },
    })
    expect(selectors.taskProjection(legacy, candidate)).toBe('candidate')
    env[key] = JSON.stringify({ web: { version: alpha2, enable: ['4.1', '4.2', '3.6', '3.7'] } })
    expect(selectors.taskProjection(legacy, candidate)).toBe('legacy')
    delete env[key]
    expect(selectors.taskProjection(legacy, candidate)).toBe('legacy')
    expect(candidate).toHaveBeenCalledTimes(1)
    expect(legacy).toHaveBeenCalledTimes(3)
  })

  it('evaluates all prerequisites from one environment value per call', () => {
    let reads = 0
    const value = JSON.stringify({ web: { version: alpha2, enable: full } })
    const env = {
      get DSH_BLENDER_MODELING_ROLLOUT() {
        reads += 1
        return value
      },
    } as NodeJS.ProcessEnv
    const selectors = workflowSelectors('web', env)
    expect(selectors.taskPanel(...routes)).toBe('candidate')
    expect(reads).toBe(1)
    for (const choose of Object.values(selectors)) {
      expect(choose(...routes)).toBe('candidate')
    }
    expect(reads).toBe(1 + keys.length)
  })

  it.each([
    ['{', 'invalid_plan'],
    ['null', 'invalid_plan'],
    [JSON.stringify({ web: { version: alpha2, enable: '4.1' } }), 'invalid_plan'],
    [JSON.stringify({ web: { version: alpha2, enable: [true] } }), 'invalid_plan'],
    [
      JSON.stringify({ web: { version: alpha2, enable: ['4.1', '4.2', '3.8', '3.8'] } }),
      'invalid_plan',
    ],
    [
      JSON.stringify({
        web: { version: alpha2, enable: ['4.1', '4.2', '3.6', '3.7', '3.8', '3.1'] },
      }),
      'unsupported_version',
    ],
    [
      JSON.stringify({ web: { version: alpha2, enable: ['4.1', '4.2', '3.6', '3.7', 'bad'] } }),
      'unknown_slice',
    ],
    [JSON.stringify({ web: { version: 'next', enable: ['4.1', '4.2'] } }), 'unsupported_version'],
    [
      JSON.stringify({ web: { version: alpha2, enable: ['4.1', '4.2'], extra: true } }),
      'invalid_plan',
    ],
  ])('workflow selectors fail closed for invalid scope %s', (value, code) => {
    const env = { [key]: value }
    expect(new ModelingRollout(env).inspect('web', '4.1')).toMatchObject({ ok: false, code })
    for (const choose of Object.values(workflowSelectors('web', env))) {
      expect(
        choose(
          () => 0,
          () => 1,
        ),
      ).toBe(0)
    }
  })

  it('keeps internal slices rejected at alpha.2 and closes every workflow selector', () => {
    for (const internal of ['3.1', '3.2', '3.3', '3.4', '3.5', '3.11', '3.12', '3.13', '3.14']) {
      const env = envFor('web', [...full, internal])
      expect(new ModelingRollout(env).inspect('web', internal)).toMatchObject({ ok: false })
      for (const choose of Object.values(workflowSelectors('web', env))) {
        expect(
          choose(
            () => 0,
            () => 1,
          ),
        ).toBe(0)
      }
    }
  })

  it('fails closed for near-miss alpha.2 versions and unknown profiles', () => {
    for (const version of [
      '0.4.0-alpha.20',
      '0.4.0-alpha.3',
      '0.4.0-alpha.2+local',
      '0.4.0',
      '0.4.0-alpha.2 ',
      ['0.4.0-alpha.2'],
    ]) {
      const env = envFor('web', full, version)
      for (const choose of Object.values(workflowSelectors('web', env))) {
        expect(
          choose(
            () => 0,
            () => 1,
          ),
        ).toBe(0)
      }
    }
    const enabled = envFor('web', full)
    for (const profile of ['tui', 'headless', '', '__proto__', 'constructor', undefined, null]) {
      for (const choose of Object.values(workflowSelectors(profile, enabled))) {
        expect(
          choose(
            () => 'legacy',
            () => 'candidate',
          ),
        ).toBe('legacy')
      }
    }
  })

  it('keeps alpha.1 matrix semantics while workflow selectors run only at exact alpha.2', () => {
    const env = envFor('web', full, alpha1)
    const rollout = new ModelingRollout(env)
    for (const id of [
      '3.8',
      '3.9',
      '3.10',
      '4.9',
      '4.10',
      '6.7',
      '8.2',
      '8.3',
      '8.4',
      '8.5',
      '8.6',
      '8.7',
    ]) {
      expect(rollout.inspect('web', id)).toEqual({
        ok: true,
        enabled: true,
        target: 'web',
        version: alpha1,
      })
    }
    for (const choose of Object.values(workflowSelectors('web', env))) {
      expect(
        choose(
          () => 'legacy',
          () => 'candidate',
        ),
      ).toBe('legacy')
    }
    for (const choose of Object.values(operatorSelectors('web', env))) {
      expect(
        choose(
          () => 'legacy',
          () => 'candidate',
        ),
      ).toBe('candidate')
    }
    for (const choose of Object.values(workflowSelectors('web', envFor('web', full)))) {
      expect(
        choose(
          () => 'legacy',
          () => 'candidate',
        ),
      ).toBe('candidate')
    }
  })

  it('does not retry a failing workflow candidate through its legacy callback', () => {
    const legacy = vi.fn()
    const selectors = workflowSelectors('web', envFor('web', ['4.1', '4.2', '3.6', '3.7', '3.8']))
    expect(() =>
      selectors.taskProjection(legacy, () => {
        throw new Error('already started')
      }),
    ).toThrow('already started')
    expect(legacy).not.toHaveBeenCalled()
  })
})
