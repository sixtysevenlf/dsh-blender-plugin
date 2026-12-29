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

const R4_ADDON_LINES: Array<[string, string]> = [
  ['docs/architecture.md', 'The addon version is '],
  ['docs/AI-安装提示词.md', '**addon 兼容性（重要）**'],
  ['docs/操作教程.md', '**addon 迁移**'],
  ['docs/配置参考.md', '只支持本仓 `DSH Blender Bridge`（**v'],
  ['docs/给第三方的安装清单.md', '**Blender 侧 addon** —— 只支持本仓'],
  ['docs/给第三方的安装清单.md', 'Blender 原生选中 → DSH**：确认 addon 是'],
  ['AGENTS.md', '**Only the bundled addon is supported**'],
  ['llms.txt', '本包**附带且只支持** Blender addon 包'],
]

function changeLineVersion(inputs: ReturnType<typeof currentInputs>, file: string, anchor: string) {
  const lines = String(inputs.docs[file]).split('\n')
  const matches = lines.flatMap((line, index) => (line.includes(anchor) ? [index + 1] : []))
  expect(matches, file + ' ' + anchor).toHaveLength(1)
  const lineNo = matches[0]
  const original = lines[lineNo - 1]
  expect(original, file + ':' + lineNo).toContain('2.2.0')
  expect(original.split('2.2.0')).toHaveLength(2)
  lines[lineNo - 1] = original.replace('2.2.0', '2.1.0')
  return { ...inputs, docs: { ...inputs.docs, [file]: lines.join('\n') } }
}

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
  it('continues to check the same eight addon statements when documentation moves', () => {
    const inputs = currentInputs()
    expect(R4_ADDON_LINES).toHaveLength(8)
    for (const [file, anchor] of R4_ADDON_LINES) {
      const moved = { ...inputs, docs: { ...inputs.docs, [file]: '\n\n' + inputs.docs[file] } }
      const errors = checkRelease(changeLineVersion(moved, file, anchor)).errors.join('\n')
      expect(errors).toContain(file)
      expect(errors).toContain('2.1.0')
    }
  })

  it('fails when each real active-doc addon line drifts to 2.1.0', () => {
    const inputs = currentInputs()
    for (const [file, anchor] of R4_ADDON_LINES) {
      const result = checkRelease(changeLineVersion(inputs, file, anchor))
      expect(result.ok, file + ':' + anchor).toBe(false)
      const text = result.errors.join('\n')
      expect(text, file + ':' + anchor).toContain(file)
      expect(text, file + ':' + anchor).toContain('2.1.0')
    }
  })

  it('does not flag versions without an explicit addon ownership window', () => {
    const inputs = currentInputs()
    const lines = [
      'addon supports Blender 4.2.23 / protocol 13',
      'addon supports Blender version 4.2.23 / protocol 13',
      'addon supports Electron 35.0.0 / protocol 13',
      'addon supports Vite 6.0.0 / protocol 13',
      'addon supports Foo 1.2.3 / protocol 13',
      'addon supports plugin 3.1.0-alpha.2 / protocol 13',
      'addon version is 2.2.0 and Blender 4.2.23 / protocol 13',
      'addon is compatible with DSH 2.1.0; plugin 3.1.0-alpha.2 / protocol 13',
      'addon supports DSH 2.1.0 / protocol 13',
      'addon supports Node 24.9.0 / protocol 13',
    ]
    for (const line of lines) {
      const result = checkRelease({
        ...inputs,
        docs: { ...inputs.docs, 'docs/example.md': line },
      })
      expect(result.errors, line).toEqual([])
      expect(result.ok, line).toBe(true)
    }
  })

  it('recognizes addon versions after explicit addon anchors', () => {
    const inputs = currentInputs()
    const lines = [
      'addon 2.2.0',
      'addon version is 2.2.0',
      'addon 是 **v2.2.0+**',
      'DSH Blender Bridge **v2.2.0 / protocol 13**',
      'dsh_blender_bridge.zip（**v2.2.0+ / protocol 13**）',
      'Blender 扩展包，v2.2.0+ / protocol 13',
    ]
    for (const line of lines) {
      const accepted = checkRelease({
        ...inputs,
        docs: { ...inputs.docs, 'docs/example.md': line },
      })
      expect(accepted.errors, line).toEqual([])
      expect(accepted.ok, line).toBe(true)

      const driftLine = line.replace('2.2.0', '2.1.0')
      const drifted = checkRelease({
        ...inputs,
        docs: { ...inputs.docs, 'docs/example.md': driftLine },
      })
      expect(drifted.ok, driftLine).toBe(false)
      const text = drifted.errors.join('\n')
      expect(text, driftLine).toContain('docs/example.md')
      expect(text, driftLine).toContain('2.1.0')
    }
  })

  it('handles trailing sentence punctuation without truncating dotted versions', () => {
    const inputs = currentInputs()
    for (const line of ['addon v2.1.0.', 'addon version is 2.1.0.']) {
      const result = checkRelease({
        ...inputs,
        docs: { ...inputs.docs, 'docs/example.md': line },
      })
      expect(result.ok, line).toBe(false)
      const text = result.errors.join('\n')
      expect(text, line).toContain('docs/example.md')
      expect(text, line).toContain('2.1.0')
    }
    for (const line of [
      'addon v2.2.0.',
      'addon version is 2.2.0.',
      'addon 2.2.0.2',
      'addon 2.1.0.2',
    ]) {
      const result = checkRelease({
        ...inputs,
        docs: { ...inputs.docs, 'docs/example.md': line },
      })
      expect(result.errors, line).toEqual([])
      expect(result.ok, line).toBe(true)
    }
  })

  it('does not flag Blender/DSH/plugin versions or historical sections', () => {
    const inputs = currentInputs()
    const result = checkRelease({
      ...inputs,
      docs: {
        ...inputs.docs,
        'docs/example.md':
          'Blender 4.2.23 addon is compatible with DSH 2.1.0; plugin 3.1.0-alpha.2',
        'CHANGELOG.md': 'old addon v2.1.0 and plugin 3.1.0-alpha.1 (historical)',
        'MIGRATIONS.md': 'upgrade addon 2.1.1 -> 2.1.0 history; plugin 3.1.0-alpha.1',
      },
    })
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
  })
})
