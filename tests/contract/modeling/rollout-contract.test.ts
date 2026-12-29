import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import {
  modelingMatrix,
  ModelingRollout,
  operatorSelectors,
  workflowSelectors,
} from '../../../src/modeling/rollout.js'
import type { OperatorSelectors, WorkflowSelectors } from '../../../src/modeling/rollout.js'
import { pkgPath } from '../../helpers/pkg'

const expected = [
  '2.1',
  '2.2',
  '2.3',
  '2.8',
  '2.9',
  '3.1',
  '3.2',
  '3.3',
  '3.4',
  '3.5',
  '3.6',
  '3.7',
  '3.8',
  '3.9',
  '3.10',
  '3.14',
  '4.1',
  '4.2',
  '4.3',
  '4.4',
  '4.5',
  '4.6',
  '4.7',
  '4.8',
  '4.9',
  '4.10',
  '5.1',
  '5.2',
  '5.3',
  '5.4',
  '5.5',
  '5.6',
  '5.7',
  '5.8',
  '5.9',
  '5.10',
  '6.1',
  '6.2',
  '6.3',
  '6.4',
  '6.5',
  '6.6',
  '6.7',
  '6.8',
  '6.9',
  '6.10',
  '7.1',
  '7.2',
  '7.4',
  '7.5',
  '7.6',
  '7.7',
  '8.2',
  '8.3',
  '8.4',
  '8.5',
  '8.6',
  '8.7',
  '8.8',
  '8.9',
  '8.10',
  '9.7',
  '9.8',
]

it('predeclares both versioned targets and tests each binding in isolation, without product activation', () => {
  expect(modelingMatrix.version).toBe(1)
  expect(modelingMatrix.slices.map((row) => row.id)).toEqual(expected)
  expect(Object.isFrozen(modelingMatrix.slices)).toBe(true)
  for (const row of modelingMatrix.slices) {
    expect(Object.isFrozen(row)).toBe(true)
    expect(row.legacy.trim()).not.toBe('')
    expect(row.capability.trim()).not.toBe('')
    expect(row.capability).not.toEqual(row.legacy)
    expect(row.defaultEnabled).toBe(false)
    for (const target of ['web', 'desktop'] as const) {
      const version = row.targets[target]
      expect(version).toBe('0.4.0-alpha.1')
      const env: NodeJS.ProcessEnv = {}
      const p = new ModelingRollout(env)
      expect(p.inspect(target, row.id)).toMatchObject({ ok: true, enabled: false, target, version })
      const choose = p.bind(
        target,
        row.id,
        () => 'published',
        () => 'opt-in',
      )
      expect(choose()).toBe('published')
      env.DSH_BLENDER_MODELING_ROLLOUT = JSON.stringify({ [target]: { version, enable: [row.id] } })
      expect(choose()).toBe('opt-in')
      expect(p.inspect(target === 'web' ? 'desktop' : 'web', row.id)).toMatchObject({
        enabled: false,
      })
      delete env.DSH_BLENDER_MODELING_ROLLOUT
      expect(choose()).toBe('published')
    }
  }
})

