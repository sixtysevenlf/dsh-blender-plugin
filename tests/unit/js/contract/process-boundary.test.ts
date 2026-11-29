/**
 * alpha-2c 3.1: process-boundary check contract.
 *
 * The check must reject a value import of spawn outside the supervisor, allow
 * type-only imports, and keep the five bounded sync probes as explicit
 * exemptions. The repository report is the 3.2-3.4 acceptance surface.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  scanProcessBoundary,
  SYNC_PROBES,
} from '../../../../scripts/check-process-boundary.mjs'

type BoundaryEntry = {
  rel: string
  status: 'allowed' | 'exempt' | 'violation'
  names: string[]
  dynamic: boolean
}
type BoundaryReport = {
  entries: BoundaryEntry[]
  violations: BoundaryEntry[]
  exemptions: BoundaryEntry[]
}
const scan = scanProcessBoundary as unknown as (root: string) => BoundaryReport
const probes = SYNC_PROBES as unknown as string[]

const roots: string[] = []
afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
})

function fixture(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-process-boundary-'))
  roots.push(root)
  for (const [relative, text] of Object.entries(files)) {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text, 'utf8')
  }
  return root
}

describe('process-boundary scanner', () => {
  it('flags a value import of spawn outside the supervisor', () => {
    const root = fixture({
      'runtime/launch/bad.ts': "import { spawn } from 'node:child_process'\nspawn('x', [])\n",
    })
    const report = scan(root)
    expect(report.violations.map((x) => x.rel)).toEqual(['runtime/launch/bad.ts'])
    expect(report.violations[0].names).toEqual(['spawn'])
  })

  it('ignores type-only imports and allows the supervisor', () => {
    const root = fixture({
      'runtime/execution/api.ts': "import type { ChildProcess } from 'node:child_process'\n",
      'runtime/capabilities/process-supervisor.ts':
        "import { spawn } from 'node:child_process'\nexport const x = spawn\n",
    })
    const report = scan(root)
    expect(report.violations).toEqual([])
    expect(report.entries).toEqual([
      { rel: 'runtime/capabilities/process-supervisor.ts', status: 'allowed', names: ['spawn'], dynamic: false },
    ])
  })

  it('accepts sync probes only when they are in the exemption table', () => {
    const root = fixture({
      'runtime/blender-detect.ts':
        "import { execFileSync } from 'node:child_process'\nexecFileSync('x', [])\n",
      'runtime/other.ts': "import { execFileSync } from 'node:child_process'\n",
      'runtime/core/plan/ext-check.ts': "const cp = await import('node:child_process')\nvoid cp\n",
      'runtime/core/plan/ext-check-candidates.ts':
        "const cp: { spawnSync: typeof import('node:child_process').spawnSync } = {} as never\ncp.spawnSync('x')\n",
    })
    const report = scan(root)
    expect(report.violations.map((x) => x.rel)).toEqual(['runtime/other.ts'])
    expect(report.exemptions.map((x) => x.rel).sort()).toEqual(
      ['runtime/blender-detect.ts', 'runtime/core/plan/ext-check-candidates.ts', 'runtime/core/plan/ext-check.ts'].sort(),
    )
    expect(probes).toHaveLength(5)
  })

  it('reports the current repository violations and the allowed supervisor', () => {
    const root = path.resolve(__dirname, '..', '..', '..', '..')
    const report = scan(root)
    expect(report.entries.find((x) => x.rel === 'runtime/capabilities/process-supervisor.ts')?.status).toBe('allowed')
    expect(report.exemptions.map((x) => x.rel).sort()).toEqual([...probes].sort())
    const names = report.violations.map((x) => x.rel)
    // This list shrinks task by task; 3.1 only lists the unmigrated sites.
    expect(names).toContain('runtime/launch/spawn.ts')
    expect(names).toContain('runtime/vision/manager.ts')
    expect(names).not.toContain('runtime/capabilities/process-supervisor.ts')
  })
})
