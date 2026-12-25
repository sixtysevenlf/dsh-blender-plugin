import { createHash } from 'node:crypto'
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

// DSH Web 0.4.0-alpha.1 on Windows, isolated package, 2026-12-26. No model request.
// First assembled tool step, DeepSeek-V4-Flash tokenizer 60d8d70770c6776ff598c94bb586a859a38244f1.
// Count prefix/suffix with deepseek-v4-flash, native guidance, SDK preamble + 11 active
// preset tools (no web provider), and compact run_code schema. Exclude six global bindings.
// Pin the measured definition, not a Desktop, live provider or future host guarantee.
it.each([
  {
    soft: false,
    persona: 272,
    digest: 'eb35a740483a76204512e28672c1eb769203689aa1bfcdaa4d7b83b3bfda3672',
  },
  {
    soft: true,
    persona: 349,
    digest: '2f2eef233b487cb49792cf960ba6e181d5f10efb327a07794538e193ae0e0c6c',
  },
])(
  'requires remeasurement on Windows preset definition drift (soft=$soft)',
  ({ soft, persona, digest }) => {
    const enable = ['2.1', '2.2', '2.3', '2.8', ...(soft ? ['2.9'] : [])]
    const policy = modelingSelectors('web', {
      DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({ web: { version: '0.4.0-alpha.1', enable } }),
    })
    const row = modelingPreset(policy, 'win32')
    expect(createHash('sha256').update(JSON.stringify(row)).digest('hex')).toBe(digest)
    const measured = { persona, guidance: 293, sdk: 2887, schema: 919 }
    const total = Object.values(measured).reduce((sum, value) => sum + value, 0)
    expect(measured.persona).toBeLessThanOrEqual(16_000)
    expect(total).toBeLessThanOrEqual(20_000)
    console.log('[modeling] Web 0.4.0-alpha.1', {
      ...measured,
      total,
      withinTarget: total <= 16_000,
    })
  },
)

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
    const ascii = Array.from(text).filter((char) => char.charCodeAt(0) < 128).length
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