describe('rollout ownership enforced by the real host lint policy', () => {
  const lint = new ESLint({ cwd: pkgPath() })
  it('registers the modeling boundary and disallows reading or constructing policy elsewhere', async () => {
    const cfg = await lint.calculateConfigForFile('src/modeling/rollout.ts')
    expect(cfg?.settings?.['boundaries/elements']).toContainEqual({
      type: 'modeling',
      pattern: 'src/modeling',
    })
    const samples = [
      ['src/plugin.ts', 'process.env.DSH_BLENDER_MODELING_ROLLOUT'],
      ['src/host/skill.ts', "process.env['DSH_BLENDER_MODELING_ROLLOUT']"],
      ['src/surfaces/web/probe.ts', 'const { DSH_BLENDER_MODELING_ROLLOUT } = process.env'],
      ['src/tools/op/probe.ts', 'new ModelingRollout().inspect("web", "2.1")'],
      ['src/modeling/guidance/probe.ts', "import { modelingMatrix as local } from '../rollout.js'"],
      ['src/host/probe.ts', "import * as gate from '../modeling/rollout.js'"],
    ]
    for (const [filePath, source] of samples) {
      const [report] = await lint.lintText(source, { filePath })
      expect(
        report.messages.map((m) => m.ruleId),
        filePath,
      ).toContain('no-restricted-syntax')
    }
    const [safe] = await lint.lintText(
      [
        'modelingSelectors(profile).preset(legacy, next)',
        'operatorSelectors(profile).operators(legacy, next)',
        'operatorSelectors(profile).taskActions(legacy, next)',
        'operatorSelectors(profile).taskInvocation(legacy, next)',
        'workflowSelectors(profile).taskProjection(legacy, next)',
        'workflowSelectors(profile).taskTransport(legacy, next)',
        'workflowSelectors(profile).taskPanel(legacy, next)',
        'workflowSelectors(profile).externalFence(legacy, next)',
        'workflowSelectors(profile).kernelActions(legacy, next)',
        'workflowSelectors(profile).primitiveActions(legacy, next)',
        'workflowSelectors(profile).effectActions(legacy, next)',
        'workflowSelectors(profile).joinActions(legacy, next)',
        'workflowSelectors(profile).meshActions(legacy, next)',
        'workflowSelectors(profile).sculptActions(legacy, next)',
        'workflowSelectors(profile).pureActions(legacy, next)',
        'workflowSelectors(profile).recipeActions(legacy, next)',
        'workflowSelectors(profile).viewEvidence(legacy, next)',
      ].join('\n'),
      { filePath: 'src/plugin.ts' },
    )
    expect(safe.messages.filter((m) => m.ruleId === 'no-restricted-syntax')).toEqual([])
  })

  it('keeps tools isolated from modeling when importing the new selectors', async () => {
    const [report] = await lint.lintText(
      `import { operatorSelectors } from '../../modeling/rollout.js'
void operatorSelectors`,
      { filePath: 'src/tools/op/probe.ts' },
    )
    expect(report.messages.map((m) => m.ruleId)).toContain('boundaries/dependencies')
  })

  it('keeps tools isolated from modeling when importing workflowSelectors', async () => {
    const [report] = await lint.lintText(
      `import { workflowSelectors } from '../../modeling/rollout.js'
void workflowSelectors`,
      { filePath: 'src/tools/op/probe.ts' },
    )
    expect(report.messages.map((m) => m.ruleId)).toContain('boundaries/dependencies')
  })
})

it.each([
  'process.env[`DSH_BLENDER_MODELING_ROLLOUT`]',
  'if (modelingSelectors(profile).preset(() => false, () => true)) register()',
  'const enabled = modelingSelectors(profile).router(() => true, () => false)',
  'const active = policy.preload(() => false, () => true)',
  'policy.catalog(legacy, next) ? chooseNew() : stayOld()',
  'if (operatorSelectors(profile).operators(() => false, () => true)) register()',
  'const enabled = operatorSelectors(profile).taskActions(() => true, () => false)',
  'const active = policy.taskInvocation(() => false, () => true)',
  'operatorSelectors(profile).operators(legacy, next) ? chooseNew() : stayOld()',
  'if (operatorSelectors(profile).taskInvocation(legacy, next)) register()',
  'while (operatorSelectors(profile).taskActions(legacy, next)) register()',
  'if (workflowSelectors(profile).taskProjection(() => false, () => true)) register()',
  'const enabled = workflowSelectors(profile).taskTransport(() => true, () => false)',
  'const active = policy.taskPanel(() => false, () => true)',
  'workflowSelectors(profile).externalFence(legacy, next) ? chooseNew() : stayOld()',
  'if (workflowSelectors(profile).kernelActions(legacy, next)) register()',
  'if (workflowSelectors(profile).primitiveActions(legacy, next)) register()',
  'const enabled = workflowSelectors(profile).primitiveActions(() => true, () => false)',
  'if (workflowSelectors(profile).effectActions(legacy, next)) register()',
  'const enabled = workflowSelectors(profile).effectActions(() => true, () => false)',
  'while (workflowSelectors(profile).joinActions(legacy, next)) register()',
  'workflowSelectors(profile).meshActions(legacy, next) ? chooseNew() : stayOld()',
  'const active = policy.sculptActions(() => false, () => true)',
  'if (workflowSelectors(profile).pureActions(() => false, () => true)) register()',
  'const enabled = workflowSelectors(profile).pureActions(() => true, () => false)',
  'while (workflowSelectors(profile).viewEvidence(legacy, next)) register()',
  'if (workflowSelectors(profile).recipeActions(legacy, next)) register()',
  'const enabled = workflowSelectors(profile).recipeActions(() => true, () => false)',
])('rejects policy branching at the Host boundary: %s', async (source) => {
  const lint = new ESLint({ cwd: pkgPath() })
  const [report] = await lint.lintText(source, { filePath: 'src/plugin.ts' })
  expect(report.messages.map((m) => m.ruleId)).toContain('no-restricted-syntax')
})

