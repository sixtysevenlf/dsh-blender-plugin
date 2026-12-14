import { describe, expect, it } from 'vitest'
import { checkRelease, readReleaseInputs } from '../../../../scripts/checks/release-consistency.mjs'

const ACTIVE_DOCS = [
  'docs/操作教程.md',
  'docs/配置参考.md',
  'docs/DSH-更新适配.md',
  'docs/部署SOP.md',
  'docs/给第三方的安装清单.md',
  'docs/vision-custom-backend.md',
  'skills/blender-modeling/SKILL.md',
  'tests/e2e/gui/test_qc_backend.py',
]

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
  it('reads package-lock and every active doc/skill/GUI version source', () => {
    const inputs = currentInputs()
    expect(inputs.packageLock).toBeTypeOf('object')
    expect(inputs.packageLock.version).toBe('3.1.0-alpha.2')
    for (const file of ACTIVE_DOCS) expect(inputs.docs[file], file).toBeTypeOf('string')
  })

  it('fails when package-lock root version drifts', () => {
    const inputs = currentInputs()
    const result = checkRelease({
      ...inputs,
      packageLock: { ...inputs.packageLock, version: '3.1.0-alpha.1' },
    })
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toContain('package-lock.json')
  })

  it('fails when each newly covered active source drifts', () => {
    const inputs = currentInputs()
    for (const file of ACTIVE_DOCS) {
      const result = checkRelease({
        ...inputs,
        docs: { ...inputs.docs, [file]: '插件 v3.1.0-alpha.1 / dsh-blender-plugin@3.1.0-alpha.1' },
      })
      expect(result.ok, file).toBe(false)
      expect(result.errors.join('\n'), file).toContain(file)
    }
  })

  it('fails when an active doc addon reference drifts to 2.1.0', () => {
    const inputs = currentInputs()
    for (const file of Object.keys(inputs.docs)) {
      const result = checkRelease({
        ...inputs,
        docs: {
          ...inputs.docs,
          [file]: '插件 v3.1.0-alpha.2，Blender 侧 addon **v2.1.0** / protocol 13',
        },
      })
      expect(result.ok, file).toBe(false)
      expect(result.errors.join('\n'), file).toContain(file)
      expect(result.errors.join('\n'), file).toContain('2.1.0')
    }
  })
})
