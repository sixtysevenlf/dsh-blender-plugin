import { describe, expect, it } from 'vitest'
import { checkRelease, readReleaseInputs } from '../../../../scripts/checks/release-consistency.mjs'

function currentInputs() {
  return { ...readReleaseInputs(undefined), version: '3.1.0-alpha.2' }
}

describe('release version consistency', () => {
  it('accepts the current active sources and historical CHANGELOG/MIGRATIONS', () => {
    const inputs = currentInputs()
    const result = checkRelease({
      ...inputs,
      docs: {
        ...inputs.docs,
        'CHANGELOG.md': '## v3.1.0-alpha.1 (historical)\n',
        'MIGRATIONS.md': 'upgrade from 3.1.0-alpha.1 (historical)\n',
      },
    })
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
  })

  it('fails when the release workflow default drifts to alpha.1', () => {
    const inputs = currentInputs()
    const workflow = String(inputs.workflow).replace(
      /default:\s*'3\.1\.0-alpha\.2'/,
      "default: '3.1.0-alpha.1'",
    )
    expect(workflow).toContain("default: '3.1.0-alpha.1'")
    const result = checkRelease({ ...inputs, workflow })
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toContain('.github/workflows/release.yml')
  })

  it('fails when any active source drifts and names that source', () => {
    const inputs = currentInputs()
    const cases: Array<[string, Record<string, unknown>]> = [
      ['package.json', { packageJson: { ...inputs.packageJson, version: '3.1.0-alpha.1' } }],
      ['src/constants.ts', { constants: "export const PLUGIN_VERSION = '3.1.0-alpha.1'" }],
      [
        'scripts/checks/workflow-coverage.mjs',
        {
          workflowCoverage: String(inputs.workflowCoverage).replace(
            "default: '3.1.0-alpha.2'",
            "default: '3.1.0-alpha.1'",
          ),
        },
      ],
      [
        'tests/BEHAVIOR_MATRIX.json',
        { behaviorMatrix: { ...inputs.behaviorMatrix, pluginVersion: '3.1.0-alpha.1' } },
      ],
      [
        'tests/fixtures/route-matrix.rows.json',
        {
          routeMatrix: {
            ...inputs.routeMatrix,
            routes: [{ evidence: 'plugin.version=3.1.0-alpha.1' }],
          },
        },
      ],
      ['README.md', { docs: { ...inputs.docs, 'README.md': 'dsh-blender-plugin@3.1.0-alpha.1' } }],
    ]
    for (const [source, override] of cases) {
      const result = checkRelease({ ...inputs, ...override })
      expect(result.ok, source).toBe(false)
      expect(result.errors.join('\n'), source).toContain(source)
    }
  })
})