it('publishes per-target exact candidate versions only for declared slices', () => {
  const alpha2Slices = new Set([
    '2.1',
    '2.2',
    '2.3',
    '2.8',
    '2.9',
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
  ])
  for (const row of modelingMatrix.slices) {
    for (const target of ['web', 'desktop'] as const) {
      const versions = row.versions[target]
      expect(versions).toEqual(
        alpha2Slices.has(row.id) ? ['0.4.0-alpha.1', '0.4.0-alpha.2'] : ['0.4.0-alpha.1'],
      )
      expect(Object.isFrozen(versions)).toBe(true)
      expect(Object.isFrozen(row.versions)).toBe(true)
    }
  }
  expect(modelingMatrix.slices.find((row) => row.id === '3.1')?.versions).toEqual({
    web: ['0.4.0-alpha.1'],
    desktop: ['0.4.0-alpha.1'],
  })
  expect(modelingMatrix.slices.find((row) => row.id === '3.14')?.versions).toEqual({
    web: ['0.4.0-alpha.1'],
    desktop: ['0.4.0-alpha.1'],
  })
})

describe('operator selectors expose cumulative exact alpha.2 opt-ins', () => {
  const alpha2 = '0.4.0-alpha.2'
  const routes = [() => 'legacy', () => 'candidate'] as const
  const envFor = (
    target: 'web' | 'desktop',
    enable: readonly string[],
    version: unknown = alpha2,
  ) => ({
    DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({ [target]: { version, enable } }),
  })
  const outcomes = (profile: string | null | undefined, env: NodeJS.ProcessEnv) =>
    Object.values(operatorSelectors(profile, env)).map((choose) => choose(...routes))

  it('is frozen, takes two lazy callbacks and defaults off on both targets', () => {
    for (const target of ['web', 'desktop'] as const) {
      const selectors: OperatorSelectors = operatorSelectors(target, {})
      expect(Object.isFrozen(selectors)).toBe(true)
      expect(Object.keys(selectors).sort()).toEqual(['operators', 'taskActions', 'taskInvocation'])
      for (const choose of Object.values(selectors)) {
        expect(choose.length).toBe(2)
        expect(choose(...routes)).toBe('legacy')
      }
    }
  })

  it('opens each selector only when its cumulative prerequisites are enabled', () => {
    expect(outcomes('web', envFor('web', ['4.1', '4.2']))).toEqual([
      'candidate',
      'legacy',
      'legacy',
    ])
    expect(outcomes('web', envFor('web', ['4.1', '4.2', '3.6']))).toEqual([
      'candidate',
      'candidate',
      'legacy',
    ])
    const full = envFor('web', ['4.1', '4.2', '3.6', '3.7'])
    expect(outcomes('web', full)).toEqual(['candidate', 'candidate', 'candidate'])
    expect(outcomes('desktop', full)).toEqual(['legacy', 'legacy', 'legacy'])
    expect(outcomes('web', envFor('web', ['4.1', '3.6', '3.7']))).toEqual([
      'legacy',
      'legacy',
      'legacy',
    ])
  })

  it('rejects 3.1 at alpha.2 and fails closed for wrong versions or malformed plans', () => {
    const internal = envFor('web', ['4.1', '4.2', '3.6', '3.7', '3.1'])
    expect(new ModelingRollout(internal).inspect('web', '3.1')).toMatchObject({
      ok: false,
      code: 'unsupported_version',
    })
    expect(outcomes('web', internal)).toEqual(['legacy', 'legacy', 'legacy'])
    for (const version of [
      '0.4.0-alpha.20',
      '0.4.0-alpha.3',
      '0.4.0-alpha.2+local',
      '0.4.0',
      '0.4.0-alpha.2 ',
    ]) {
      expect(outcomes('web', envFor('web', ['4.1', '4.2', '3.6', '3.7'], version))).toEqual([
        'legacy',
        'legacy',
        'legacy',
      ])
    }
    expect(outcomes('web', { DSH_BLENDER_MODELING_ROLLOUT: '{' })).toEqual([
      'legacy',
      'legacy',
      'legacy',
    ])
  })
})

