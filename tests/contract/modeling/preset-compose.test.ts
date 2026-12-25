import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { pkgPath } from '../../helpers/pkg'
import { modelingSelectors } from '../../../src/modeling/rollout.js'
import { modelingPreset } from '../../../src/modeling/guidance/preset.js'

const manifest = JSON.parse(readFileSync(pkgPath('package.json'), 'utf8'))
const required = [
  'blender_session',
  'blender_op',
  'blender_see',
  'blender_py',
  'blender_inspect',
  'blender_run',
]

it('ships a Cordis bundle, runtime declaration and the Skill as one package', () => {
  expect(manifest.dsh.bundle.patch).toBe('./cordis.patch.yml')
  expect(manifest.files).toContain('cordis.patch.yml')
  expect(manifest.files).toContain('lib/**/*.js')
  expect(manifest.files).toContain('skills/**')
  expect(manifest.exports['./modeling-preset'].default).toBe('./lib/modeling/guidance/preset.js')
})

it.each(['web', 'desktop'])(
  'composes the public modeling declaration on %s 0.4.0-alpha.1',
  (target) => {
    const policy = modelingSelectors(target, {
      DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({
        [target]: { version: '0.4.0-alpha.1', enable: ['2.1'] },
      }),
    })
    const preset = modelingPreset(policy)
    expect(preset.name).toContain('建模')
    expect(preset.order).toBeGreaterThan(40)
    const persona = preset.plugins.find((p) => p.id === 'persona')?.config as {
      prefix: string
      suffix: string
    }
    const text = persona.prefix + '\n' + persona.suffix
    expect(text).toContain('blender-modeling')
    for (const id of [...required, 'run_code', 'skill']) expect(text).toContain(id)
    expect(text).not.toMatch(/GeometryNode[A-Z]|ShaderNode[A-Z]|\|\s*op\s*\||## 附录/)
    const ascii = text.replace(/[^\x00-\x7f]/gu, '').length
    const guard = Array.from(text).length - ascii + Math.ceil(ascii / 3)
    console.log(`[modeling] ${target} persona offline estimate ${guard}`)
    expect(guard).toBeLessThanOrEqual(16000)
    expect(preset.plugins.map((p) => p.name)).toEqual(
      expect.arrayContaining([
        '@deepseek-ai/dsh-tool-registry-ptc',
        '@deepseek-ai/dsh-tool-fs',
        '@deepseek-ai/dsh-tool-skill',
        '@deepseek-ai/dsh-tool-fs-search',
        '@deepseek-ai/dsh-tool-web',
      ]),
    )
    expect(preset.plugins.filter((p) => p.id === 'tool-registry-ptc')).toHaveLength(1)
  },
)
