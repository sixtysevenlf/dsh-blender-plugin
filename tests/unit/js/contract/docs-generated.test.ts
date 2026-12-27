import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readText, repoPath } from '../../../helpers/docs'
import { DOC_FILES, renderDocs } from '../../../../scripts/gen-docs.mjs'

const golden = JSON.parse(
  fs.readFileSync(repoPath('tests/fixtures/docs-generated.golden.json'), 'utf8'),
) as {
  packageVersion: string
  counts: Record<string, number | string>
  files: Record<string, string>
}

const block = (content: string) =>
  content.match(/<!-- dsh:counts:model:start -->[\s\S]*?<!-- dsh:counts:version:end -->/)?.[0] ?? ''

describe('generated docs fragments', () => {
  it('matches the golden English and Chinese templates', () => {
    const pkg = JSON.parse(readText('package.json')) as { version: string }
    expect(pkg.version).toBe(golden.packageVersion)
    const rendered = renderDocs() as Array<{ file: string; content: string }>
    expect(rendered.map((entry: { file: string }) => entry.file)).toEqual(
      DOC_FILES.map((entry: { file: string }) => entry.file),
    )
    for (const { file, content } of rendered) {
      expect(block(content)).toBe(golden.files[file])
      expect(readText(file)).toBe(content)
    }
    expect(golden.files['README.md']).toContain('6 tools · 37 families · 246 ops')
    expect(golden.files['README.md']).toContain('addon 2.2.0')
    expect(golden.files['docs/zh/README.md']).toContain('6 个工具 · 37 families · 246 ops')
    expect(golden.files['llms.txt']).toContain('25 个命令 · 26 条 wire · protocol 13')
    expect(golden.counts.addonVersion).toBe('2.2.0')
  })

  it('fails when a marker is deleted, duplicated, or reordered', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gen-docs-'))
    const copy = (rel: string, text: string) => {
      fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true })
      fs.writeFileSync(path.join(root, rel), text, 'utf8')
    }
    copy('contracts/derived/counts.json', readText('contracts/derived/counts.json'))
    copy('package.json', readText('package.json'))
    for (const { file } of DOC_FILES) copy(file, readText(file))

    const readme = readText('README.md')
    fs.writeFileSync(
      path.join(root, 'README.md'),
      readme.replace('<!-- dsh:counts:addon:start -->\n', ''),
      'utf8',
    )
    expect(() => renderDocs(root)).toThrow(/README\.md.*addon/)

    fs.writeFileSync(path.join(root, 'README.md'), readme, 'utf8')
    fs.writeFileSync(
      path.join(root, 'README.md'),
      readme.replace(
        '<!-- dsh:counts:model:start -->',
        '<!-- dsh:counts:model:start -->\n<!-- dsh:counts:model:start -->',
      ),
      'utf8',
    )
    expect(() => renderDocs(root)).toThrow(/README\.md.*model/)

    fs.writeFileSync(path.join(root, 'README.md'), readme, 'utf8')
    const model = readme.match(
      /<!-- dsh:counts:model:start -->[\s\S]*?<!-- dsh:counts:model:end -->/,
    )?.[0]
    const addon = readme.match(
      /<!-- dsh:counts:addon:start -->[\s\S]*?<!-- dsh:counts:addon:end -->/,
    )?.[0]
    if (!model || !addon) throw new Error('markers missing in README')
    fs.writeFileSync(
      path.join(root, 'README.md'),
      readme.replace(model + '\n' + addon, addon + '\n' + model),
      'utf8',
    )
    expect(() => renderDocs(root)).toThrow(/README\.md.*contiguous/)
    fs.rmSync(root, { recursive: true, force: true })
  })
})
