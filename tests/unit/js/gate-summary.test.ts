import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { renderStepSummary, writeStepSummary } from '../../../scripts/gate.mjs'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('gate step summary', () => {
  it('renders a Markdown table and escapes table cells', () => {
    const markdown = renderStepSummary('ubuntu', [
      { id: 'unit', title: 'Unit tests', status: 'passed', detail: '1.2s' },
      { id: 'lint', title: 'Lint | strict', status: 'failed', detail: 'exit 1' },
      { id: 'python', title: 'Python tests', status: 'blocked', detail: 'missing venv' },
    ])

    expect(markdown).toContain('## Gate (ubuntu)')
    expect(markdown).toContain('| unit — Unit tests | passed | 1.2s |')
    expect(markdown).toContain('| lint — Lint \\| strict | failed | exit 1 |')
    expect(markdown).toContain('**Result:** 1 passed, 1 failed, 1 blocked')
  })

  it('appends to the target file and does nothing without one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gate-summary-'))
    tempDirs.push(dir)
    const target = path.join(dir, 'summary.md')

    writeStepSummary('first\n', target)
    writeStepSummary('second\n', target)

    expect(fs.readFileSync(target, 'utf8')).toBe('first\nsecond\n')
    expect(() => writeStepSummary('ignored\n', '')).not.toThrow()
  })
})
