import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { modelingMatrix, ModelingRollout } from '../../../src/modeling/rollout.js'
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
    const [safe] = await lint.lintText('modelingSelectors(profile).preset(legacy, next)', {
      filePath: 'src/plugin.ts',
    })
    expect(safe.messages.filter((m) => m.ruleId === 'no-restricted-syntax')).toEqual([])
  })
})

it.each([
  'process.env[`DSH_BLENDER_MODELING_ROLLOUT`]',
  'if (modelingSelectors(profile).preset(() => false, () => true)) register()',
  'const enabled = modelingSelectors(profile).router(() => true, () => false)',
  'const active = policy.preload(() => false, () => true)',
  'policy.catalog(legacy, next) ? chooseNew() : stayOld()',
])('rejects policy branching at the Host boundary: %s', async (source) => {
  const lint = new ESLint({ cwd: pkgPath() })
  const [report] = await lint.lintText(source, { filePath: 'src/plugin.ts' })
  expect(report.messages.map((m) => m.ruleId)).toContain('no-restricted-syntax')
})

it('publishes per-target exact candidate versions only for implemented guidance slices', () => {
  for (const row of modelingMatrix.slices) {
    for (const target of ['web', 'desktop'] as const) {
      const versions = row.versions[target]
      expect(versions).toEqual(
        row.id.startsWith('2.') ? ['0.4.0-alpha.1', '0.4.0-alpha.2'] : ['0.4.0-alpha.1'],
      )
      expect(Object.isFrozen(versions)).toBe(true)
      expect(Object.isFrozen(row.versions)).toBe(true)
    }
  }
})