describe('workflow selectors expose cumulative exact alpha.2 opt-ins', () => {
  const alpha2 = '0.4.0-alpha.2'
  const alpha1 = '0.4.0-alpha.1'
  const routes = [() => 'legacy', () => 'candidate'] as const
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
    '6.7',
    '8.2',
    '8.3',
    '8.4',
    '8.5',
    '8.6',
    '8.7',
  ]
  const envFor = (
    target: 'web' | 'desktop',
    enable: readonly string[],
    version: unknown = alpha2,
  ) => ({
    DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({ [target]: { version, enable } }),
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

  it('is frozen, takes two lazy callbacks and defaults off on both targets', () => {
    for (const target of ['web', 'desktop'] as const) {
      const selectors: WorkflowSelectors = workflowSelectors(target, {})
      expect(Object.isFrozen(selectors)).toBe(true)
      expect(Object.keys(selectors).sort()).toEqual([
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
      ])
      for (const choose of Object.values(selectors)) {
        expect(choose.length).toBe(2)
        expect(choose(...routes)).toBe('legacy')
      }
    }
  })

  it('opens each selector only when its cumulative alpha.2 prerequisites are enabled', () => {
    const base = ['4.1', '4.2', '3.6', '3.7']
    expect(outcomes('web', envFor('web', base))).toEqual(allLegacy)
    expect(outcomes('web', envFor('web', [...base, '3.8']))).toEqual([
      'candidate',
      'legacy',
      'legacy',
      'legacy',
      'legacy',
      'legacy',
    ])
    expect(outcomes('web', envFor('web', [...base, '3.8', '3.9']))).toEqual([
      'candidate',
      'candidate',
      'legacy',
      'legacy',
      'legacy',
      'legacy',
    ])
    const panel = envFor('web', [...base, '3.8', '3.9', '3.10'])
    expect(outcomes('web', panel)).toEqual([
      'candidate',
      'candidate',
      'candidate',
      'legacy',
      'legacy',
      'legacy',
    ])
    expect(outcomes('desktop', panel)).toEqual(allLegacy)
    expect(outcomes('web', envFor('web', ['4.1', '4.2']))).toEqual(allLegacy)
    expect(outcomes('web', envFor('web', ['4.1', '4.2', '4.9']))).toEqual([
      'legacy',
      'legacy',
      'legacy',
      'candidate',
      'legacy',
      'legacy',
    ])
    expect(outcomes('web', envFor('web', ['4.1', '4.2', '4.9', '4.10']))).toEqual([
      'legacy',
      'legacy',
      'legacy',
      'candidate',
      'candidate',
      'legacy',
    ])
    expect(outcomes('web', envFor('web', ['4.1', '4.2', '4.10']))).toEqual(allLegacy)
    expect(outcomes('web', envFor('web', ['4.1', '4.2', '6.7']))).toEqual([
      'legacy',
      'legacy',
      'legacy',
      'legacy',
      'legacy',
      'candidate',
    ])
  })

  it.each(['web', 'desktop'] as const)(
    'gates primitive creation only on 8.3 plus kernel prerequisites at alpha.2 on %s',
    (target) => {
      const other = target === 'web' ? 'desktop' : 'web'
      const kernel = ['4.1', '4.2', '4.9', '4.10']
      const pick = (profile: string, env: NodeJS.ProcessEnv) => {
        const s = workflowSelectors(profile, env)
        return [
          s.primitiveActions(...routes),
          s.graphActions(...routes),
          s.evaluationEvidence(...routes),
        ]
      }
      expect(pick(target, envFor(target, [...kernel, '8.3']))).toEqual([
        'candidate',
        'legacy',
        'legacy',
      ])
      expect(pick(other, envFor(target, [...kernel, '8.3']))).toEqual([
        'legacy',
        'legacy',
        'legacy',
      ])
      expect(pick(target, envFor(target, kernel))).toEqual(['legacy', 'legacy', 'legacy'])
      expect(pick(target, envFor(target, [...kernel, '5.10']))).toEqual([
        'legacy',
        'candidate',
        'legacy',
      ])
      expect(pick(target, envFor(target, [...kernel, '3.6', '3.7', '6.9']))).toEqual([
        'legacy',
        'legacy',
        'candidate',
      ])
      expect(pick(target, envFor(target, [...kernel, '8.3'], alpha1))).toEqual([
        'legacy',
        'legacy',
        'legacy',
      ])
      expect(pick(target, envFor(target, [...kernel, '8.3', '3.1']))).toEqual([
        'legacy',
        'legacy',
        'legacy',
      ])
      for (const omitted of ['4.1', '4.2', '4.9', '4.10', '8.3']) {
        expect(
          pick(
            target,
            envFor(
              target,
              [...kernel, '8.3'].filter((id) => id !== omitted),
            ),
          )[0],
          omitted,
        ).toBe('legacy')
      }
    },
  )

  it.each(['web', 'desktop'] as const)(
    'gates each migrated scene slice independently on %s',
    (target) => {
      const other = target === 'web' ? 'desktop' : 'web'
      const kernel = ['4.1', '4.2', '4.9', '4.10']
      const slices = [
        ['effectActions', '8.2'],
        ['joinActions', '8.4'],
        ['meshActions', '8.5'],
        ['sculptActions', '8.6'],
      ] as const
      const pick = (profile: string, env: NodeJS.ProcessEnv) => {
        const s = workflowSelectors(profile, env)
        return [
          s.effectActions(...routes),
          s.joinActions(...routes),
          s.meshActions(...routes),
          s.sculptActions(...routes),
          s.primitiveActions(...routes),
          s.kernelActions(...routes),
        ]
      }
      for (const [index, [name, slice]] of slices.entries()) {
        const env = envFor(target, [...kernel, slice])
        const values = pick(target, env)
        expect(values[index], name).toBe('candidate')
        expect(values[4], name + '/primitive').toBe('legacy')
        expect(values[5], name + '/kernel').toBe('candidate')
        for (const [otherIndex] of slices.entries()) {
          if (otherIndex !== index) expect(values[otherIndex], name).toBe('legacy')
        }
        expect(pick(other, env)[index], name + '/other').toBe('legacy')
        for (const omitted of [...kernel, slice]) {
          expect(
            pick(
              target,
              envFor(
                target,
                [...kernel, slice].filter((id) => id !== omitted),
              ),
            )[index],
            name + '/' + omitted,
          ).toBe('legacy')
        }
        expect(
          pick(target, envFor(target, [...kernel, slice], alpha1))[index],
          name + '/alpha1',
        ).toBe('legacy')
        expect(
          pick(target, envFor(target, [...kernel, slice, '3.1']))[index],
          name + '/internal',
        ).toBe('legacy')
      }
    },
  )

  it.each(['web', 'desktop'] as const)(
    'gates recipeActions on 8.8 plus kernel, effect and primitive prerequisites on %s',
    (target) => {
      const other = target === 'web' ? 'desktop' : 'web'
      const required = ['4.1', '4.2', '4.9', '4.10', '8.2', '8.3', '8.8']
      const select = (profile: string, env: NodeJS.ProcessEnv) =>
        workflowSelectors(profile, env).recipeActions(...routes)
      expect(select(target, envFor(target, required))).toBe('candidate')
      expect(select(other, envFor(target, required))).toBe('legacy')
      expect(select(target, envFor(target, ['8.8']))).toBe('legacy')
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
      for (const only of [[], ['4.1', '4.2', '4.9', '4.10'], ['8.7'], ['8.9']]) {
        expect(select(target, envFor(target, only)), only.join(',')).toBe('legacy')
      }
      for (const version of [alpha1, '0.4.0-alpha.3', '0.4.0-alpha.2+local', '0.4.0']) {
        expect(select(target, envFor(target, required, version)), version).toBe('legacy')
      }
      expect(select(target, envFor(target, [...required, '3.1']))).toBe('legacy')
      const s = workflowSelectors(target, envFor(target, required))
      expect(s.kernelActions(...routes)).toBe('candidate')
      expect(s.effectActions(...routes)).toBe('candidate')
      expect(s.primitiveActions(...routes)).toBe('candidate')
      expect(s.recipeActions(...routes)).toBe('candidate')
    },
  )

  it.each(['web', 'desktop'] as const)(
    'gates pureActions on 8.7 plus 4.1 and 4.2 only on %s',
    (target) => {
      const other = target === 'web' ? 'desktop' : 'web'
      const required = ['4.1', '4.2', '8.7']
      const select = (profile: string, env: NodeJS.ProcessEnv) =>
        workflowSelectors(profile, env).pureActions(...routes)
      expect(select(target, envFor(target, required))).toBe('candidate')
      expect(select(target, envFor(target, [...required, '4.9', '4.10']))).toBe('candidate')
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
      for (const only of [['4.1', '4.2', '4.9', '4.10'], ['8.7'], ['4.1', '8.7'], ['4.2', '8.7']]) {
        expect(select(target, envFor(target, only)), only.join(',')).toBe('legacy')
      }
      for (const version of [alpha1, '0.4.0-alpha.3', '0.4.0-alpha.2+local', '0.4.0']) {
        expect(select(target, envFor(target, required, version)), version).toBe('legacy')
      }
      expect(select(target, envFor(target, [...required, '3.1']))).toBe('legacy')
    },
  )

  it('requires exact alpha.2, rejects internal slices and fails closed on malformed plans', () => {
    expect(outcomes('web', envFor('web', full, alpha1))).toEqual(allLegacy)
    const internal = envFor('web', [...full, '3.1'])
    expect(new ModelingRollout(internal).inspect('web', '3.1')).toMatchObject({
      ok: false,
      code: 'unsupported_version',
    })
    expect(outcomes('web', internal)).toEqual(allLegacy)
    for (const version of [
      '0.4.0-alpha.20',
      '0.4.0-alpha.3',
      '0.4.0-alpha.2+local',
      '0.4.0',
      '0.4.0-alpha.2 ',
    ]) {
      expect(outcomes('web', envFor('web', full, version))).toEqual(allLegacy)
    }
    expect(outcomes('web', { DSH_BLENDER_MODELING_ROLLOUT: '{' })).toEqual(allLegacy)
  })
})
