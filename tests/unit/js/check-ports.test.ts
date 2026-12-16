import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findLegacyPortReferences } from '../../../scripts/check-ports.mjs'
import { pkgPath } from '../../helpers/pkg'

const roots: string[] = []

function fixture(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-check-ports-'))
  roots.push(root)
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content, 'utf8')
  }
  return root
}

afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
})

describe('check-ports legacy default port gate', () => {
  it('flags both retired defaults 9877 and 39877 in active files', () => {
    const root = fixture({
      'docs/ports.md': [
        'Current Gateway default: 39877',
        'Legacy Gateway default: 9877',
        'Current Gateway default: 29877',
      ].join('\n'),
      'dsh-blender.config.example.json': '{"gatewayPort": 39877}\n',
    })
    const hits = findLegacyPortReferences(root)
    expect(hits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ file: 'docs/ports.md', line: 1 }),
        expect.objectContaining({ file: 'docs/ports.md', line: 2 }),
        expect.objectContaining({
          file: 'dsh-blender.config.example.json',
          line: 1,
        }),
      ]),
    )
    expect(
      hits.some(
        (hit: { file: string; line: number }) => hit.file === 'docs/ports.md' && hit.line === 3,
      ),
    ).toBe(false)
  })

  it('allows only lines explicitly marked as historical', () => {
    const root = fixture({
      'docs/history.md': [
        '历史说明：3.0.x 默认 9877，3.1 旧默认 39877；当前默认 29877。',
        'Historical note: the retired defaults were 39877 and 9877.',
        'Migration step: keep gatewayPort 39877 until both sides restart.',
        'Legacy-home note: the current default 9877 is still active.',
        'Current Gateway default: 29877.',
      ].join('\n'),
    })
    const hits = findLegacyPortReferences(root)
    expect(hits.map((hit: { file: string; line: number }) => `${hit.file}:${hit.line}`)).toEqual([
      'docs/history.md:3',
      'docs/history.md:4',
    ])
  })

  it('checks active lines of MIGRATIONS.md instead of skipping the whole file', () => {
    const root = fixture({
      'MIGRATIONS.md': [
        '> Current Gateway: 29877',
        '> Upgrade step: set gatewayPort to 39877 on both sides',
        '历史说明：3.1 之前的旧默认是 39877',
      ].join('\n'),
    })
    const hits = findLegacyPortReferences(root)
    expect(hits.map((hit: { file: string; line: number }) => `${hit.file}:${hit.line}`)).toEqual([
      'MIGRATIONS.md:2',
    ])
  })

  it('keeps exempt locations skipped and matches ports exactly', () => {
    const root = fixture({
      'tests/unit/example.test.ts': 'expect(port).toBe(39877)\n',
      'CHANGELOG.md': 'Gateway default 39877\n',
      'openspec/changes/example/tasks.md': 'port 39877\n',
      'docs/archive/old.md': 'Gateway 9877\n',
      'docs/active.md': [
        'port 139877 and 398770 are not defaults',
        'port 19877 and 98770 are not defaults',
        'Current Gateway default: 29877',
      ].join('\n'),
    })
    expect(findLegacyPortReferences(root)).toEqual([])
  })

  it('CLI rejects an active retired default and tells the user to use 29877', () => {
    const root = fixture({ 'docs/active.md': 'Current Gateway default: 39877\n' })
    const result = spawnSync(
      process.execPath,
      [pkgPath('scripts/check-ports.mjs'), '--root', root],
      { encoding: 'utf8' },
    )
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('docs/active.md:1')
    expect(result.stderr).toContain('29877')
  })
})
